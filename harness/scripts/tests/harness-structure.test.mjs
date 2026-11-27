// Structural checks of the agent and skill definitions shipped with the harness.
// Resolves both layouts: the template repo (harness/scripts/tests -> harness/claude) and an installed
// project (scripts/harness/tests -> .claude). Skips gracefully when neither directory exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BASES = [join(HERE, '..', '..', 'claude'), join(HERE, '..', '..', '..', '.claude')];
const base = BASES.find((b) => existsSync(join(b, 'agents')) || existsSync(join(b, 'skills')));

const fm = (p) => {
  const m = readFileSync(p, 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  return Object.fromEntries(m[1].split(/\r?\n/).map((l) => l.match(/^([\w-]+):\s*(.*)$/)).filter(Boolean).map((x) => [x[1], x[2]]));
};

test('agents (except Explore) have Skill in tools; reviewer stays read-only', { skip: !base || !existsSync(join(base || '', 'agents')) }, () => {
  const dir = join(base, 'agents');
  const files = readdirSync(dir).filter((f) => f.endsWith('.md'));
  assert.ok(files.length > 0);
  for (const f of files) {
    const tools = (fm(join(dir, f)).tools || '').split(',').map((x) => x.trim());
    if (f === 'Explore.md') assert.ok(!tools.includes('Skill'), f);
    else assert.ok(tools.includes('Skill'), `${f}: no Skill in tools`);
  }
  if (existsSync(join(dir, 'reviewer.md'))) assert.equal(fm(join(dir, 'reviewer.md')).disallowedTools, 'Edit, Write, NotebookEdit');
});

test('every SKILL.md has a matching name and a trigger-style description <= 400 chars', { skip: !base || !existsSync(join(base || '', 'skills')) }, () => {
  const dir = join(base, 'skills');
  const names = readdirSync(dir).filter((n) => existsSync(join(dir, n, 'SKILL.md')));
  assert.ok(names.length > 0);
  for (const n of names) {
    const f = fm(join(dir, n, 'SKILL.md'));
    assert.equal(f.name, n);
    assert.ok(f.description && f.description.length <= 400, `${n}: description length ${f.description?.length}`);
    assert.match(f.description, /\b(use|invoke|call|load|run)\b/i, `${n}: description must state when to invoke`);
    // a skill must not launch an agent of another type around the reviewer guard
    for (const k of ['context', 'agent', 'allowed-tools']) assert.ok(!(k in f), `${n}: forbidden field ${k}`);
  }
});
