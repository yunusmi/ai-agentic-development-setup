import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { aggregate, parseFile, slugOf } from '../usage.mjs';

const rec = (id, ts, usage, model = 'm-a', content = []) =>
  JSON.stringify({ type: 'assistant', timestamp: ts, message: { id, model, content, usage } });
const u = (i, o, cr, cc) => ({ input_tokens: i, output_tokens: o, cache_read_input_tokens: cr, cache_creation_input_tokens: cc });

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'usage-'));
  writeFileSync(join(dir, 's1.jsonl'), [
    rec('a', '2026-01-01T00:00:00Z', u(1, 2, 10, 5), 'm-a', [{ type: 'tool_use', id: 't1' }, { type: 'text' }]),
    rec('a', '2026-01-01T00:00:01Z', u(1, 50, 10, 5), 'm-a', [{ type: 'tool_use', id: 't2' }]), // streaming: same id, another block
    'not json',
    '',
    rec('b', '2026-01-01T01:00:00Z', u(3, 4, 0, 0), 'm-b'),
    JSON.stringify({ type: 'user', message: { content: 'x' } }),
  ].join('\n'));
  mkdirSync(join(dir, 's1', 'subagents'), { recursive: true });
  writeFileSync(join(dir, 's1', 'subagents', 'agent-x.jsonl'), rec('c', '2026-01-01T00:30:00Z', u(7, 7, 7, 7), 'm-b'));
  writeFileSync(join(dir, 's1', 'subagents', 'agent-x.meta.json'), JSON.stringify({ agentType: 'reviewer' }));
  return dir;
}

test('slugOf: non-ASCII and slashes -> dash', () => {
  assert.equal(slugOf('/a/Pr\u00e9 b_c'), '-a-Pr--b-c');
});

test('dedup by message.id takes the maximum', () => {
  const calls = parseFile(join(fixture(), 's1.jsonl'));
  assert.equal(calls.length, 2);
  const a = calls.find((c) => c.output === 50);
  assert.ok(a);
  assert.equal(a.tool_uses, 2); // unique tool_use ids across all message.id lines
});

test('<synthetic> with zero usage is not counted', () => {
  const dir = mkdtempSync(join(tmpdir(), 'usage-'));
  writeFileSync(join(dir, 's.jsonl'), [
    rec('x', '2026-01-01T00:00:00Z', u(0, 0, 0, 0), '<synthetic>'),
    rec('y', '2026-01-01T00:00:01Z', u(1, 1, 0, 0), 'm-a'),
  ].join('\n'));
  assert.equal(parseFile(join(dir, 's.jsonl')).length, 1);
});

test('aggregates by agent and total', () => {
  const r = aggregate({ projectDir: fixture(), by: 'agent' });
  assert.equal(r.total.calls, 3);
  assert.equal(r.total.total, 66 + 7 + 28);
  assert.deepEqual(r.rows.map((x) => x.key).sort(), ['main', 'reviewer']);
  assert.equal(r.rows.find((x) => x.key === 'reviewer').total, 28);
  assert.equal(r.total.duration_s, 3600);
});

test('by model and by file', () => {
  const d = fixture();
  assert.deepEqual(aggregate({ projectDir: d, by: 'model' }).rows.map((x) => x.key).sort(), ['m-a', 'm-b']);
  assert.equal(aggregate({ projectDir: d, by: 'file' }).rows.length, 2);
});

test('time and session filters', () => {
  const d = fixture();
  const r = aggregate({ projectDir: d, since: '2026-01-01T00:15:00Z', until: '2026-01-01T00:45:00Z' });
  assert.equal(r.total.calls, 1);
  assert.equal(aggregate({ projectDir: d, session: 'nope' }).total.calls, 0);
});

test('a broken or missing file does not crash', () => {
  assert.deepEqual(parseFile('/nonexistent/x.jsonl'), []);
  assert.equal(aggregate({ projectDir: '/nonexistent' }).total.calls, 0);
});

test('Skill calls are counted by name, --by skill', () => {
  const dir = mkdtempSync(join(tmpdir(), 'usage-'));
  const sk = (id, name) => ({ type: 'tool_use', id, name: 'Skill', input: { skill: name } });
  writeFileSync(join(dir, 's.jsonl'), [
    rec('a', '2026-01-01T00:00:00Z', u(1, 1, 0, 0), 'm-a', [sk('t1', 'quality-gate'), { type: 'tool_use', id: 't2', name: 'Bash', input: {} }]),
    rec('a', '2026-01-01T00:00:01Z', u(1, 2, 0, 0), 'm-a', [sk('t1', 'quality-gate')]), // repeated block of the same message.id
    rec('b', '2026-01-01T00:01:00Z', u(1, 1, 0, 0), 'm-a', [sk('t3', 'database-migration'), sk('t4', 'quality-gate')]),
  ].join('\n'));
  const calls = parseFile(join(dir, 's.jsonl'));
  assert.deepEqual(calls.flatMap((c) => c.skills).sort(), ['database-migration', 'quality-gate', 'quality-gate']);
  const r = aggregate({ projectDir: dir, by: 'skill' });
  assert.deepEqual(r.rows.map((x) => [x.key, x.calls]), [['quality-gate', 2], ['database-migration', 1]]);
  assert.equal(r.total.calls, 3);
  assert.equal(aggregate({ projectDir: dir, by: 'agent' }).total.skill_calls, 3);
  assert.equal(aggregate({ projectDir: fixture(), by: 'skill' }).total.calls, 0);
});

