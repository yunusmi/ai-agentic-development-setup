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

const DQ_ESCAPED = '"\\$`\n';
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
        // Like bash: inside double quotes a backslash escapes only these characters ("C:\x\.env" keeps it).
        if (s[i] === '\\' && i + 1 < s.length && DQ_ESCAPED.includes(s[i + 1])) {
          if (s[i + 1] !== '\n') out += s[i + 1];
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
        if (s[i] === '\\' && i + 1 < s.length && DQ_ESCAPED.includes(s[i + 1])) {
          if (s[i + 1] !== '\n') buf += s[i + 1];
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
  const scripts = []; // text, or { text, dialect } for another shell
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
    if (POWERSHELLS.has(b)) {
      const script = powershellScript(a);
      if (script === null) break;
      wrappers.push(b);
      scripts.push({ text: script, dialect: 'ps' });
      a = [];
      return done();
    }
    if (b === 'cmd') {
      const k = a.findIndex((x, idx) => idx > 0 && /^\/{1,2}[ckr]/i.test(x));
      if (k < 0) break;
      wrappers.push(b);
      scripts.push({ text: [a[k].replace(/^\/{1,2}./, ''), ...a.slice(k + 1)].join(' '), dialect: 'cmd' });
      a = [];
      return done();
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

// ---------------------------------------------------------------- PowerShell and cmd
//
// PowerShell input has its own lexer (`\` is a plain character, the backtick escapes, `(...)`, `{...}` and
// `@{...}` nest). Cmdlets and aliases are then translated to the Unix commands that policy.mjs already knows:
// Get-Content → cat, Remove-Item -Recurse → rm -r, Set-Content X → echo > X. The output is the same list of raw
// segments that toSegments() builds for bash. Scanning is a single forward pass without backtracking regexes.

const POWERSHELLS = new Set(['powershell', 'pwsh']);
const PS_MAX_DEPTH = 24;
// Words generated from products (paths x -Include, `$_` x items): more is a denial, so the guard never runs out of time.
const PS_MAX_GENERATED = 5000;
// Characters parsed again inside brackets and blocks: deep nesting around a long text is a denial too.
const PS_MAX_NESTED = 200000;
const PS_MAX_CHAIN = 300; // calls in one `a.b().c()` chain
const SQ = new Set(["'", '\u2018', '\u2019', '\u201a', '\u201b']);
const DQ = new Set(['"', '\u201c', '\u201d', '\u201e']);
const PS_SPACE = new Set([' ', '\t', '\r', '\u00a0']);
const PS_BREAK = new Set([...PS_SPACE, '\n', ';', '|', '&', '(', ')', '{', '}', ',', '<', '>']);
const PS_KEYWORDS = new Set(['if', 'elseif', 'else', 'while', 'until', 'do', 'for', 'foreach', 'switch', 'try', 'catch', 'finally',
  'return', 'throw', 'begin', 'process', 'end', 'param', 'function', 'filter', 'trap', 'exit']);

/** Here-string `@'\n...\n'@` starting at i: { body, next } or null; next = -1 when it is not closed. */
function psHereString(s, i) {
  const q = SQ.has(s[i + 1]) ? SQ : DQ.has(s[i + 1]) ? DQ : null;
  if (s[i] !== '@' || !q) return null;
  let j = i + 2;
  while (PS_SPACE.has(s[j])) j += 1;
  if (s[j] !== '\n') return null;
  const start = j + 1;
  for (let nl = j; nl >= 0; nl = s.indexOf('\n', nl + 1))
    if (q.has(s[nl + 1]) && s[nl + 2] === '@') return { body: s.slice(start, Math.max(start, nl)), next: nl + 3, expand: q === DQ };
  return { body: '', next: -1, expand: false };
}

/** Index just after the quoted string that starts at i, -1 when it is not closed. */
function psSkipString(s, i) {
  const single = SQ.has(s[i]);
  const q = single ? SQ : DQ;
  let j = i + 1;
  while (j < s.length) {
    if (q.has(s[j])) {
      if (!q.has(s[j + 1])) return j + 1;
      j += 2;
    } else if (!single && s[j] === '`') j += 2;
    else if (!single && s[j] === '$' && s[j + 1] === '(') {
      const end = psMatch(s, j + 2);
      if (end < 0) return -1;
      j = end + 1;
    } else j += 1;
  }
  return -1;
}

/** Index of the bracket that closes the group whose body starts at `start`, -1 when it is not closed. */
function psMatch(s, start) {
  let depth = 1;
  let i = start;
  while (i < s.length) {
    const c = s[i];
    const here = c === '@' ? psHereString(s, i) : null;
    if (here || SQ.has(c) || DQ.has(c)) {
      i = here ? here.next : psSkipString(s, i);
      if (i < 0) return -1;
    } else if (c === '`') i += 2;
    else if (c === '<' && s[i + 1] === '#') {
      const end = s.indexOf('#>', i + 2);
      if (end < 0) return -1;
      i = end + 2;
    } else if (c === '#' && (i === start || PS_BREAK.has(s[i - 1]))) {
      while (i < s.length && s[i] !== '\n') i += 1;
    } else {
      if (c === '(' || c === '{') depth += 1;
      else if (c === ')' || c === '}') {
        depth -= 1;
        if (depth === 0) return i;
      }
      i += 1;
    }
  }
  return -1;
}

/** Spells the well-known location variables the way the policy knows them. */
function psVars(text) {
  if (!text.includes('$')) return text;
  return text
    .replace(/\$(?:env:(?:USERPROFILE|HOME)|\{env:(?:USERPROFILE|HOME)\}|HOME|\{HOME\})(?!\w)/gi, () => '$HOME')
    .replace(/\$(?:PWD|\{PWD\})(?:\.(?:Provider)?Path)?(?!\w)/gi, () => '$PWD')
    .replace(/^\$PWD(?=[\\/])/, '.');
}

/** Counts generated words; false (and a denial) when there are too many. */
function psSpend(flags, n) {
  flags.spent = (flags.spent ?? 0) + n;
  if (flags.spent > PS_MAX_GENERATED) flags.broken = true;
  return !flags.broken;
}

/** The file behind `${C:path}` (a variable of a file drive), null for a usual variable. */
function psDriveVar(word) {
  // `${Microsoft.PowerShell.Core\FileSystem::C:\x}`: the provider is named, the rest is a path.
  const direct = /^\$\{(?:[\w.]{1,60}\\)?FileSystem::([^}]*)\}$/i.exec(word)?.[1];
  if (direct !== undefined) return direct.replace(/`(.)/g, '$1');
  const m = /^\$\{([\w.]{1,60}):([^}]*)\}$/.exec(word);
  if (!m || /^(env|global|local|script|private|using|variable|function|alias|workflow)$/i.test(m[1])) return null;
  const rest = m[2].replace(/`(.)/g, '$1');
  return m[1].length === 1 && /^[\\/]/.test(rest) ? `${m[1]}:${rest}` : rest;
}

const PS_ESCAPES = { 0: '\0', a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };

/**
 * PowerShell lexer. Tokens: word { value, parts, quoted, segs, calls }, block { raw }, redir { op, fd }, assign, call, op.
 * `parts` — elements of a comma-separated array; `segs` — commands found in `(...)`/`$(...)` inside the word.
 */
function lexPs(s, ctx) {
  const tokens = [];
  let cur = null;
  let count = 0; // words in the current statement
  let first = null;
  let lead = null; // the first word after keywords
  let called = false; // the statement starts with `&`
  let comma = false;
  let i = 0;
  const { flags } = ctx;

  const open = (quoted = false) => {
    if (cur) return cur;
    const last = tokens[tokens.length - 1];
    if (comma && last?.type === 'word') {
      tokens.pop();
      count -= 1;
      cur = last;
      cur.parts.push('');
    } else cur = { type: 'word', parts: [''], quoted, literal: true, segs: [], calls: [] };
    comma = false;
    return cur;
  };
  const add = (text) => {
    cur.parts[cur.parts.length - 1] += text;
  };
  const flush = () => {
    if (!cur) return;
    // Only the last element is new: a long array must not be processed again for every comma.
    const end = cur.parts.length - 1;
    if (!cur.literal) cur.parts[end] = psVars(cur.parts[end]);
    if (!cur.quoted) cur.parts[0] = cur.parts[0].replace(/^[\u2013\u2014\u2015]/, '-');
    if (!cur.literal && ctx.item && cur.parts.length === 1 && /^\$(_|PSItem)(\.(FullName|Path|PSPath|ProviderPath|Name))?$/i.test(cur.parts[0])) {
      if (psSpend(flags, ctx.item.length)) cur.parts = ctx.item.slice();
      cur.item = true;
      cur.filtered = ctx.filtered;
    }
    tokens.push(cur);
    count += 1;
    if (count === 1) first = cur;
    if (!lead && (cur.quoted || cur.group || !PS_KEYWORDS.has(cur.parts[0].toLowerCase()))) lead = cur;
    cur = null;
  };
  const op = (value) => {
    flush();
    tokens.push({ type: 'op', value });
    count = 0;
    first = null;
    lead = null;
    called = false;
    comma = false;
  };
  const fail = () => {
    flags.broken = true;
    i = s.length;
  };
  /** `(...)` / `$(...)`: analyzed separately; a literal path inside (`Join-Path a b`) becomes a part of the word. */
  const group = (from, array = false, call = null) => {
    const end = psMatch(s, from);
    if (end < 0) return fail();
    const raw = s.slice(from, end);
    const sub = parsePs(raw, { ...ctx, depth: ctx.depth + 1, ...(call?.item ? { item: call.item } : {}) });
    for (const x of sub.segs) cur.segs.push(x);
    if (call) {
      add(`(${raw})`);
      cur.up = null;
    } else if (sub.lit && (sub.lit.length === 1 || (array && cur.parts.length === 1 && cur.parts[0] === ''))) {
      add(sub.lit[0]);
      cur.parts.push(...sub.lit.slice(1));
      if (sub.up && !cur.up) cur.up = sub.up;
    } else {
      add(`$(${raw})`);
      cur.up = sub.up;
    }
    cur.literal = false;
    i = end + 1;
    return sub;
  };
  /** `${name}`: the index after it, -1 when it is not closed. `${C:path}` reads a file. */
  const braced = (from) => {
    const end = s.indexOf('}', from);
    if (end < 0) return -1;
    const word = s.slice(from, end + 1);
    const file = psDriveVar(word);
    if (file !== null) cur.segs.push(rawSegment({ argv: ['cat', file] }, false));
    add(word);
    return end + 1;
  };
  /** Expands `$(...)` and backticks in the text of a double-quoted string. */
  const expandable = (from, stop) => {
    i = from;
    let buf = '';
    const save = () => {
      add(buf);
      buf = '';
    };
    cur.literal = false;
    while (i < s.length && !stop(i)) {
      if (s[i] === '`') {
        const n = s[i + 1] ?? '';
        const uni = n === 'u' && s[i + 2] === '{' ? /^[0-9a-fA-F]{1,6}(?=\})/.exec(s.slice(i + 3, i + 10)) : null;
        if (uni) {
          buf += String.fromCodePoint(Math.min(parseInt(uni[0], 16), 0x10ffff));
          i += 4 + uni[0].length;
        } else {
          buf += PS_ESCAPES[n] ?? n;
          i += 2;
        }
      } else if (s[i] === '$' && s[i + 1] === '(') {
        save();
        group(i + 2);
      } else if (s[i] === '$' && s[i + 1] === '{') {
        save();
        const next = braced(i);
        if (next < 0) return fail();
        i = next;
      } else {
        if (DQ.has(s[i])) i += 1; // a doubled quote
        buf += s[i] ?? '';
        i += 1;
      }
    }
    save();
  };

  while (i < s.length) {
    const c = s[i];
    if (c === '`') {
      const n = s[i + 1];
      if (n === '\n' || (n === '\r' && s[i + 2] === '\n')) {
        flush();
        i += n === '\r' ? 3 : 2;
      } else if (n !== undefined && /[A-Za-z0-9]/.test(n)) {
        // `-Delimiter `t` is a real escape; a backtick inside a name (`Get-C`ontent`) only hides it → fail closed.
        if (cur || !(n in PS_ESCAPES) || !(s[i + 2] === undefined || PS_BREAK.has(s[i + 2]))) {
          fail();
          break;
        }
        open(true);
        add(PS_ESCAPES[n]);
        i += 2;
      } else {
        open();
        add(n ?? '');
        i += 2;
      }
      continue;
    }
    const here = c === '@' && !cur ? psHereString(s, i) : null;
    if (here) {
      if (here.next < 0) {
        fail();
        break;
      }
      open(true);
      if (here.expand) {
        const from = here.next - 3 - here.body.length;
        const end = here.next - 3;
        // Quotes are plain characters in a here-string; only `$(...)` matters.
        for (let k = from, at = from; k <= end; k += 1) {
          if (k === end) add(s.slice(at, end));
          else if (s[k] === '`') k += 1;
          else if (s[k] === '$' && s[k + 1] === '(') {
            add(s.slice(at, k));
            group(k + 2);
            if (flags.broken) break;
            at = i;
            k = i - 1;
          } else if (s[k] === '$' && s[k + 1] === '{') {
            const next = s.indexOf('}', k);
            if (next > 0 && next < end) {
              add(s.slice(at, k));
              at = braced(k);
              k = at - 1;
            }
          }
        }
      } else add(here.body);
      if (flags.broken) break;
      i = here.next;
      continue;
    }
    if (SQ.has(c) || DQ.has(c)) {
      const next = psSkipString(s, i);
      if (next < 0) {
        fail();
        break;
      }
      open(true);
      if (SQ.has(c)) {
        const body = s.slice(i + 1, next - 1);
        let text = '';
        for (let k = 0; k < body.length; k += 1) {
          text += body[k];
          if (SQ.has(body[k])) k += 1;
        }
        add(text);
      } else expandable(i + 1, (k) => k >= next - 1);
      if (flags.broken) break;
      i = next;
      continue;
    }
    if (c === '<' && s[i + 1] === '#') {
      const end = s.indexOf('#>', i + 2);
      if (end < 0) {
        fail();
        break;
      }
      i = end + 2;
      continue;
    }
    if (c === '#' && !cur) {
      while (i < s.length && s[i] !== '\n') i += 1;
      continue;
    }
    if (PS_SPACE.has(c)) {
      flush();
      i += 1;
      continue;
    }
    if (c === '\n') {
      i += 1;
      // A line that ends with a comma or a pipe goes on.
      if (!comma && !(!cur && tokens[tokens.length - 1]?.type === 'op' && tokens[tokens.length - 1].value === '|')) op(';');
      continue;
    }
    if (c === ',') {
      flush();
      comma = true;
      i += 1;
      continue;
    }
    if (c === '@' && s[i + 1] === '{' && !cur) {
      const end = psMatch(s, i + 2);
      if (end < 0) {
        fail();
        break;
      }
      open();
      add(s.slice(i, end + 1));
      cur.literal = false;
      // Keys and values are data, but commands inside `(...)` and `{...}` are commands.
      const inner = { ...ctx, depth: ctx.depth + 1 };
      if (inner.depth > PS_MAX_DEPTH) flags.broken = true;
      else
        for (const t of lexPs(s.slice(i + 2, end), inner)) {
          if (t.type === 'word') cur.segs.push(...t.segs);
          else if (t.type === 'block') cur.segs.push(...parsePs(t.raw, inner).segs);
        }
      i = end + 1;
      continue;
    }
    if ((c === '$' || c === '@') && s[i + 1] === '(') {
      open();
      group(i + 2, true);
      continue;
    }
    if (c === '$' && s[i + 1] === '{') {
      open();
      const next = braced(i);
      if (next < 0) {
        fail();
        break;
      }
      cur.literal = false;
      i = next;
      continue;
    }
    if (c === '(') {
      // `[IO.File]::ReadAllText(...)`, `$x.Delete(...)`: a method call; otherwise a separate argument.
      const object = cur && (cur.quoted || cur.group || cur.segs.length || /^[$[]/.test(cur.parts[0]) || cur.up);
      const tail = object ? cur.parts[cur.parts.length - 1].slice(-80) : '';
      if (cur && (cur.computed || /(::|\.)\$?\w+$/.test(tail))) {
        const name = cur.parts[cur.parts.length - 1];
        const item = ctx.item && /^\$(_|PSItem)\./i.test(cur.parts[0]);
        // The files the method belongs to: `$_` in a pipeline, or the value of `(Get-Item x)`.
        // A method of its name (`$_.FullName.Replace(...)`) only works with text.
        const isText = /\.(FullName|Name|BaseName|Extension|DirectoryName|Path)\.\w+$/i.test(tail);
        const files = isText ? [] : item ? ctx.item : cur.up && !cur.up.text ? cur.up.paths : [];
        // The name grows with every call of a chain, so its length is limited.
        if (cur.calls.length >= PS_MAX_CHAIN) fail();
        if (!psSpend(flags, item ? files.length : 0)) break;
        const computed = Boolean(cur.computed) || /\$\w+$/.test(tail);
        cur.computed = false;
        const sub = group(i + 1, false, { item: files.length && /\.(foreach|where)$/i.test(tail) ? files : null });
        if (sub) cur.calls.push({ name, args: sub.args, files: cur.calls.length && !item ? [] : files, keep: item, filtered: item && ctx.filtered, computed });
      } else if (/(::|\.)$/.test(tail)) {
        // `$x.("Load")(...)`: the name of the method is an expression.
        const sub = group(i + 1, false);
        cur.computed = !(sub?.lit?.length === 1 && !sub.lit[0].includes('$'));
      } else {
        flush();
        open();
        cur.group = true;
        group(i + 1, true);
      }
      continue;
    }
    if (c === '{') {
      flush();
      const end = psMatch(s, i + 1);
      if (end < 0) {
        fail();
        break;
      }
      tokens.push({ type: 'block', raw: s.slice(i + 1, end) });
      i = end + 1;
      if (first && !first.quoted && PS_KEYWORDS.has(first.parts[0].toLowerCase()) && tokens[tokens.length - 2]?.type !== 'op') op(';');
      continue;
    }
    if (c === ')' || c === '}') {
      op(';');
      i += 1;
      continue;
    }
    if (c === ';') {
      op(';');
      i += 1;
      continue;
    }
    if (c === '|') {
      const two = s[i + 1] === '|';
      op(two ? '||' : '|');
      i += two ? 2 : 1;
      continue;
    }
    if (c === '&') {
      if (s[i + 1] === '&') {
        op('&&');
        i += 2;
        continue;
      }
      flush();
      if (count === 0) {
        tokens.push({ type: 'call' });
        called = true;
      } else op(';');
      i += 1;
      continue;
    }
    if (c === '>' || c === '<') {
      let fd = null;
      if (cur && !cur.quoted && cur.parts.length === 1 && /^[1-6*]$/.test(cur.parts[0])) {
        fd = cur.parts[0];
        cur = null;
      }
      flush();
      let value = c;
      i += 1;
      if (c === '>' && s[i] === '>') {
        value = '>>';
        i += 1;
      } else if (s[i] === '&' && /[1-6]/.test(s[i + 1] ?? '')) {
        tokens.push({ type: 'redir', op: '>&', fd, target: s[i + 1] });
        i += 2;
        continue;
      }
      tokens.push({ type: 'redir', op: value, fd, target: null });
      continue;
    }
    if (c === '=') {
      const operator = cur && !cur.quoted && count > 0 && /^[-+*/%?]{1,2}$/.test(cur.parts[0]);
      // In a statement that starts with a variable, a type or a group, `=` is always an assignment: `[string] $x = ...`.
      const target = lead ?? (operator ? null : cur);
      if (target && !target.quoted && (target.group || /^[$[]/.test(target.parts[0])) && !called) {
        if (operator) cur = null;
        else if (cur) cur.parts[cur.parts.length - 1] = cur.parts[cur.parts.length - 1].replace(/[-+*/%?]{1,2}$/, '');
        flush();
        tokens.push({ type: 'assign' });
        count = 0;
        first = null;
        lead = null;
        i += 1;
        continue;
      }
    }
    if (c === '-' && !cur && s.startsWith('--%', i) && (s[i + 3] === undefined || PS_SPACE.has(s[i + 3]))) {
      // Stop-parsing token: the rest of the line goes to the program as is.
      i += 3;
      let end = i;
      while (end < s.length && s[end] !== '\n' && s[end] !== '|') end += 1;
      for (const w of s.slice(i, end).split(/\s+/)) {
        if (!w) continue;
        open(true);
        add(w.replace(/"/g, ''));
        flush();
      }
      i = end;
      continue;
    }
    open();
    if (c === '$') cur.literal = false;
    add(c);
    i += 1;
  }
  flush();
  for (const t of tokens) if (t.type === 'word') t.value = t.parts.join(',');
  return tokens;
}

/** Lexer of `cmd /c` text: only double quotes, `^` escapes, `%VAR%` and the operators matter. */
function lexCmd(s) {
  const tokens = [];
  let text = null;
  let quoted = false;
  const flush = () => {
    if (text !== null) {
      const value = text.replace(/%(USERPROFILE|HOME)%/gi, () => '$HOME').replace(/%CD%/gi, '.');
      tokens.push({ type: 'word', value, parts: [value], segs: [], calls: [] });
    }
    text = null;
  };
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (c === '"') {
      quoted = !quoted;
      text ??= '';
    } else if (quoted) text += c;
    else if (c === '^') {
      text = (text ?? '') + (s[i + 1] ?? '');
      i += 1;
    } else if (c === ' ' || c === '\t' || c === '\r' || c === ',') flush();
    else if ('&|\n()'.includes(c)) {
      flush();
      const two = (c === '&' || c === '|') && s[i + 1] === c;
      tokens.push({ type: 'op', value: c === '|' && !two ? '|' : ';' });
      if (two) i += 1;
    } else if (c === '>' || c === '<') {
      let fd = null;
      if (/^\d$/.test(text ?? '')) {
        fd = text;
        text = null;
      }
      flush();
      if (c === '>' && s[i + 1] === '&') {
        tokens.push({ type: 'redir', op: '>&', fd, target: s[i + 2] ?? '' });
        i += 2;
      } else {
        const two = c === '>' && s[i + 1] === '>';
        tokens.push({ type: 'redir', op: two ? '>>' : c, fd, target: null });
        if (two) i += 1;
      }
    } else text = (text ?? '') + c;
  }
  flush();
  return tokens;
}

const PS_ALIASES = new Map(Object.entries({
  gc: 'get-content', cat: 'get-content', type: 'get-content', sc: 'set-content', ac: 'add-content', clc: 'clear-content',
  ri: 'remove-item', rm: 'remove-item', del: 'remove-item', erase: 'remove-item', rd: 'remove-item', rmdir: 'remove-item',
  cp: 'copy-item', copy: 'copy-item', cpi: 'copy-item', mv: 'move-item', move: 'move-item', mi: 'move-item',
  ren: 'rename-item', rni: 'rename-item', ni: 'new-item', md: 'mkdir', gci: 'get-childitem', ls: 'get-childitem', dir: 'get-childitem',
  gi: 'get-item', si: 'set-item', sp: 'set-itemproperty', gp: 'get-itemproperty', rvpa: 'resolve-path', cvpa: 'convert-path',
  cd: 'set-location', chdir: 'set-location', sl: 'set-location', pushd: 'push-location', popd: 'pop-location', gl: 'get-location', pwd: 'get-location',
  sls: 'select-string', echo: 'write-output', write: 'write-output', tee: 'tee-object', epcsv: 'export-csv', ipcsv: 'import-csv',
  iwr: 'invoke-webrequest', irm: 'invoke-restmethod', iex: 'invoke-expression', icm: 'invoke-command', saps: 'start-process', start: 'start-process',
  etsn: 'enter-pssession', nsn: 'new-pssession', '%': 'foreach-object', foreach: 'foreach-object', '?': 'where-object', where: 'where-object',
  select: 'select-object', sort: 'sort-object', measure: 'measure-object', group: 'group-object', compare: 'compare-object', diff: 'compare-object',
  ft: 'format-table', fl: 'format-list', fw: 'format-wide', oh: 'out-host', sleep: 'start-sleep',
}));

// Parameter names: `v` take a value, `s` are switches, `pos` is the order of positional parameters.
const PS_FS = ['path', 'filter', 'include', 'exclude', 'credential', 'stream'];
const PS_WRITE = { v: [...PS_FS, 'value', 'encoding', 'inputobject', 'width', 'delimiter', 'variable', 'depth', 'type', 'name'], s: ['nonewline', 'append', 'noclobber', 'notypeinformation'] };
const PS_READ = { v: [...PS_FS, 'readcount', 'totalcount', 'tail', 'encoding', 'delimiter', 'depth', 'attributes', 'name', 'algorithm'], s: ['recurse', 'raw', 'wait', 'file', 'directory', 'hidden', 'asbytestream', 'relative'], pos: ['path'] };
const PS_SPEC = {
  'get-content': PS_READ,
  'import-csv': PS_READ,
  'get-item': PS_READ,
  'get-itemproperty': PS_READ,
  'resolve-path': PS_READ,
  'convert-path': PS_READ,
  'get-filehash': PS_READ,
  'test-path': { v: [...PS_FS, 'pathtype', 'newerthan', 'olderthan'], s: ['isvalid'], pos: ['path'] },
  'get-childitem': { ...PS_READ, s: [...PS_READ.s, 'readonly', 'system', 'followsymlink'], v: PS_READ.v.filter((x) => x !== 'name'), pos: ['path', 'filter'] },
  'set-content': { ...PS_WRITE, pos: ['path', 'value'] },
  'add-content': { ...PS_WRITE, pos: ['path', 'value'] },
  'clear-content': { ...PS_WRITE, pos: ['path'] },
  'out-file': { ...PS_WRITE, pos: ['path', 'encoding'] },
  'export-csv': { ...PS_WRITE, pos: ['path', 'delimiter'] },
  'export-clixml': { ...PS_WRITE, pos: ['path'] },
  'set-item': { ...PS_WRITE, pos: ['path', 'value'] },
  'set-itemproperty': { ...PS_WRITE, pos: ['path', 'name', 'value'] },
  'tee-object': { ...PS_WRITE, pos: ['path'] },
  'remove-item': { v: PS_FS, s: ['recurse', 'force'], pos: ['path'] },
  'copy-item': { v: [...PS_FS, 'destination', 'tosession', 'fromsession'], s: ['recurse', 'container', 'force'], pos: ['path', 'destination'] },
  'move-item': { v: [...PS_FS, 'destination'], s: [], pos: ['path', 'destination'] },
  'rename-item': { v: ['path', 'newname', 'credential'], s: [], pos: ['path', 'newname'] },
  'new-item': { v: ['path', 'name', 'itemtype', 'type', 'value', 'credential'], s: [], pos: ['path'] },
  'set-location': { v: ['path', 'stackname'], s: [], pos: ['path'] },
  'push-location': { v: ['path', 'stackname'], s: [], pos: ['path'] },
  'select-string': { v: ['pattern', 'path', 'include', 'exclude', 'encoding', 'context', 'inputobject', 'culture'], s: ['simplematch', 'casesensitive', 'quiet', 'list', 'notmatch', 'allmatches', 'raw', 'noemphasis'], pos: ['pattern', 'path'] },
  'join-path': { v: ['path', 'childpath', 'additionalchildpath', 'credential'], s: ['resolve'], pos: ['path', 'childpath'] },
  'invoke-webrequest': { v: ['uri', 'method', 'custommethod', 'body', 'form', 'outfile', 'infile', 'headers', 'contenttype', 'useragent', 'timeoutsec', 'credential', 'token', 'authentication', 'websession', 'sessionvariable', 'proxy', 'maximumredirection'], s: ['usebasicparsing', 'skipcertificatecheck', 'usedefaultcredentials'], pos: ['uri'] },
  'start-process': { v: ['path', 'argumentlist', 'workingdirectory', 'verb', 'windowstyle', 'credential', 'redirectstandardoutput', 'redirectstandarderror', 'redirectstandardinput'], s: ['wait', 'nonewwindow', 'usenewenvironment', 'loaduserprofile'], pos: ['path', 'argumentlist'] },
  'invoke-expression': { v: ['command'], s: [], pos: ['command'] },
};
PS_SPEC['invoke-restmethod'] = PS_SPEC['invoke-webrequest'];
const PS_FOREACH = { v: ['membername', 'argumentlist', 'inputobject', 'begin', 'process', 'end', 'throttlelimit'], s: ['parallel'], pos: ['membername'] };
const PS_ARCHIVE = { v: ['path', 'destinationpath', 'compressionlevel'], s: ['update', 'force', 'passthru'], pos: ['path', 'destinationpath'] };
const PS_PARAM_ALIASES = { literalpath: 'path', lp: 'path', pspath: 'path', filepath: 'path', head: 'totalcount', first: 'totalcount', last: 'tail',
  ea: 'erroraction', wa: 'warningaction', ev: 'errorvariable', ov: 'outvariable', args: 'argumentlist', target: 'value', ad: 'directory', af: 'file' };
const PS_COMMON_V = ['erroraction', 'warningaction', 'informationaction', 'errorvariable', 'warningvariable', 'outvariable', 'outbuffer', 'pipelinevariable'];
const PS_COMMON_S = ['verbose', 'debug', 'whatif', 'confirm', 'force', 'passthru'];
const PS_LONG_NAMES = ['literalpath', 'filepath', 'pspath'];

// Cmdlets that only look at metadata, and cmdlets that only transform or print their input.
const PS_META = new Set(['get-item', 'get-itemproperty', 'resolve-path', 'convert-path', 'get-filehash', 'test-path', 'split-path', 'get-acl', 'join-path']);
const PS_TEXT = new Set(['write-output', 'write-host', 'write-verbose', 'write-warning', 'write-error', 'write-debug', 'write-information', 'where-object',
  'select-object', 'sort-object', 'measure-object', 'group-object', 'format-table', 'format-list', 'format-wide', 'out-string', 'out-null', 'out-host',
  'convertto-json', 'convertfrom-json', 'convertto-csv', 'convertfrom-csv', 'foreach-object', 'get-unique', 'start-sleep', 'get-date', 'get-command', 'get-help']);
const PS_FILTERS = new Set(['where-object', 'select-object', 'sort-object']);
const PS_WRITERS = new Set(['set-content', 'add-content', 'clear-content', 'out-file', 'export-csv', 'export-clixml', 'set-item', 'set-itemproperty']);

/** An unquoted `-Name` / `-Name:value` word: [name, value | undefined], else null. */
function psParam(w) {
  if (w.quoted || w.group) return null;
  const m = /^-([A-Za-z][\w-]*)(?::([\s\S]*))?$/.exec(w.value);
  return m ? [m[1].toLowerCase(), m[2] || undefined] : null;
}

/** Binds arguments like PowerShell does: names by unique prefix, then positional parameters in order. */
function psBind(words, spec) {
  const values = {};
  const put = (n, parts) => {
    values[n] ??= [];
    for (const x of parts) values[n].push(x);
  };
  const on = new Set();
  const free = [];
  const extra = [];
  const v = [...spec.v, ...PS_COMMON_V];
  const sw = [...spec.s, ...PS_COMMON_S];
  const resolve = (n) => {
    if (sw.includes(n) || v.includes(n)) return n;
    if (Object.hasOwn(PS_PARAM_ALIASES, n)) return PS_PARAM_ALIASES[n];
    const hit = [...sw, ...v].find((x) => x.startsWith(n));
    if (hit) return hit;
    return PS_LONG_NAMES.some((x) => x.startsWith(n)) ? 'path' : null;
  };
  for (let i = 0; i < words.length; i += 1) {
    const p = psParam(words[i]);
    if (!p) {
      free.push(words[i].parts);
      continue;
    }
    const name = resolve(p[0]);
    if (name && v.includes(name)) {
      const parts = p[1] !== undefined ? words[i].parts.map((x, k) => (k ? x : x.slice(x.indexOf(':') + 1))) : words[(i += 1)]?.parts ?? [];
      put(name, parts);
      // `cat -e .env`: a short option of a native program with the same name takes no value.
      if (spec.native && p[0].length <= 2 && p[1] === undefined) for (const x of parts) extra.push(x);
    } else if (name) {
      if (!/^\$?false$/i.test(p[1] ?? '')) on.add(name);
    } else {
      // Unix-style clusters (`rm -rf`) belong to a native program on other systems.
      if (/^[a-z]{1,4}$/.test(p[0]) && p[0].includes('r')) on.add('recurse');
      extra.push(words[i].value);
    }
  }
  const order = (spec.pos ?? []).filter((n) => !values[n]);
  free.forEach((parts, k) => {
    if (k < order.length) put(order[k], parts);
    else for (const x of parts) extra.push(x);
  });
  return { get: (n) => values[n] ?? [], has: (n) => n in values, on, extra };
}

/** Provider and device prefixes that do not change which file is meant. */
function psPath(p) {
  return String(p).replace(/^(?:[\w.]{1,60}\\)?FileSystem::/i, '').replace(/^\\\\[?.]\\(?=[A-Za-z]:)/, '');
}

const psJoin = (dir, name) => (dir ? `${String(dir).replace(/[\\/]+$/, '')}/${name}` : name);
const psEnvName = (p) => /^(?:[\w.]{1,60}\\)?(?:env:|environment::)[\\/]?(.*)$/i.exec(p)?.[1];

/** The write of a file as the policy sees it: `echo value > path`; `env:X` is an export. */
function psWrite(paths, value = []) {
  const env = paths.map(psEnvName).filter((x) => x !== undefined);
  if (env.length) return { argv: ['export', ...env.map((n) => `${n}=${value.join(' ')}`)] };
  return { argv: ['echo', ...value], redirects: paths.map((target) => ({ op: '>', fd: null, target: psTarget(target) })) };
}

const psTarget = (t) => (/^(\$null|nul)$/i.test(t) ? '/dev/null' : psPath(t));

/** robocopy: `source destination [file...] [options]` → cp source files... destination. */
function robocopy(args) {
  const [from = '.', to = '.', ...rest] = args;
  const files = [];
  const redirects = [];
  let excluded = false;
  for (const x of rest) {
    const m = /^\/([\w+]+)(?::([\s\S]*))?$/.exec(x);
    if (!m) {
      if (!excluded) files.push(x);
      continue;
    }
    // The names after /XF and /XD are skipped, not copied.
    excluded = /^x[fd]$/i.test(m[1]);
    if (!m[2]) continue;
    if (/^(uni)?log\+?$/i.test(m[1])) redirects.push({ op: '>', fd: null, target: psTarget(m[2]) });
    else if (/^(job|save)$/i.test(m[1])) files.push(m[2]);
  }
  return { argv: ['cp', from, ...files.map((x) => psJoin(from, x)), to], redirects };
}

/** Commands that also exist as native programs: on Linux and macOS PowerShell runs those. */
const PS_NATIVE = new Set(['cat', 'cp', 'mv', 'rm', 'rmdir', 'ls', 'tee', 'sort', 'diff']);

/** Translates one PowerShell command: { argv, redirects?, scripts?, evalUsed?, up?, lit? }. */
function translatePs(words, up, piped, flags) {
  // `NODE_ENV=production npm ...` is Bash syntax; the rules for assignments still apply.
  const start = words.findIndex((w) => !ASSIGN.test(w.value));
  if (start > 0) return { ...translatePs(words.slice(start), up, piped, flags), assigns: words.slice(0, start).map((w) => w.value) };
  const head = words[0].value;
  const args = words.slice(1);
  const native = () => ({ argv: words.map((w) => w.value) });
  if (/\.(exe|cmd|bat)$/i.test(head) && !/^robocopy\.exe$/i.test(base(head))) return native();
  const plain = base(head);
  let name = PS_ALIASES.get(plain) ?? plain;
  const all = args.flatMap((w) => w.parts);
  if ((plain === 'curl' || plain === 'wget') && args.some((w) => /^(uri|method|outfile|infile|body|headers|usebasicparsing)$/.test(psParam(w)?.[0] ?? ''))) name = 'invoke-webrequest';
  if (name === 'robocopy') return robocopy(all);
  // The native `sort` reads and writes files.
  if (plain === 'sort' && !piped && args.length) return { argv: [args.some((w) => /^-(o|-output)/.test(w.value)) ? 'sort' : 'cat', ...args.map((w) => w.value)] };
  if (plain === 'sort' && args.some((w) => /^(-o.?|--output.*)$/.test(w.value) || /[\\/]|^\.\w/.test(w.value))) return native();
  if (name === 'foreach-object') {
    // `gci x | % Delete`: a method given by its name.
    const free = args.filter((w) => !psParam(w));
    if (free.length && PS_FILE_METHODS.test(free[0].value) && !free[0].group && psSpend(flags, up?.paths.length ?? 0))
      return translatePsCall({ name: `$_.${free[0].value}`, args: free.slice(1).flatMap((w) => w.parts), files: up && !up.text ? up.paths : [], keep: true, filtered: up?.filtered });
  }
  // `% FullName`: one property of every item; for the next command it is still the same file.
  if (name === 'foreach-object' && up && !up.text) {
    const member = psBind(args, PS_FOREACH).get('membername');
    if (member.length === 1 && /^\w+$/.test(member[0])) return { argv: ['echo', member[0]], up };
  }
  if (name === 'mkdir') return { argv: ['mkdir', ...all.filter((x) => !/^-\w+$/.test(x))] };
  if (name === 'get-location') return { argv: ['pwd'], lit: ['$PWD'] };
  if (name === 'pop-location') return { argv: ['popd'] };
  if (PS_TEXT.has(name)) {
    const res = { argv: ['echo', ...words.slice(1).map((w) => w.value)] };
    if (PS_FILTERS.has(name) && up) res.up = { ...up, filtered: true };
    else if (name === 'write-output') {
      res.lit = all;
      res.up = { paths: all, text: true };
    }
    return res;
  }
  if (['enter-pssession', 'new-pssession', 'invoke-command'].includes(name)) {
    const remote = args.some((w) => /^(computer|cn$|host|vm|session|connectionuri|sshc)/.test(psParam(w)?.[0] ?? '')) || (name === 'enter-pssession' && args.length);
    return { argv: [remote ? 'ssh' : name, ...all] };
  }
  const spec = PS_SPEC[name] ?? (PS_META.has(name) ? PS_READ : null);
  if (!spec) {
    if (!/^[a-z]+-[a-z]+$/.test(name)) return native();
    // An unknown cmdlet: its output file is still a write.
    const redirects = [];
    args.forEach((w, i) => {
      if (/^(outfile|filepath|destination|destinationpath|outputpath)$/.test(psParam(w)?.[0] ?? ''))
        for (const target of args[i + 1]?.parts ?? []) redirects.push({ op: '>', fd: null, target: psTarget(target) });
    });
    // `Expand-Archive a.zip dir`, `Compress-Archive a b.zip`: the second name is written.
    if (/^(expand|compress)-archive$/.test(name)) for (const target of psBind(args, PS_ARCHIVE).get('destinationpath')) redirects.push({ op: '>', fd: null, target: psTarget(target) });
    return { argv: [name, ...all], redirects };
  }

  const p = psBind(args, PS_NATIVE.has(plain) ? { ...spec, native: true } : spec);
  const own = p.get('path').map(psPath);
  const inherited = !p.has('path') && up && !(up.text && name === 'select-string') ? up : null;
  const paths = inherited ? inherited.paths.map(psPath) : own;
  let picks = [...p.get('filter'), ...p.get('include')];
  // A filter that matches every name is no filter.
  const everything = picks.some((x) => /^[*?.]*\*[*?.]*$/.test(x));
  if (everything && (name === 'remove-item' || name === 'get-childitem')) picks = [];
  if (picks.length > 1 && paths.length > 1 && !psSpend(flags, picks.length * paths.length)) return { argv: [name] };
  const picked = picks.length ? (paths.length ? paths : ['.']).flatMap((d) => picks.map((f) => psJoin(d.replace(/[\\/]\*$/, ''), f))) : [];
  const env = paths.map(psEnvName).filter((x) => x !== undefined);

  if (PS_WRITERS.has(name)) return psWrite(paths, [...p.get('value'), ...p.extra]);
  if (name === 'tee-object') return { argv: ['tee', ...paths, ...p.extra.filter((x) => !x.startsWith('-'))], up };
  if (env.length && name !== 'remove-item' && name !== 'new-item' && name !== 'test-path') return { argv: ['printenv', ...env.filter((x) => x && x !== '*')] };
  if (name === 'join-path') {
    const tail = [...p.get('childpath'), ...p.get('additionalchildpath'), ...p.extra].map((x) => (/^[\\/]/.test(x) ? x.replace(/^[\\/]+/, '') : x)).join('/');
    if (own.length > 1 && !psSpend(flags, own.length * (1 + tail.length / 100))) return { argv: [name] };
    const lit = own.map((d) => psJoin(d, tail));
    return { argv: ['ls', ...lit], lit, up: { paths: lit } };
  }
  if (PS_META.has(name)) return { argv: ['ls', ...paths], lit: ['get-item', 'resolve-path', 'convert-path'].includes(name) ? paths : undefined, up: { paths: [...paths, ...picked] } };
  if (name === 'get-childitem') {
    const dirs = paths.length ? paths : ['.'];
    return {
      argv: ['ls', ...dirs],
      up: { paths: picked.length ? picked : dirs, globs: picked.length ? [] : dirs.map((d) => psJoin(d, '*')), dirs, picks, skip: p.get('exclude'), recursive: p.on.has('recurse') || p.has('depth') },
    };
  }
  if (name === 'get-content' || name === 'import-csv' || name === 'select-string') {
    const pattern = p.get('pattern').map((x) => (x.startsWith('-') ? ` ${x}` : x));
    if (inherited?.recursive && !inherited.filtered) {
      const opts = [...inherited.picks.map((x) => `--include=${x}`), ...inherited.skip.map((x) => `--exclude=${x}`)];
      return { argv: ['grep', '-r', ...opts, ...(pattern.length ? pattern : ['']).flatMap((x) => ['-e', x]), '--', ...inherited.dirs] };
    }
    // `-Path dir\* -Include *.ts` reads only the picked files.
    const files = [...(picks.length ? paths.filter((x) => !/[\\/]\*$/.test(x)) : paths), ...(inherited && !inherited.filtered ? inherited.globs ?? [] : []), ...picked];
    if (name === 'select-string') return { argv: ['grep', ...pattern.flatMap((x) => ['-e', x]), '--', ...files, ...p.extra] };
    return { argv: ['cat', ...files, ...p.extra.map(psPath)] };
  }
  if (name === 'remove-item') {
    const recursive = p.on.has('recurse');
    // Only the matching files are deleted, like `find -delete`.
    const partial = picks.length && !PS_NATIVE.has(plain);
    if ((recursive && partial) || (inherited?.recursive && !recursive)) return { argv: ['find', ...paths, '-delete'], redirects: [] };
    // Only some of the items are deleted, and it is not known which: `$_` asks.
    if ((inherited?.filtered && !inherited.text) || args.some((w) => w.filtered)) return { argv: ['rm', ...(recursive ? ['-r'] : []), '$_'], reads: paths };
    const targets = [...paths, ...picked];
    // A native `rm` has no filters: their values are more files.
    if (recursive && (picks.length || everything)) targets.push(...(PS_NATIVE.has(plain) ? [...p.get('filter'), ...p.get('include')] : []), '$_');
    return { argv: ['rm', ...(recursive ? ['-r'] : []), ...targets, ...p.extra.filter((x) => !x.startsWith('-'))] };
  }
  if (name === 'copy-item' && (p.has('tosession') || p.has('fromsession'))) return { argv: ['scp', ...all] };
  if (name === 'copy-item' || name === 'move-item') {
    // Extra words (`cp a b dir` of the native program): the last one is written too.
    const extra = p.extra.filter((x) => !x.startsWith('-')).map(psPath);
    const to = p.has('destination') ? p.get('destination').map(psPath) : ['.'];
    return { argv: [name === 'copy-item' ? 'cp' : 'mv', ...paths, ...picked, ...extra, ...to], redirects: extra.slice(-1).map((target) => ({ op: '>', fd: null, target })) };
  }
  if (name === 'rename-item' && !psSpend(flags, paths.length > 1 ? paths.length * p.get('newname').length : 0)) return { argv: [name] };
  if (name === 'rename-item') return { argv: ['mv', ...paths, ...paths.flatMap((x) => p.get('newname').map((n) => `${x.slice(0, Math.max(x.lastIndexOf('/'), x.lastIndexOf('\\')) + 1)}${n}`))] };
  if (name === 'new-item') {
    if (env.length) return psWrite(paths, p.get('value'));
    if (paths.length > 1 && !psSpend(flags, paths.length * p.get('name').length)) return { argv: [name] };
    const targets = p.has('name') ? (paths.length ? paths : ['.']).flatMap((d) => p.get('name').map((n) => psJoin(d, n))) : [...paths, ...p.extra.filter((x) => !x.startsWith('-'))];
    const type = [...p.get('itemtype'), ...p.get('type')][0] ?? '';
    if (/^d/i.test(type)) return { argv: ['mkdir', ...targets], lit: targets };
    if (/link|junction/i.test(type)) return { argv: ['ln', '-s', ...p.get('value').map(psPath), ...targets] };
    return { argv: ['touch', ...targets] };
  }
  if (name === 'set-location' || name === 'push-location') return { argv: [name === 'set-location' ? 'cd' : 'pushd', ...paths] };
  if (name === 'invoke-webrequest' || name === 'invoke-restmethod') {
    const argv = ['curl', ...p.get('uri')];
    for (const m of [...p.get('method'), ...p.get('custommethod')]) argv.push('-X', m);
    for (const x of [...p.get('body'), ...p.get('form')]) argv.push('-d', x);
    for (const x of p.get('infile')) argv.push('-T', x);
    for (const x of p.get('headers')) argv.push('-H', x);
    for (const x of p.get('outfile')) argv.push('-o', psTarget(x));
    return { argv: [...argv, ...p.extra] };
  }
  if (name === 'start-process') {
    const list = [...p.get('argumentlist'), ...p.extra].flatMap((x) => x.split(/\s+/)).map((x) => x.replace(/^["']|["']$/g, '')).filter(Boolean);
    const redirects = [...p.get('redirectstandardoutput'), ...p.get('redirectstandarderror')].map((target) => ({ op: '>', fd: null, target: psTarget(target) }));
    for (const target of p.get('redirectstandardinput')) redirects.push({ op: '<', fd: null, target });
    return { argv: [...own, ...list], redirects };
  }
  // invoke-expression
  return { argv: [], evalUsed: true, scripts: [...p.get('command'), ...p.extra, ...(up?.text ? up.paths : [])] };
}

const PS_TEXT_TYPES = /^\[(system\.)?(string|regex|math|convert|guid|datetime|timespan|int|int32|int64|long|double|char|bool|console|array|text\.encoding|(io\.)?path)\]::/i;

// Methods that only work with text, numbers, dates and collections.
const PS_TEXT_METHODS = /^(split|replace|trim(start|end)?|contains(key|value)?|startswith|endswith|(last)?indexof(any)?|substring|pad(left|right)|to(string|char\w*|array|list|lower\w*|upper\w*|u?int\d*|double|decimal|boolean|shortdatestring|(local|universal)time)|equals|gettype|compareto|insert|remove|removeat|join|match(es)?|ismatch|getenumerator|gethashcode|add(days|hours|minutes|seconds|months|years)|clone|get(string|bytes)|foreach|where)$/i;
// Types whose static methods only compute; a call to any other type may run a program, so it asks.
const PS_SAFE_TYPES = /^\[(system\.)?(uri|version|enum|random|bitconverter|object|byte|decimal|float|single|datetimeoffset|environment|xml(\.[\w.]+)?|collections\.[\w.]+|linq\.[\w.]+|text\.[\w.]+|globalization\.[\w.]+|security\.(cryptography|principal)\.[\w.]+|diagnostics\.(stopwatch|fileversioninfo)|threading\.(thread|tasks\.task)|numerics\.biginteger|bigint|ipaddress|drawing\.[\w.]+|management\.automation\.(psparser|language\.parser)|net\.(dns|ipaddress|webutility|webrequest|servicepointmanager)|web\.httputility|io\.[\w.]+|runtime\.interopservices\.runtimeinformation)(\[\])?\]::/i;
// Methods that change or open the file they belong to.
const PS_FILE_METHODS = /^(delete|open\w*|moveto|copyto|createtext|appendtext|replace|encrypt|decrypt)$/i;
// A variable whose name says that it is a secret.
const PS_SECRET_ENV = /\$\{?env:(\w{0,80}(?:key|token|secret|pass|passwd|password|passphrase|pwd|credentials?|auth|authorization)s?\d{0,4}(?:_\w{0,80})?)(?!\w)/i;
// Methods that only read what their arguments name.
const PS_READ_METHODS = /^(?!\w*(?:save|write))(load|read|get|import|parse|exists|test|query|select|find|has|is|format|new$)/i;
// Methods that run a program or code.
const PS_RUN_METHODS = /^((begin)?invoke\w*|start|run|exec\w*|shellexecute\w*|add(script|command)|newscriptblock|createinstance|load(file|from|withpartialname))$/i;

/** .NET calls: `[IO.File]::WriteAllText(path, ...)`, `(Get-Item x).Delete()`. `files` — what the object is, when it is known. */
function translatePsCall({ name, args, files = [], keep = false, filtered = false, computed = false }) {
  const io = /^\[(?:system\.)?io\.(file|directory|streamwriter|streamreader|filestream|fileinfo|directoryinfo)\]::(\w+)$/i.exec(name);
  const paths = args.map((x) => psPath(x.replace(/^(\[[\w.]{1,60}\])+(?=.)/, '')));
  // An unknown call: the words are checked like the arguments of any program, together they keep `name, value` pairs.
  const words = [...files, ...args, ...(args.length > 1 ? [args.join(',')] : [])];
  const method = /(?:::|\.)(\w+)$/.exec(name.slice(-80))?.[1] ?? '';
  // It is not known what the call does with its arguments, so they count as read and, unless the name says "read", as written.
  // An argument that is an expression itself (`[string] 'x'`, `(gi x).FullName`, `[IO.Path]::GetFullPath('x')`) names files inside it.
  const named = (x) => [x.replace(/\.(FullName|Path|ProviderPath)$/i, ''), ...[...x.matchAll(/'([^'\r\n]{1,1000})'|"([^"\r\n]{1,1000})"/g)].map((m) => m[1] ?? m[2])];
  const written = PS_READ_METHODS.test(method) ? [] : paths.filter((x) => x && x.length <= 1000 && !/[\r\n]/.test(x)).flatMap(named);
  const unknown = { argv: ['ps-call', ...words], redirects: written.map((target) => ({ op: '>', fd: null, target: psTarget(target) })) };
  if (io) {
    const m = io[2].toLowerCase();
    const dir = io[1].toLowerCase().startsWith('directory');
    if (m === 'delete') return { argv: ['rm', ...(dir ? ['-r'] : []), ...paths.slice(0, 1)] };
    if (m === 'move' || m === 'replace') return { argv: ['mv', ...paths] };
    if (m === 'copy') return { argv: ['cp', ...paths.slice(0, 2)] };
    if (dir && m === 'createdirectory') return { argv: ['mkdir', ...paths] };
    if (/^(exists|get)/.test(m)) return { argv: ['ls', ...paths] };
    if (/^(read|opentext|openread)/.test(m)) return { argv: ['cat', ...paths.slice(0, 1)] };
    return psWrite(paths.slice(0, 1), args.slice(1));
  }
  if (/^\[(system\.)?environment\]::/i.test(name)) {
    if (/::getenvironmentvariables?$/i.test(name)) return { argv: ['printenv', ...args.slice(0, 1)] };
    if (/::setenvironmentvariable$/i.test(name)) return { argv: ['export', `${args[0] ?? ''}=${args[1] ?? ''}`] };
    return { argv: ['echo', ...args] };
  }
  if (/^\[(system\.management\.automation\.)?scriptblock\]::create$/i.test(name)) return { argv: [], evalUsed: true, scripts: args };
  if (PS_TEXT_TYPES.test(name) && !computed) return { argv: ['echo', ...args] };
  if (computed) return { ...unknown, evalUsed: true };
  if ((/process\]::start$/i.test(name) || /^shellexecute/i.test(method)) && args.length)
    return { argv: [args[0], ...args.slice(1).flatMap((x) => x.split(/\s+/)).filter(Boolean)], evalUsed: true };
  const foreign = /::\w+$/.test(name) && !/::(new|get\w*)$/i.test(name) && !PS_SAFE_TYPES.test(name);
  if (foreign || PS_RUN_METHODS.test(method) || /assembly\]::\w*load\w*$/i.test(name))
    return { ...unknown, evalUsed: true, scripts: /^(invokescript|addscript|newscriptblock|run|exec)$/i.test(method) ? args.slice(0, 1) : [] };
  // The object itself is the file; a very long name is not worth a check.
  const own = name.length > 1000 ? null : name.replace(/\.\w+$/, '');
  if (own === null && PS_FILE_METHODS.test(method)) return { ...unknown, evalUsed: true };
  // One of many items, or a file from a filtered list: the target of a deletion is not known exactly.
  const on = files.length ? files : [own];
  if (/\.delete$/i.test(name)) return { argv: ['rm', '-r', ...(keep ? ['$_'] : []), ...(filtered ? [] : on)], reads: filtered ? on : [] };
  if (/\.open(text|read)?$/i.test(name)) return { argv: ['cat', ...on] };
  if (files.length && /^(createtext|appendtext|openwrite)$/i.test(method)) return psWrite(files);
  if (/\.downloadfile\w*$/i.test(name)) return { argv: ['curl', ...args.slice(0, 1), '-o', psTarget(args[1] ?? '')] };
  if (/\.(upload\w+|(post|put|patch|delete)async)$/i.test(name)) return { argv: ['curl', '-X', 'POST', ...words] };
  if (/\.(moveto|copyto)$/i.test(name)) return { argv: [/moveto$/i.test(name) ? 'mv' : 'cp', ...on, ...paths.slice(0, 1)] };
  if (PS_TEXT_METHODS.test(method) && name.includes('.') && !name.includes('::') && !(files.length && /^(replace|foreach|where)$/i.test(method) && args.length)) return { argv: ['echo', ...args] };
  if (/^move\w+$/i.test(method) && args.length > 1) return { argv: ['mv', ...paths], reads: paths };
  if (/^(delete\w*|unlink|rmdir|remove(file|folder|dir\w*|item|tree))$/i.test(method) && args.length) return { argv: ['rm', '-r', ...paths], reads: paths };
  return unknown;
}

// Only the real switches of `start`: `/c/x/.env` is a path.
const CMD_START_SWITCH = /^\/(b|i|w|wait|min|max|separate|shared|low|normal|high|realtime|abovenormal|belownormal)$/i;

/** Translates `cmd /c` built-ins. */
function translateCmd(words) {
  // `call` and `start /b` run what follows them. A loop, not a recursion: there may be thousands of them.
  const values = words.map((w) => w.value);
  let at = 0;
  while (at < values.length && (/^@?(call|start)(\.exe)?$/i.test(values[at]) || (at > 0 && (!values[at] || CMD_START_SWITCH.test(values[at]))))) at += 1;
  if (at === values.length) return { argv: [values[0]] };
  const [head, ...rest] = values.slice(at);
  // `rd/s/q`, `/s/q`: switches may be glued together.
  const name = base(head.split('/')[0] || head).replace(/^@/, '');
  const isSwitch = (x) => /^(\/-?[a-z?]{1,2}(:[\w-]*)?)+$/i.test(x);
  const flags = [...(PS_ALIASES.has(name) ? [head.slice(head.split('/')[0].length)] : []), ...rest.filter(isSwitch)].join('').toLowerCase();
  const files = rest.filter((x) => !isSwitch(x));
  if (name === 'type') return { argv: ['cat', ...files] };
  if (['del', 'erase', 'rd', 'rmdir'].includes(name)) return { argv: ['rm', ...(flags.includes('/s') ? ['-r'] : []), ...files] };
  if (name === 'robocopy') return robocopy(rest);
  if (name === 'copy' || name === 'xcopy') {
    // `copy a + b target`; otherwise the second name is the target.
    const plus = files.length > 2 && files.some((x) => x.includes('+'));
    const list = files.flatMap((x, i) => (i < files.length - 1 ? x.split('+').filter(Boolean) : [x]));
    return { argv: ['cp', ...(plus || files.length < 3 ? list : [files[0], ...files.slice(2), files[1]])] };
  }
  if (name === 'move' || name === 'ren' || name === 'rename') return { argv: ['mv', ...files] };
  if (name === 'dir') return { argv: ['ls', ...files] };
  if (name === 'mklink') return { argv: ['ln', '-s', ...files] };
  if (name === 'cd' || name === 'chdir' || name === 'pushd') return { argv: ['cd', ...files] };
  if (name === 'set') return { argv: !files.length ? ['set'] : files[0].includes('=') ? ['export', files.join(' ')] : ['printenv', files[0]] };
  return { argv: [head, ...rest] };
}

const rawSegment = (r, pipedFrom, ps = true) => ({
  argv: r.argv, assigns: r.assigns ?? [], redirects: r.redirects ?? [], heredocs: [], pipedFrom, ps, scripts: r.scripts ?? [], evalUsed: Boolean(r.evalUsed),
});

const psOperator = (w) => !w.quoted && !w.group && /^(-[a-z]+|[-+*/%?:!=]+|\.\.|[.[+*/%-].*|.*\])$/i.test(w.value);

/** Files that a command finds and something later may read; a bare `*` says nothing. */
function psReads(paths) {
  const found = paths.filter((x) => x && !/(^|[\\/])[.*?+^$]+$/.test(x));
  return found.length ? [rawSegment({ argv: ['cat', ...found] }, false)] : [];
}

/** Joins the operands of `a + b`. What follows a variable may be a whole file name: `$dir + '.env'` → `$dir/.env`. */
const psConcat = (operands) => operands.reduce((x, y) => (/\$[\w:]{1,60}$/.test(x.slice(-64)) && /^[^\\/]/.test(y) ? `${x}/${y}` : x + y), '');

/** One statement/pipeline element → { segs, up, lit }. */
function buildPs(tokens, pipedFrom, up, ctx) {
  let words = [];
  const redirects = [];
  const blocks = [];
  const segs = [];
  let call = false;
  let assigned = null;
  let source = null; // the keyword of `switch -File x`
  let pending = null;
  let left = '';
  for (const t of tokens) {
    if (t.type === 'word') {
      segs.push(...t.segs);
      for (const c of t.calls) {
        if (c.args.length > 1 && !psSpend(ctx.flags, c.args.length)) break;
        const translated = translatePsCall(c);
        segs.push(rawSegment(translated, false), ...psReads(translated.reads ?? []));
      }
      if (pending) {
        for (const target of t.parts) redirects.push({ op: pending.op, fd: pending.fd, target: psTarget(target) });
        pending = null;
      } else words.push(t);
    } else if (t.type === 'redir') {
      if (t.target !== null) redirects.push({ op: t.op, fd: t.fd, target: t.target });
      else pending = t;
    } else if (t.type === 'block') blocks.push(t.raw);
    else if (t.type === 'call') call = true;
    else if (t.type === 'assign') {
      assigned = words[words.length - 1]?.value ?? '';
      left = words.map((x) => [x.value, ...x.calls.flatMap((c) => c.args)].join(' ')).join(' ');
      const file = psDriveVar(assigned);
      if (file !== null) redirects.push({ op: '>', fd: null, target: file });
      words = [];
    }
  }
  if (!call && !pipedFrom)
    while (words.length && !words[0].quoted && PS_KEYWORDS.has(words[0].value.toLowerCase())) {
      source = words[0].value.toLowerCase();
      words = words.slice(/^(function|filter)$/i.test(words[0].value) ? 2 : 1);
    }
  // `if ($env:API_KEY) { ... }` compares the value, it does not print it.
  const condition = /^(if|elseif|while|until)$/.test(source ?? '');
  if (condition) for (let i = segs.length - 1; i >= 0; i -= 1) if (segs[i].shown) segs.splice(i, 1);
  // `switch -File x { ... }` reads the file line by line.
  if (source === 'switch' && words.some((x) => /^f/.test(psParam(x)?.[0] ?? '')))
    segs.push(rawSegment({ argv: ['cat', ...words.flatMap((x) => (psParam(x) ? [psParam(x)[1] ?? ''] : x.parts)).filter(Boolean).map(psPath)] }, false));
  const loop = words.length > 2 && /^\$/.test(words[0].value) && /^in$/i.test(words[1].value);
  if (loop) words = words.slice(2);

  // `. script` runs its operand like `& script`.
  if (!ctx.cmd && words.length > 1 && !words[0].quoted && !words[0].item && words[0].value === '.') {
    call = true;
    words = words.slice(1);
  }

  let res = null;
  let found = null;
  const w = words[0];
  if (w) {
    // Without `&` a string, a variable, a group or a number is an expression, not a command.
    const expression = !call && (w.quoted || w.group || w.item || /^([$@[!+-]|\d+(\.|$))/.test(w.value));
    if (ctx.cmd) res = translateCmd(words);
    else if (!expression) res = !psSpend(ctx.flags, words.reduce((n, x) => n + (x.parts.length > 1 ? x.parts.length : 0), 0)) ? { argv: [] } : translatePs(words, pipedFrom ? up : null, pipedFrom, ctx.flags);
    else {
      const concat = words.length > 1 && words.length % 2 === 1 && words.every((x, i) => i % 2 === 0 || (x.value === '+' && !x.quoted));
      const single = words.length === 1 && !w.calls.length;
      const lit = concat ? [psConcat(words.filter((x, i) => i % 2 === 0).map((x) => x.value))] : single ? w.parts.slice() : null;
      // `(Get-Item x).FullName` is still the path.
      if (single && w.group && lit.length === 1) lit[0] = lit[0].replace(/\.(FullName|Path|ProviderPath)$/i, '');
      // Two operands in a row are not an expression we understand: check the words like the arguments of a program.
      const known = blocks.length || words.every((x, i) => i === 0 || psOperator(x) || psOperator(words[i - 1]) || /^\[[^\]]*\]$/.test(words[i - 1].value));
      res = { argv: [known ? 'echo' : 'ps-call', ...words.map((x) => x.value)], lit, up: single && w.up ? w.up : lit ? { paths: lit, text: true } : null };
    }
    found = res.up?.paths ?? null;
    // `$r.Headers['name'] = value`: the name is on the left side.
    if (/[^\w$:.{}]/.test(left.replace(/^(\[[\w.[\],]*\]\s*)+/, ''))) segs.push(rawSegment({ argv: ['ps-call', `${left} = ${words.map((x) => x.value).join(' ')}`] }, false));
    // The value of a variable whose name says "secret" would be printed.
    // A comparison prints True or False.
    const compared = condition || words.some((x) => !x.quoted && /^-(not|and|or|xor|[ci]?(eq|ne|gt|ge|lt|le|like|notlike|match|notmatch|in|notin|contains|notcontains)|is|isnot)$/i.test(x.value));
    const shown = expression && !compared && assigned === null ? words.slice(0, 50).map((x) => PS_SECRET_ENV.exec(x.value.slice(0, 2000))?.[1]).find(Boolean) : undefined;
    if (shown) segs.push({ ...rawSegment({ argv: ['printenv', shown] }, false), shown: true });
    const env = assigned === null ? undefined : /\$\{?env:(\w*)\}?$/i.exec(assigned)?.[1];
    if (env !== undefined) {
      if (!expression) segs.push(rawSegment(res, pipedFrom));
      res = { argv: ['export', `${env}=${words.map((x) => x.value).join(' ')}`] };
    } else if (assigned !== null && expression && !words.some((x) => x.calls.length)) res = { argv: [], assigns: [`ps:${words.map((x) => x.value).join(' ')}`] };
  }
  if (res || redirects.length) segs.push(rawSegment({ ...res, argv: res?.argv ?? [], redirects: [...(res?.redirects ?? []), ...redirects] }, pipedFrom, !ctx.cmd));
  segs.push(...psReads(res?.reads ?? []));
  // Files kept in a variable are used later under another name.
  if ((assigned !== null || loop) && w) {
    const name = PS_ALIASES.get(w.value.toLowerCase()) ?? w.value.toLowerCase();
    if (found && !/^(test-path|get-filehash|get-acl|split-path)$/.test(name)) segs.push(...psReads(found));
  }
  const inner = { ...ctx, depth: ctx.depth + 1, ...(up && pipedFrom ? { item: up.paths, filtered: Boolean(up.filtered) } : {}) };
  for (const raw of blocks) {
    const sub = parsePs(raw, inner);
    for (const x of sub.segs) segs.push(x);
    // `% { $_.FullName }`: what the block returns flows on.
    if (res && !res.up && sub.up && w && /^(%|foreach|foreach-object)$/i.test(w.value)) res.up = sub.up;
  }
  // `gci | ? { ... }`: the block does not change what flows on.
  const args = words.length === 1 ? w.parts : res?.lit?.length === 1 && words[1]?.value === '+' ? [...res.lit, ...words.filter((x) => x.value !== '+').map((x) => x.value)] : null;
  return { segs, args, up: res?.up ?? null, lit: assigned === null && !redirects.length && !blocks.length ? res?.lit ?? null : null };
}

/** Parses PowerShell (or `cmd /c`, ctx.cmd) text into raw segments. `lit` — the value of a single literal/path expression. */
function parsePs(text, ctx) {
  if (ctx.depth) ctx.flags.nested = (ctx.flags.nested ?? 0) + text.length;
  if (ctx.flags.broken || ctx.depth > PS_MAX_DEPTH || ctx.flags.nested > PS_MAX_NESTED) {
    ctx.flags.broken = true;
    return { segs: [], up: null, lit: null, args: [] };
  }
  const tokens = ctx.cmd ? lexCmd(text) : lexPs(text, ctx);
  const segs = [];
  let part = [];
  let piped = false;
  let count = 0;
  let last = { up: null, lit: null };
  const end = (nextPiped) => {
    if (part.length) {
      last = buildPs(part, piped, last.up, ctx);
      for (const x of last.segs) segs.push(x);
      count += 1;
    }
    part = [];
    piped = nextPiped;
  };
  for (const t of tokens) {
    if (t.type === 'op') end(t.value === '|');
    else part.push(t);
  }
  end(false);
  const lit = count === 1 ? last.lit : null;
  // `args` — the words of an argument list, as text when they are not literal.
  const blocksOnly = tokens.every((t) => t.type === 'block' || t.type === 'op');
  return { segs, up: count ? last.up : null, lit, args: (count === 1 ? last.args : null) ?? lit ?? (blocksOnly ? [] : [text]) };
}

/** Script text of `powershell -Command ...` / `-EncodedCommand ...`; null — a script file, stdin or nothing. */
function powershellScript(a) {
  for (let i = 1; i < a.length; i += 1) {
    const m = /^(?:--?|\/)([A-Za-z]+)$/.exec(a[i]);
    if (!m) return a[i] === '-' || /\.ps1$/i.test(a[i]) ? null : a.slice(i).join(' ');
    const n = m[1].toLowerCase();
    if ('command'.startsWith(n)) return a[i + 1] === '-' ? null : a.slice(i + 1).join(' ');
    if (n === 'ec' || 'encodedcommand'.startsWith(n)) return Buffer.from(a[i + 1] ?? '', 'base64').toString('utf16le');
    if ('file'.startsWith(n)) return null;
    if (['ep', 'wd'].includes(n) || ['executionpolicy', 'windowstyle', 'version', 'outputformat', 'inputformat', 'configurationname', 'workingdirectory', 'settingsfile', 'custompipename'].some((x) => x.startsWith(n))) i += 1;
  }
  return null;
}

/**
 * Splits a command into a flat list of simple commands.
 * Segment: { argv, assigns, redirects, heredocs, pipedFrom, shellFromPipe, depth }.
 * `dialect`: 'bash', 'ps' (PowerShell) or 'cmd'.
 * `tooDeep` — nesting exceeded (the policy treats it as a denial).
 */
export function analyze(command, depth = 0, dialect = 'bash') {
  const result = { segments: [], tooDeep: false };
  if (depth > MAX_DEPTH) {
    result.tooDeep = true;
    return result;
  }
  const nested = [];
  const flags = { broken: false };
  const text = String(command ?? '');
  const raws = dialect === 'bash'
    ? toSegments(lex(text, nested, flags))
    : parsePs(text, { flags, depth: 0, item: null, cmd: dialect === 'cmd' }).segs;
  if (flags.broken) {
    result.tooDeep = true;
    // Already a denial: do not spend time on the rest.
    if (dialect !== 'bash') return result;
  }
  let prevRaw = null;
  for (const raw of raws) {
    const firstBase = base(raw.argv[0] ?? '');
    const { argv, assigns, scripts, wrappers, dynamic, replacers } = unwrap(raw.argv, raw.assigns);
    for (const script of raw.scripts ?? []) scripts.push({ text: script, dialect: 'ps' });
    const isShell = SHELLS.has(base(argv[0] ?? '')) || POWERSHELLS.has(base(argv[0] ?? ''));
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
      evalUsed: wrappers.includes('eval') || firstBase === 'eval' || Boolean(raw.evalUsed),
      ps: Boolean(raw.ps),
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
      const sub = typeof script === 'string' ? analyze(script, depth + 1) : analyze(script.text, depth + 1, script.dialect);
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
