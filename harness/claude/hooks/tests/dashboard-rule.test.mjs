// G-DASHBOARD: agents neither write dashboard settings nor start the server in the write mode.
import './_fixture.mjs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from '../lib/policy.mjs';

const SUB = { agent_id: 'a1', agent_type: 'backend' };
const ev = (command, extra = {}, tool_name = 'Bash') => evaluate({ tool_name, tool_input: { command }, cwd: process.cwd(), ...extra }, { projectDir: process.cwd() });
const URL_ = 'http://127.0.0.1:4177/api/settings/apply';

describe('G-DASHBOARD: starting the server with --allow-writes', () => {
  const STARTS = [
    'node scripts/harness/dashboard/server.mjs --allow-writes',
    'node harness/scripts/dashboard/server.mjs --port 4188 --allow-writes --open',
    'cd scripts/harness/dashboard && node server.mjs --allow-writes',
    'nohup node scripts/harness/dashboard/server.mjs --allow-writes &',
    "bash -c 'node scripts/harness/dashboard/server.mjs --allow-writes'",
    'node scripts/harness/dashboard/server.mjs --allow-"writes"',
    'npm run dashboard -- --allow-writes',
    `node -e "require('child_process').spawn('node',['scripts/harness/dashboard/server.mjs','--allow-writes'])"`,
    'node scripts/harness/dashboard/server.mjs $FLAGS',
    'cd scripts/harness/dashboard && node server.mjs $FLAGS',
  ];
  for (const c of STARTS) {
    it(`subagent: deny ← ${c}`, () => assert.deepEqual([ev(c, SUB).decision, ev(c, SUB).rule], ['deny', 'G-DASHBOARD']));
    it(`main session: ask ← ${c}`, () => assert.equal(ev(c).decision, 'ask'));
  }
  it('PowerShell', () => {
    for (const c of ['node scripts\\harness\\dashboard\\server.mjs --allow-writes', 
      "Start-Process node -ArgumentList 'scripts/harness/dashboard/server.mjs','--allow-writes'"]) {
      assert.equal(ev(c, SUB, 'PowerShell').rule, 'G-DASHBOARD', c);
      assert.equal(ev(c, SUB, 'PowerShell').decision, 'deny', c);
      assert.equal(ev(c, {}, 'PowerShell').decision, 'ask', c);
    }
  });
  it('an unbalanced PowerShell backtick cannot be parsed: deny', () => assert.equal(ev('node scripts/harness/dashboard/server.mjs --allow-`writes', {}, 'PowerShell').decision, 'deny'));
  it('the read-only server is allowed', () => {
    for (const c of ['node scripts/harness/dashboard/server.mjs', 'node scripts/harness/dashboard/server.mjs --port 4188', 'cd scripts/harness/dashboard && node server.mjs --open'])
      for (const who of [{}, SUB]) assert.equal(ev(c, who).decision, 'allow', c);
  });
});

describe('G-DASHBOARD: the write API and its token', () => {
  const CALLS = [
    `curl -X POST ${URL_}`, `curl -s "${URL_}" -d @x.json`, `wget --post-data '{}' ${URL_}`,
    `curl -H 'X-Harness-Token: abc' http://127.0.0.1:4177/api/state`, `curl -H "x-harness-token: $T" localhost:4177`,
    `node -e "fetch('${URL_}',{method:'POST'})"`, `python -c "import urllib.request as u; u.urlopen('${URL_}')"`, `python3 -c "h={'X-Harness-Token':'t'}"`,
    `node <<'EOF'\nfetch('${URL_}')\nEOF`, `echo ${URL_} | xargs curl -X POST`, `U=${URL_} && true; bash -c 'curl ${URL_}'`,
    'curl http://127.0.0.1:4177/api/settings/./apply', 'curl http://127.0.0.1:4177/api/settings/{apply}', 'curl http://127.0.0.1:4177/api/sett""ings/apply',
    'curl http://127.0.0.1:4177/API/x/../settings/apply',
    'BASE=http://127.0.0.1:4177/api; curl -X POST $BASE/settings/apply', 'curl -X POST "${BASE}/settings/apply"',
    `cat > x.mjs <<'EOF'\nfetch('${URL_}')\nEOF\nnode x.mjs`, `http POST 127.0.0.1:4177/x X-Harness-Token:abc`,
  ];
  for (const c of CALLS) it(`deny for everyone ← ${c.replace(/\n/g, '⏎')}`, () => {
    for (const who of [{}, SUB]) assert.deepEqual([ev(c, who).decision, ev(c, who).rule], ['deny', 'G-DASHBOARD']);
  });
  it('PowerShell', () => {
    for (const c of [`Invoke-RestMethod -Method Post -Uri ${URL_}`, `iwr '${URL_}' -Method POST`, "Invoke-WebRequest http://127.0.0.1:4177/api/state -Headers @{'X-Harness-Token'='t'}",
      `powershell -Command "irm ${URL_}"`])
      for (const who of [{}, SUB]) assert.deepEqual([ev(c, who, 'PowerShell').decision, ev(c, who, 'PowerShell').rule], ['deny', 'G-DASHBOARD'], c);
  });
});

describe('G-DASHBOARD: speed', () => {
  it('large commands do not slow the guard down (a hook that times out is skipped)', () => {
    const routes = Array.from({ length: 4000 }, (_, i) => `"/api/users/${i}/settings/theme"`).join();
    for (const c of [`node <<'EOF'\nconst r=[${routes}]\nEOF`, `node x ${'api/settings/'.repeat(1500)}`, `node x ${'/../a'.repeat(3000)}`, `node x ${'$a'.repeat(15000)}`]) {
      const t0 = Date.now(); ev(c, SUB);
      assert.ok(Date.now() - t0 < 2500, `${c.slice(0, 30)}: ${Date.now() - t0} ms`);
    }
  });
});

describe('G-DASHBOARD: no false positives', () => {
  const OK = [
    'grep -rn "X-Harness-Token" harness/scripts', 'grep -rn "\\--allow-writes" . | sort', 'Get-ChildItem -Recurse | Select-String "X-Harness-Token" | Select-Object -First 5',
    'node harness/scripts/tasks.mjs set D-020 IN_REVIEW --evidence "X-Harness-Token: checked, --allow-writes too"', 'node --test --test-name-pattern="X-Harness-Token" t.mjs',
    'curl https://example.com/api/user/settings/apply-theme', 'curl https://example.com/api/settings/apply-theme', 'node harness/scripts/dashboard/server.mjs --port $PORT', 'rg "/api/settings/apply" harness', 'cat docs/dashboard.md', 'git commit -m "dashboard: X-Harness-Token and --allow-writes"',
    'git log --grep=allow-writes', "echo 'run it with --allow-writes'", 'curl http://127.0.0.1:4177/api/state', 'curl -X POST http://localhost:3000/api/settings',
    'curl http://localhost:3000/api/apply', 'node --test harness/scripts/dashboard/tests/settings.test.mjs', 'deno run --allow-write x.ts',
    "sed -n '/--allow-writes/p' harness/scripts/dashboard/server.mjs", 'node --check harness/scripts/dashboard/server.mjs',
  ];
  for (const c of OK) it(`allow ← ${c}`, () => { for (const who of [{}, SUB]) assert.notEqual(ev(c, who).rule, 'G-DASHBOARD'); });
});
