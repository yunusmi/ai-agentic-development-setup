import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { spawnSpec } from '../gate.mjs';
import { checkMarkdown, render } from '../lib/tasks-core.mjs';

const GATE = join(dirname(fileURLToPath(import.meta.url)), '..', 'gate.mjs');

test('spawnSpec leaves the command untouched outside Windows and for real executables', () => {
  assert.deepEqual(spawnSpec(['npm', 'run', 'a b'], 'linux'), ['npm', ['run', 'a b'], {}]);
  assert.deepEqual(spawnSpec(['node.exe', '--test', 'a b'], 'win32'), ['node.exe', ['--test', 'a b'], {}]);
});

test('spawnSpec quotes shim arguments for cmd.exe and refuses what cannot be quoted', () => {
  const [, args, opts] = spawnSpec(['npm', 'run', 'lint & calc', '@x/web'], 'win32');
  assert.deepEqual(args, ['/d', '/s', '/c', '"npm run "lint & calc" @x/web"']);
  assert.equal(opts.windowsVerbatimArguments, true);
  assert.equal(spawnSpec(['npm', 'C:\\a b\\'], 'win32')[1][3], '"npm "C:\\a b\\\\""');
  for (const bad of ['a"b', '%PATH%', 'a\nb']) assert.throws(() => spawnSpec(['npm', bad], 'win32'), /safely/);
});

test('a TASKS.md checked out with CRLF is not stale, a hand edit still is', () => {
  const root = mkdtempSync(join(tmpdir(), 'crlf-'));
  const data = { name: 'R', markdown: { path: 'TASKS.md' }, tasks: [] };
  writeFileSync(join(root, 'TASKS.md'), render(data).replaceAll('\n', '\r\n'));
  assert.deepEqual(checkMarkdown(data, root), []);
  writeFileSync(join(root, 'TASKS.md'), render(data) + 'x');
  assert.equal(checkMarkdown(data, root).length, 1);
});

test('gate run really executes npm scripts: a green and a red one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-npm-'));
  const git = (...a) => spawnSync('git', a, { cwd: dir });
  const pkg = (code) => writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'solo', scripts: { test: `node -e "process.exit(${code})"` } }));
  const env = { ...process.env };
  for (const k of ['HARNESS_CONFIG', 'HARNESS_ALLOW_CONFIG_OVERRIDE', 'GATE_FAKE_RUNNER']) delete env[k];
  const run = () => spawnSync(process.execPath, [GATE, 'run'], { cwd: dir, encoding: 'utf8', env });
  git('init', '-q');
  pkg(0);
  const ok = run();
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /OK\s+npm run test/);
  pkg(3);
  assert.equal(run().status, 1);
  assert.equal(JSON.parse(readFileSync(join(dir, '.claude/state/gate.json'), 'utf8')).ok, false);
});
