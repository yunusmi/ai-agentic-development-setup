// Shell command parser for the PreToolUse guard.
//
// This is NOT a full bash parser and NOT a sandbox: a conservative heuristic that
// splits a command into simple commands (argv) so the rules in policy.mjs can see
// compound constructs, substitutions and wrappers. Bypasses via variables ($CMD),
// script files or string obfuscation are only partly caught (see the docs).

const MAX_DEPTH = 8;

const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish']);

/** Program name without path and `.exe`: `/usr/bin/git` → `git`. */
export function base(word) {
  const w = String(word ?? '').replace(/\\/g, '/');
  const name = w.slice(w.lastIndexOf('/') + 1);
  return name.replace(/\.exe$/i, '').replace(/@[\w.-]+$/, '').toLowerCase();
}

/** Quotes around a word (for the heredoc delimiter). */
function unquote(word) {
  return String(word).replace(/^['"]|['"]$/g, '');
}

/**
 * Index of the closing `)` for `$(`/`<(`, accounting for nesting, quotes and heredoc bodies
 * (an apostrophe in a commit message inside `$(cat <<'EOF' ... EOF)` must not count as a quote).
 * -1 — the construct is not closed (the policy treats it as a denial).
 */
function matchParen(s, start) {
  let depth = 1;
  let i = start;
  const heredocs = [];
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === '\n' && heredocs.length) {
      i += 1;
      for (const hd of heredocs.splice(0)) {
        while (i < s.length) {
          const nl = s.indexOf('\n', i);
          const line = s.slice(i, nl < 0 ? s.length : nl);
          i = nl < 0 ? s.length : nl + 1;
          if ((hd.strip ? line.replace(/^\t+/, '') : line) === hd.delim) break;
          if (nl < 0) return -1;
        }
      }
      continue;
    }
    if (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<') {
      let j = i + 2;
      const strip = s[j] === '-';
      if (strip) j += 1;
      const [delim, next] = readWord(s, j);
      if (delim) heredocs.push({ delim, strip });
      i = next;
      continue;
    }
    if (c === "'") {
      const j = s.indexOf("'", i + 1);
      if (j < 0) return -1;
      i = j + 1;
      continue;
    }
    if (c === '"') {
      i += 1;
      while (i < s.length && s[i] !== '"') i += s[i] === '\\' ? 2 : 1;
      if (i >= s.length) return -1;
      i += 1;
      continue;
    }
    if (c === '(') depth += 1;
    if (c === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

function matchBacktick(s, start) {
  let i = start;
  while (i < s.length && s[i] !== '`') i += s[i] === '\\' ? 2 : 1;
  return i < s.length ? i : -1;
}

const WORD_STOP = new Set([' ', '\t', '\n', ';', '&', '|', '<', '>', '(', ')']);

/** A simple word for a redirect/heredoc target: quotes are removed, substitutions are not parsed. */
function readWord(s, i) {
  while (s[i] === ' ' || s[i] === '\t') i += 1;
  let out = '';
  while (i < s.length && !WORD_STOP.has(s[i])) {
    const c = s[i];
    if (c === '$' && s[i + 1] === "'") {
      // ANSI-C quotes in a redirect target (`< $'.env'`) — same as in lex
      let j = i + 2;
      while (j < s.length && s[j] !== "'") j += s[j] === '\\' ? 2 : 1;
      const end = j < s.length ? j : s.length;
      out += decodeAnsiC(s.slice(i + 2, end));
      i = end + 1;
    } else if (c === "'") {
      const j = s.indexOf("'", i + 1);
      const end = j < 0 ? s.length : j;
      out += s.slice(i + 1, end);
      i = end + 1;
    } else if (c === '"') {
      i += 1;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\' && i + 1 < s.length) {
          out += s[i + 1];
          i += 2;
        } else {
          out += s[i];
          i += 1;
        }
      }
      i += 1;
    } else if (c === '\\' && i + 1 < s.length) {
      out += s[i + 1];
      i += 2;
    } else {
      out += c;
      i += 1;
    }
  }
  return [out, i];
}

/** Expands escape sequences of `$'...'` (\xHH, \NNN, \uHHHH, \n \t ...). */
function decodeAnsiC(body) {
  const simple = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v', e: '\x1b', E: '\x1b' };
  return body.replace(/\\(x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[0-7]{1,3}|.)/gs, (m, g) => {
    if (g[0] === 'x' && g.length > 1) return String.fromCharCode(parseInt(g.slice(1), 16));
    if ((g[0] === 'u' || g[0] === 'U') && g.length > 1) return String.fromCodePoint(Math.min(parseInt(g.slice(1), 16), 0x10ffff));
    if (/^[0-7]+$/.test(g)) return String.fromCharCode(parseInt(g, 8));
    return simple[g] ?? g;
  });
}

/**
 * Lexer: words (quotes removed), operators, redirects, heredoc bodies.
 * The texts of `$(...)`, backticks and `<(...)` go to `nested` for recursive parsing.
 */
function lex(s, nested, flags) {
  const tokens = [];
  // An unclosed construct → parsing is unreliable → the policy denies (fail-closed).
  const close = (end) => {
    if (end < 0) {
      flags.broken = true;
      return s.length;
    }
    return end;
  };
  let word = null;
  let i = 0;
  let pendingHeredocs = [];

  const pushWord = () => {
    if (word !== null) tokens.push({ type: 'word', value: word });
    word = null;
  };

  const readHeredocBodies = () => {
    for (const hd of pendingHeredocs) {
      let body = '';
      while (i < s.length) {
        const nl = s.indexOf('\n', i);
        const line = s.slice(i, nl < 0 ? s.length : nl);
        i = nl < 0 ? s.length : nl + 1;
        const cmp = hd.strip ? line.replace(/^\t+/, '') : line;
        if (cmp === hd.delim) break;
        body += `${line}\n`;
      }
      hd.token.body = body;
    }
    pendingHeredocs = [];
  };

  while (i < s.length) {
    const c = s[i];

    if (c === '\\') {
      if (s[i + 1] === '\n') {
        i += 2;
        continue;
      }
      word = (word ?? '') + (s[i + 1] ?? '');
      i += 2;
      continue;
    }
    if (c === '$' && s[i + 1] === "'") {
      // ANSI-C quotes `$'\x73sh'` → a plain word: the rules must see the real name.
      let j = i + 2;
      while (j < s.length && s[j] !== "'") j += s[j] === '\\' ? 2 : 1;
      const end = close(j >= s.length ? -1 : j);
      word = (word ?? '') + decodeAnsiC(s.slice(i + 2, end));
      i = end + 1;
      continue;
    }
    if (c === "'") {
      const j = s.indexOf("'", i + 1);
      const end = close(j);
      word = (word ?? '') + s.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    if (c === '"') {
      i += 1;
      let buf = '';
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\' && i + 1 < s.length && '"\\$`\n'.includes(s[i + 1])) {
          buf += s[i + 1];
          i += 2;
        } else if (s[i] === '$' && s[i + 1] === '(') {
          const end = close(matchParen(s, i + 2));
          nested.push(s.slice(i + 2, end));
          buf += s.slice(i, end + 1);
          i = end + 1;
        } else if (s[i] === '`') {
          const end = close(matchBacktick(s, i + 1));
          nested.push(s.slice(i + 1, end));
          buf += s.slice(i, end + 1);
          i = end + 1;
        } else {
          buf += s[i];
          i += 1;
        }
      }
      if (i >= s.length) flags.broken = true;
      i += 1;
      word = (word ?? '') + buf;
      continue;
    }
    if (c === '$' && s[i + 1] === '(') {
      const end = close(matchParen(s, i + 2));
      const inner = s.slice(i + 2, end);
      // $(( arithmetic )) is not a command.
      if (!inner.startsWith('(')) nested.push(inner);
      word = (word ?? '') + s.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    if (c === '`') {
      const end = close(matchBacktick(s, i + 1));
      nested.push(s.slice(i + 1, end));
      word = (word ?? '') + s.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    if ((c === '<' || c === '>') && s[i + 1] === '(') {
      // Process substitution <(cmd) / >(cmd).
      const end = close(matchParen(s, i + 2));
      nested.push(s.slice(i + 2, end));
      word = (word ?? '') + s.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      pushWord();
      i += 1;
      continue;
    }
    if (c === '#' && word === null) {
      while (i < s.length && s[i] !== '\n') i += 1;
      continue;
    }
    if (c === '\n') {
      pushWord();
      tokens.push({ type: 'op', value: ';' });
      i += 1;
      readHeredocBodies();
      continue;
    }
    if (c === '&' && s[i + 1] === '>') {
      // &> file / &>> file
      pushWord();
      let op = '&>';
      i += 2;
      if (s[i] === '>') {
        op = '&>>';
        i += 1;
      }
      const [target, next] = readWord(s, i);
      tokens.push({ type: 'redir', op, fd: null, target });
      i = next;
      continue;
    }
    if (c === '&' || c === '|' || c === ';') {
      pushWord();
      let op = c;
      if (s[i + 1] === c || (c === '|' && s[i + 1] === '&')) op = c + s[i + 1];
      tokens.push({ type: 'op', value: op });
      i += op.length;
      continue;
    }
    if (c === '(' || c === ')') {
      pushWord();
      tokens.push({ type: 'op', value: ';' });
      i += 1;
      continue;
    }
    if ((c === '{' || c === '}') && word === null && /[\s;]|^$/.test(s[i + 1] ?? '')) {
      tokens.push({ type: 'op', value: ';' });
      i += 1;
      continue;
    }
    if (c === '>' || c === '<') {
      let fd = null;
      if (word !== null && /^\d+$/.test(word)) {
        fd = word;
        word = null;
      }
      pushWord();
      let op = c;
      i += 1;
      if (c === '<' && s[i] === '<') {
        if (s[i + 1] === '<') {
          op = '<<<';
          i += 2;
        } else {
          op = '<<';
          i += 1;
          if (s[i] === '-') {
            op = '<<-';
            i += 1;
          }
        }
      } else if (c === '>' && (s[i] === '>' || s[i] === '|')) {
        op += s[i];
        i += 1;
      } else if (s[i] === '&') {
        op += '&';
        i += 1;
      }
      const [target, next] = readWord(s, i);
      i = next;
      const tok = { type: 'redir', op, fd, target, body: '' };
      tokens.push(tok);
      if (op === '<<' || op === '<<-') {
        pendingHeredocs.push({ delim: unquote(target), strip: op === '<<-', token: tok });
      }
      continue;
    }
    word = (word ?? '') + c;
    i += 1;
  }
  pushWord();
  return tokens;
}

const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;

function toSegments(tokens) {
  const segments = [];
  let seg = null;
  let nextPiped = false;
  const fresh = () => ({ argv: [], assigns: [], redirects: [], heredocs: [], pipedFrom: nextPiped });
  for (const t of tokens) {
    if (t.type === 'op') {
      if (seg && (seg.argv.length || seg.assigns.length || seg.redirects.length)) segments.push(seg);
      seg = null;
      nextPiped = t.value === '|' || t.value === '|&';
      continue;
    }
    if (!seg) seg = fresh();
    if (t.type === 'word') {
      if (seg.argv.length === 0 && ASSIGN.test(t.value)) seg.assigns.push(t.value);
      else seg.argv.push(t.value);
    } else if (t.type === 'redir') {
      seg.redirects.push({ op: t.op, fd: t.fd, target: t.target });
      if (t.op === '<<' || t.op === '<<-') seg.heredocs.push(t);
    }
  }
  if (seg && (seg.argv.length || seg.assigns.length || seg.redirects.length)) segments.push(seg);
  return segments;
}

/** Wrapper options that take their value as a separate argument. */
const WRAP_VALUE_OPTS = {
  env: new Set(['-u', '--unset', '-C', '--chdir']),
  sudo: new Set(['-u', '-g', '-h', '-p', '-C', '-U', '-r', '-t', '-D', '-R']),
  doas: new Set(['-u', '-C']),
  timeout: new Set(['-s', '--signal', '-k', '--kill-after']),
  nice: new Set(['-n', '--adjustment']),
  stdbuf: new Set(['-i', '-o', '-e']),
  exec: new Set(['-a']),
  xargs: new Set(['-n', '-L', '-P', '-I', '-J', '--replace-str', '-d', '-E', '-s', '-a', '--max-args', '--max-procs', '--delimiter', '--arg-file']),
  watch: new Set(['-n', '--interval', '-d']),
  npx: new Set(['-p', '--package']),
};

/**
 * Strips wrappers (`env`, `sudo`, `timeout`, `xargs`, `bash -c`, `eval`, `pnpm exec`, `if/then`...).
 * Returns { argv, assigns, scripts, wrappers, dynamic }:
 *   scripts — texts for recursive parsing (`bash -c '...'`, `eval ...`);
 *   wrappers — the stripped wrappers in order (the reviewer forbids shell/eval wrappers);
 *   dynamic — the script is built at run time (`sh -c "$(curl ...)"`), cannot be parsed.
 */
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', 'fi', 'done', 'esac']);
const SIMPLE_WRAPPERS = new Set(['nohup', 'command', 'builtin', 'noglob', 'time', 'caffeinate', 'unbuffer', 'corepack']);
const VALUE_WRAPPERS = new Set(['sudo', 'doas', 'timeout', 'nice', 'stdbuf', 'exec', 'xargs', 'watch']);

function unwrap(argv, assigns) {
  const scripts = [];
  const wrappers = [];
  let dynamic = false;
  let a = argv.slice();
  const env = assigns.slice();
  const replacers = [];
  const done = () => ({ argv: a, assigns: env, scripts, wrappers, dynamic, replacers });
  let guard = 0;
  for (; guard < 24 && a.length; guard += 1) {
    // assignments after wrappers/keywords: `then A=1 cmd`, `sudo A=1 cmd`
    if (wrappers.length) while (a.length && ASSIGN.test(a[0])) env.push(a.shift());
    if (!a.length) break;
    const b = base(a[0]);
    if (KEYWORDS.has(b)) {
      wrappers.push(b);
      a = a.slice(1);
      continue;
    }
    if (b === 'env') {
      wrappers.push(b);
      let i = 1;
      while (i < a.length) {
        if (a[i] === '-S' || a[i] === '--split-string') {
          scripts.push(a.slice(i + 1).join(' '));
          a = [];
          return done();
        }
        if (WRAP_VALUE_OPTS.env.has(a[i])) i += 2;
        else if (a[i].startsWith('-')) i += 1;
        else if (ASSIGN.test(a[i])) env.push(a[i++]);
        else break;
      }
      a = a.slice(i);
      continue;
    }
    if (VALUE_WRAPPERS.has(b)) {
      wrappers.push(b);
      let i = 1;
      while (i < a.length && a[i].startsWith('-')) {
        if (b === 'xargs') {
          // the xargs replacement string (-I R / -IR / -J R / -i[R] / --replace[=R]) is remembered: argv[0] = replacement means a dynamic command
          const x = a[i];
          if (x === '-I' || x === '-J') replacers.push(a[i + 1] ?? '');
          else if (/^-[IJ]./.test(x)) replacers.push(x.slice(2));
          else if (x === '-i' || x === '--replace') replacers.push('{}');
          else if (/^-i./.test(x)) replacers.push(x.slice(2));
          else if (x.startsWith('--replace=')) replacers.push(x.slice(10));
          else if (x === '--replace-str') replacers.push(a[i + 1] ?? '');
        }
        i += WRAP_VALUE_OPTS[b].has(a[i]) ? 2 : 1;
      }
      if (b === 'timeout' && i < a.length) i += 1; // duration
      a = a.slice(i);
      continue;
    }
    if (SIMPLE_WRAPPERS.has(b)) {
      wrappers.push(b);
      let i = 1;
      while (i < a.length && a[i].startsWith('-')) i += 1;
      a = a.slice(i);
      continue;
    }
    if (b === 'npx' || b === 'bunx') {
      wrappers.push(b);
      let i = 1;
      while (i < a.length && a[i].startsWith('-')) i += WRAP_VALUE_OPTS.npx.has(a[i]) ? 2 : 1;
      a = a.slice(i);
      continue;
    }
    if ((b === 'pnpm' || b === 'yarn' || b === 'npm') && a.some((x) => x === 'exec' || x === 'dlx')) {
      wrappers.push(b);
      const k = a.findIndex((x) => x === 'exec' || x === 'dlx');
      let i = k + 1;
      while (i < a.length && a[i].startsWith('-')) i += 1;
      a = a.slice(i);
      continue;
    }
    if (SHELLS.has(b)) {
      const k = a.findIndex((x, idx) => idx > 0 && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(x));
      if (k > 0 && k + 1 < a.length) {
        wrappers.push(b);
        const script = a[k + 1];
        if (/^\s*(\$\(|`)/.test(script)) dynamic = true;
        scripts.push(script);
        a = [];
        return done();
      }
      break;
    }
    if (b === 'eval') {
      wrappers.push(b);
      const script = a.slice(1).join(' ');
      if (/^\s*\$\(|^\s*`/.test(script)) dynamic = true;
      scripts.push(script);
      a = [];
      return done();
    }
    break;
  }
  if (guard >= 24 && a.length && guardExceeded(a)) dynamic = true;
  return done();
}

// A wrapper chain longer than the limit is unreliable to parse.
function guardExceeded(a) {
  const b = base(a[0]);
  return KEYWORDS.has(b) || b === 'env' || VALUE_WRAPPERS.has(b) || SIMPLE_WRAPPERS.has(b) || SHELLS.has(b) || b === 'eval';
}

/**
 * Splits a command into a flat list of simple commands.
 * Segment: { argv, assigns, redirects, heredocs, pipedFrom, shellFromPipe, depth }.
 * `tooDeep` — nesting exceeded (the policy treats it as a denial).
 */
export function analyze(command, depth = 0) {
  const result = { segments: [], tooDeep: false };
  if (depth > MAX_DEPTH) {
    result.tooDeep = true;
    return result;
  }
  const nested = [];
  const flags = { broken: false };
  const tokens = lex(String(command ?? ''), nested, flags);
  if (flags.broken) result.tooDeep = true;
  let prevRaw = null;
  for (const raw of toSegments(tokens)) {
    const firstBase = base(raw.argv[0] ?? '');
    const { argv, assigns, scripts, wrappers, dynamic, replacers } = unwrap(raw.argv, raw.assigns);
    const isShell = SHELLS.has(base(argv[0] ?? ''));
    const isSource = ['source', '.'].includes(argv[0] ?? '');
    const seg = {
      argv,
      assigns,
      redirects: raw.redirects,
      heredocs: raw.heredocs,
      pipedFrom: raw.pipedFrom,
      wrappers,
      // `... | bash` / `... | sh` without -c: the interpreter reads commands from the pipe.
      shellFromPipe: raw.pipedFrom && isShell && scripts.length === 0,
      // `bash <(curl ...)`, `source <(curl ...)`, `sh -c "$(curl ...)"` — code arrives at run time.
      dynamicCode: dynamic || ((isShell || isSource) && argv.slice(1).some((x) => x.startsWith('<('))),
      evalUsed: wrappers.includes('eval') || firstBase === 'eval',
      viaXargs: wrappers.includes('xargs'),
      // command name = the xargs replacement string (`xargs -I @ @ host`) — it will be substituted from the pipe
      replacedName: Boolean(argv[0]) && replacers.some((r) => r && argv[0].includes(r)),
      depth,
    };
    result.segments.push(seg);
    // A heredoc body of a shell interpreter is also commands; `cat <<EOF | sh` too.
    if (SHELLS.has(base(argv[0] ?? '')) && seg.heredocs.length) {
      for (const hd of seg.heredocs) scripts.push(hd.body ?? '');
    }
    if (seg.shellFromPipe && prevRaw) for (const hd of prevRaw.heredocs) scripts.push(hd.body ?? '');
    prevRaw = raw;
    for (const script of scripts) {
      const sub = analyze(script, depth + 1);
      result.segments.push(...sub.segments);
      result.tooDeep ||= sub.tooDeep;
    }
  }
  for (const inner of nested) {
    const sub = analyze(inner, depth + 1);
    result.segments.push(...sub.segments);
    result.tooDeep ||= sub.tooDeep;
  }
  return result;
}
