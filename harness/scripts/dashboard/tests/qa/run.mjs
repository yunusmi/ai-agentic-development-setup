// Live check of every screen in a headless Chromium browser over CDP, without npm dependencies (Node 22+ for WebSocket).
//   node harness/scripts/dashboard/tests/qa/run.mjs --out <dir> [--axe <axe.min.js>] [--browser <path>]
//        [--screens overview,tasks] [--widths 1440,768,390] [--themes dark,light] [--motion]
// It creates the demo project in a temporary folder, takes screenshots and fails on: console errors, failed requests,
// sideways page scroll, small touch targets, text contrast below 4.5:1, a broken Ctrl K and serious axe violations.
// axe-core is not shipped with the harness: pass a downloaded copy.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createDashboard } from '../../server.mjs';
import { SCREENS } from '../../public/lib/router.js';
import { makeDemo } from '../fixtures/demo.mjs';

const { values: opt } = parseArgs({ options: { out: { type: 'string' }, axe: { type: 'string' }, browser: { type: 'string' }, screens: { type: 'string' }, widths: { type: 'string', default: '1440,768,390' }, themes: { type: 'string', default: 'dark,light' }, motion: { type: 'boolean', default: false } } });
if (!opt.out) { console.error('--out <dir> is required'); process.exit(2); }
const out = resolve(opt.out), only = opt.screens?.split(','), axe = opt.axe && readFileSync(opt.axe, 'utf8');
const BROWSERS = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
const binary = opt.browser ?? BROWSERS.find((p) => existsSync(p));
if (!binary) { console.error('No Chromium browser found: pass --browser <path>'); process.exit(2); }

mkdirSync(out, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'dash-qa-')), repo = join(tmp, 'repo'), usageDir = join(tmp, 'usage');
mkdirSync(usageDir);
makeDemo(repo);
const call = (i) => JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { id: `m${i}`, model: i % 2 ? 'opus' : 'sonnet', usage: { input_tokens: 9000, output_tokens: 4000 * i, cache_read_input_tokens: 400000 } } });
writeFileSync(join(usageDir, 's.jsonl'), Array.from({ length: 5 }, (_, i) => call(i)).join('\n'));
const dash = createDashboard({ root: repo, usageDir });
const port = await dash.listen(0), origin = `http://127.0.0.1:${port}`;

const browser = spawn(binary, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${join(tmp, 'profile')}`, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: 'ignore' });
let wsUrl = null;
for (let i = 0; i < 60 && !wsUrl; i++) { await new Promise((r) => setTimeout(r, 200)); try { const [p, path] = readFileSync(join(tmp, 'profile', 'DevToolsActivePort'), 'utf8').split('\n'); wsUrl = `ws://127.0.0.1:${p.trim()}${path.trim()}`; } catch { /* starting */ } }
if (!wsUrl) { console.error('no browser'); browser.kill(); process.exit(1); }
const sock = new WebSocket(wsUrl);
await new Promise((ok) => { sock.onopen = ok; });
let seq = 0; const wait = new Map(), handlers = [];
sock.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) { const w = wait.get(d.id); wait.delete(d.id); if (d.error) w.no(new Error(d.error.message)); else w.ok(d.result); } else for (const h of handlers) h(d); };
const send = (method, params = {}, sessionId) => new Promise((ok, no) => { wait.set(++seq, { ok, no }); sock.send(JSON.stringify({ id: seq, method, params, sessionId })); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const problems = [], notes = new Set();

async function page(width, theme) {
  // Own profile per page: a browser opens at most 6 connections to one host, and every tab holds one for the stream.
  const { browserContextId } = await send('Target.createBrowserContext');
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId: s } = await send('Target.attachToTarget', { targetId, flatten: true });
  const tag = `${width}/${theme}`; let where = 'start';
  handlers.push((d) => {
    if (d.sessionId !== s) return;
    if (d.method === 'Runtime.exceptionThrown') problems.push(`${tag} ${where}: ${d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text}`);
    if (d.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(d.params.type)) problems.push(`${tag} ${where}: console ${d.params.args.map((a) => a.description ?? a.value).join(' ')}`);
    if (d.method === 'Network.responseReceived' && d.params.response.status >= 400) problems.push(`${tag} ${where}: ${d.params.response.status} ${d.params.response.url}`);
    if (d.method === 'Network.loadingFailed' && !d.params.canceled) problems.push(`${tag} ${where}: request failed ${d.params.errorText}`);
    if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') problems.push(`${tag} ${where}: ${d.params.entry.text} ${d.params.entry.url ?? ''}`);
  });
  for (const m of ['Page', 'Runtime', 'Log', 'Network']) await send(`${m}.enable`, {}, s);
  await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 }, s);
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: opt.motion ? 'no-preference' : 'reduce' }] }, s);
  await send('Emulation.setFocusEmulationEnabled', { enabled: true }, s);
  const ev = async (expression) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, s); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result.value; };
  const shot = async (name) => {
    const { cssContentSize: c } = await send('Page.getLayoutMetrics', {}, s);
    const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: Math.min(2600, Math.max(900, c.height)), scale: 1 } }, s);
    writeFileSync(join(out, `${name}-${width}-${theme}.png`), Buffer.from(data, 'base64'));
  };
  // Entrance animations are over (endless ones, like the pulse, do not count).
  const settled = () => ev('Promise.race([Promise.all(document.getAnimations().filter((a) => a.effect.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))), new Promise((r) => setTimeout(r, 4000))]).then(() => true)');
  const accessible = async (name) => {
    if (!axe) return;
    const list = await ev(`(async () => { ${axe}; const r = await axe.run(document, { resultTypes: ['violations'] }); return r.violations.map((v) => [v.impact, v.id, v.nodes.length, v.nodes[0].html.slice(0, 120)]); })()`);
    for (const [impact, id, n, html] of list) { const text = `${tag} ${name}: axe ${impact} ${id} x${n} ${html}`; if (impact === 'serious' || impact === 'critical') problems.push(text); else notes.add(text.replace(tag, '')); }
  };
  await send('Page.navigate', { url: origin }, s);
  if (!only || only.includes('intro')) { await sleep(1200); where = 'intro'; await shot('intro'); }
  // The intro closes 2-4 s after the page starts; a busy machine starts it late.
  await sleep(1500);
  for (let i = 0; i < 40 && (await ev('!document.querySelector("main") || !!document.querySelector(".intro")')); i++) await sleep(200);
  if (await ev('!!document.querySelector(".intro")')) problems.push(`${tag}: intro still open`);
  const audit = `(() => {
    const out = [];
    if (document.documentElement.scrollWidth > innerWidth) { const w = [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1 && !e.closest('.table-wrap,.board-wrap,.graph-wrap,.lanes-wrap,.nav,.tree')).slice(0, 3).map((e) => e.className || e.tagName); out.push('page scrolls sideways: ' + w.join(' | ')); }
    for (const e of document.querySelectorAll('button,a.btn,select,input,nav a')) { const r = e.getBoundingClientRect(); if (r.width && r.height < 43.5 && !e.matches('.key')) out.push('small target ' + r.height + ' ' + (e.className || e.tagName) + ' ' + e.textContent.slice(0, 20)); }
    const lum = (c) => { const v = c.map((x) => { x /= 255; return x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }); return .2126 * v[0] + .7152 * v[1] + .0722 * v[2]; };
    const rgb = (s) => (s.match(/[\\d.]+/g) || []).map(Number);
    const seen = new Set();
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) { const e = walk.currentNode.parentElement; if (!walk.currentNode.data.trim() || !e.offsetParent || e.closest('.sr-only,script,noscript,option')) continue;
      let b = e, bg = null; while (b && !bg) { const c = rgb(getComputedStyle(b).backgroundColor); if (c.length === 3 || c[3] === 1) bg = c; b = b.parentElement; }
      const f = lum(rgb(getComputedStyle(e).color).slice(0, 3)), g = lum((bg || [255, 255, 255]).slice(0, 3)), k = (Math.max(f, g) + .05) / (Math.min(f, g) + .05);
      const key = e.className + getComputedStyle(e).color + bg; if (k < 4.5 && !e.closest('[disabled]') && !seen.has(key)) { seen.add(key); out.push('contrast ' + k.toFixed(2) + ' ' + e.tagName + '.' + e.className + ' ' + walk.currentNode.data.slice(0, 20)); } }
    return out; })()`;
  for (const { name } of SCREENS) {
    if (only && !only.includes(name)) continue;
    where = name;
    await ev(`location.hash = '#/${name}'`); await sleep(name === 'usage' ? 900 : 450); await settled();
    for (const p of await ev(audit)) problems.push(`${tag} ${name}: ${p}`);
    await accessible(name);
    await shot(name);
  }
  if (!only || only.includes('tasks')) { where = 'task card'; await ev("location.hash = '#/tasks/T-019'"); await sleep(400); await settled();
    // On narrow screens the card is a sheet at the bottom edge of the window: it takes the focus and Esc closes it.
    if (width <= 900) {
      const r = await ev('(() => { const d = document.querySelector(".detail"), r = d.getBoundingClientRect(); return { left: r.left, top: r.top, gap: innerHeight - r.bottom, focus: d.contains(document.activeElement) }; })()');
      if (r.left > 1 || r.top < 0 || Math.abs(r.gap) > 1 || !r.focus) problems.push(`${tag} task sheet: ${JSON.stringify(r)}`);
    }
    await accessible('task card'); await shot('task-card');
    if (width <= 900) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'Escape', key: 'Escape', windowsVirtualKeyCode: 27 }, s); await sleep(300);
      if (await ev('!!document.querySelector(".detail.open")')) problems.push(`${tag} Esc does not close the task sheet`);
    }
    const kept = await ev(`(async () => { const { h, patch } = await import('/lib/dom.js'); const box = document.createElement('div'); document.body.append(box); const draw = (keys) => patch(box, keys.map((k) => h('button', { key: k }, k)));
      draw(['a', 'b', 'c']); const c = box.lastChild; c.focus(); draw(['b', 'c']); const removed = document.activeElement === c; draw(['c', 'b']); const moved = document.activeElement === c; box.remove(); return removed && moved; })()`);
    if (!kept) problems.push(`${tag} a redraw takes the focus away`);
    await ev("location.hash = '#/overview'"); await sleep(300);
  }
  if (!only || only.includes('palette')) {
    where = 'palette';
    await send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 2, code: 'KeyK', key: 'л', windowsVirtualKeyCode: 75 }, s); await sleep(500);
    await send('Input.insertText', { text: 'T-02' }, s); await sleep(200);
    if (!(await ev('document.getElementById("palette").open && document.querySelectorAll(".palette-item").length > 3'))) problems.push(`${tag} palette did not open or found nothing`);
    await accessible('palette');
    await shot('palette');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13 }, s); await sleep(400);
    if (!(await ev('location.hash')).startsWith('#/tasks/T-02')) problems.push(`${tag} palette Enter: ${await ev('location.hash')}`);
  }
  await send('Target.closeTarget', { targetId });
}
try {
  const jobs = [];
  for (const w of opt.widths.split(',')) for (const t of opt.themes.split(',')) jobs.push(page(Number(w), t));
  await Promise.all(jobs);
} finally {
  await send('Browser.close').catch(() => {});
  await dash.close();
  await sleep(500);
  try { rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch { /* the profile may still be locked */ }
}
if (notes.size) console.log(`Minor axe notes:\n${[...notes].join('\n')}`);
console.log(problems.length ? [...new Set(problems)].join('\n') : 'No problems');
process.exit(problems.length ? 1 : 0);
