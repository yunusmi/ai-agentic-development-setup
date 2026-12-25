import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shares, since } from '../public/screens/usage.js';

test('shares of all tokens, the biggest first', () => {
  const row = (key, total) => ({ key, calls: 1, input: 1, cache_create: 2, output: 3, cache_read: total - 6, total });
  const r = shares({ rows: [row('qa', 100), row('backend', 300)], total: { total: 400 } });
  assert.deepEqual(r.map((x) => [x.key, x.share, x.input]), [['backend', 75, 3], ['qa', 25, 3]]);
  assert.deepEqual(shares({ rows: [], total: { total: 0 } }), []);
});

test('periods start at local midnight', () => {
  const now = new Date(2026, 0, 15, 17, 52).getTime();
  assert.equal(since('today', now), new Date(2026, 0, 15).toISOString());
  assert.equal(since('week', now), new Date(2026, 0, 9).toISOString());
  assert.equal(since('all', now), '');
});
