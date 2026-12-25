import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { introDelay, parseRoute, shortcuts, SCREENS } from '../public/lib/router.js';
import { connect } from '../public/lib/live.js';
import * as f from '../public/lib/format.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
const css = readFileSync(join(PUBLIC, 'styles.css'), 'utf8');

test('routes: a screen, its parameter, unknown and broken addresses', () => {
  assert.deepEqual(parseRoute('#/tasks/T-021'), { name: 'tasks', params: ['T-021'] });
  assert.deepEqual(parseRoute('#/tasks/%D0%90'), { name: 'tasks', params: ['А'] });
  assert.deepEqual(parseRoute('#/tasks/%zz'), { name: 'tasks', params: ['%zz'] });
  for (const h of ['', '#', '#/nope', '#/constructor', undefined]) assert.deepEqual(parseRoute(h), { name: 'overview', params: [] });
  assert.equal(SCREENS.length, 10);
});

test('the header stays in place: space for the scrollbar is always reserved', () => {
  assert.match(css, /html \{[^}]*scrollbar-gutter: stable/);
});

test('shortcuts: any keyboard layout, not inside fields, G expires', () => {
  let t = 0;
  const key = shortcuts(() => t), press = (code, o = {}) => key({ code, key: o.key ?? '', ...o });
  assert.equal(press('KeyK', { ctrlKey: true, key: 'л' }), 'palette');
  assert.equal(press('KeyK', { metaKey: true, inField: true }), 'palette');
  assert.equal(press('Slash', { key: '?' }), 'help');
  for (const [code, name] of [['KeyO', 'overview'], ['KeyT', 'tasks'], ['KeyF', 'files']]) { assert.equal(press('KeyG'), null); assert.equal(press(code, { key: 'е' }), name); }
  press('KeyG'); t += 2000; assert.equal(press('KeyT'), null);
  press('KeyG', { inField: true }); assert.equal(press('KeyT'), null);
  press('KeyG'); assert.equal(press('KeyT', { inField: true }), null);
  assert.equal(press('Digit7', { key: '?', inField: true }), null);
  assert.equal(press('KeyT', { ctrlKey: true }), null);
});

test('intro: at least 2 s, at most 4 s', () => {
  assert.equal(introDelay(300, true), 1700);
  assert.equal(introDelay(2500, true), 0);
  assert.equal(introDelay(300, false), 3700);
  assert.equal(introDelay(5000, false), 0);
});

test('live stream: state, events, reconnection after a closed connection, stop', async () => {
  const made = [], seen = [];
  class Source {
    constructor(url) { this.url = url; this.on = {}; this.readyState = 1; made.push(this); }
    addEventListener(type, fn) { this.on[type] = fn; }
    close() { this.readyState = 2; }
  }
  const stop = connect({ onState: (s) => seen.push(s.n), onEvent: (e) => seen.push(e.type), onStatus: (ok) => seen.push(ok) }, { Source, retryMs: 5 });
  made[0].on.state({ data: '{"n":1}' });
  made[0].on.event({ data: '{"type":"gate.run"}' });
  made[0].readyState = 0; made[0].onerror(); // the browser reconnects itself
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(made.length, 1);
  made[0].readyState = 2; made[0].onerror();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(made.length, 2);
  assert.deepEqual(seen, [true, 1, 'gate.run', false, false]);
  stop(); made[1].onerror();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(made.length, 2);
});

test('words and numbers', () => {
  assert.deepEqual([1, 2, 5, 11, 21, 104].map((n) => f.plural(n, 'a', 'b', 'c')), ['a', 'b', 'c', 'c', 'a', 'b']);
  assert.deepEqual([999, 1000, 96400, 999600, 3.1e6].map(f.compact), ['999', '1 тыс.', '96 тыс.', '1 млн', '3,1 млн']);
  assert.deepEqual([45e3, 18 * 60e3, 65 * 60e3, 72 * 3600e3].map(f.span), ['45 с', '18 мин', '1 ч 05 мин', '3 дн']);
  assert.equal(f.duration(72000), '1 мин 12 с');
  assert.deepEqual([f.clock('x'), f.ago(null), f.percent(1, 0)], ['—', 'нет сигналов', 0]);
  const now = new Date(2026, 0, 15, 17, 52).getTime();
  assert.equal(f.when(now - 60000, now), '17:51');
  assert.equal(f.when(new Date(2026, 0, 14, 9, 5), now), '14.01 09:05');
  assert.equal(f.dayName('2026-01-14', now), 'Вчера');
  assert.equal(f.describe({ type: 'gate.run', ok: false, task: 'T-1', checks: [{ name: 'npm run test', ok: false }] }), 'gate красный · T-1: test');
  assert.equal(f.describe({ type: 'future.type', task: 'T-1' }), 'future.type · T-1');
});

test('data reaches the page only as text; no inline styles or scripts, which the CSP forbids', () => {
  for (const file of files(PUBLIC).filter((x) => /\.(js|html)$/.test(x))) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|\beval\(|new Function/, file);
    assert.doesNotMatch(text, /<[a-z]+[^>]*\sstyle=|<script(?![^>]*\ssrc=)/, file);
    assert.doesNotMatch(text, /\b(?:src|href)=["']https?:|import\([`'"]https?:|from ['"]https?:/, file);
  }
  assert.doesNotMatch(css, /url\(['"]?https?:/);
});

test('tokens of the design are copied as is, fonts are local', () => {
  const root = (s) => Object.fromEntries([.../:root \{([\s\S]*?)\n\}/.exec(s)[1].matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
  const t = root(css);
  assert.deepEqual([t['--bg'], t['--surface'], t['--accent'], t['--dur-page'], t['--touch']], ['#0f1216', '#171b21', '#8ab8ff', '280ms', '44px']);
  for (const m of css.matchAll(/url\('(fonts\/[^']+)'\)/g)) assert.equal(readFileSync(join(PUBLIC, m[1])).subarray(0, 4).toString(), 'wOF2', m[1]);
  assert.match(css, /prefers-reduced-motion: reduce\) \{\s*\*, \*::before, \*::after, dialog::backdrop \{ animation: none !important; transition: none !important/);
});

test('both themes: text contrast is at least 4.5:1 on every surface', () => {
  const vars = (block) => Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})\b/gi)].map((m) => [m[1], m[2]]));
  const dark = vars(/:root \{([\s\S]*?)\n\}/.exec(css)[1]), light = { ...dark, ...vars(/:root\[data-theme='light'\] \{([\s\S]*?)\n\}/.exec(css)[1]) };
  const lum = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  for (const [name, t] of Object.entries({ dark, light })) {
    for (const fg of ['--text', '--text-muted', '--link', '--st-progress', '--st-review', '--st-blocked', '--st-done', '--st-warn'])
      for (const bg of ['--bg', '--surface', '--surface-2']) assert.ok(ratio(t[fg], t[bg]) >= 4.5, `${name}: ${fg} on ${bg} = ${ratio(t[fg], t[bg]).toFixed(2)}`);
    for (const bg of ['--accent', '--st-progress', '--st-review', '--st-blocked', '--st-done', '--st-warn']) assert.ok(ratio(t['--on-accent'], t[bg]) >= 4.5, `${name}: text on ${bg}`);
  }
});
