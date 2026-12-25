// Notifications of the browser and the counter on the tab. Only while the tab is in the background.
import { logo } from '../lib/ui.js';
import { changes, guardNote, isQuiet, merger, normalize } from './rules.js';

const KEY = 'harness-dashboard-notify';
const read = () => { try { return normalize(JSON.parse(localStorage.getItem(KEY))); } catch { return normalize(null); } };

let settings = read();
let ctx = null, base = null; // base: the usual title while the counter is shown
let waiting = [];
const fresh = merger();

export const getSettings = () => settings;
export function saveSettings(next) {
  settings = normalize(next);
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* kept until the page is closed */ }
}
export const permission = () => (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);
/** Called only from the button of the settings screen. */
export async function enable() {
  if (permission() === 'default') await Notification.requestPermission();
  saveSettings({ ...settings, enabled: permission() === 'granted' });
  return settings.enabled;
}

const icon = document.getElementById('favicon');
let image = null;
function paint(count) {
  const plain = `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(logo(32)))}`;
  if (!count) { icon.href = plain; return; }
  const draw = () => {
    const c = document.createElement('canvas');
    c.width = c.height = 32;
    const g = c.getContext('2d');
    if (!g) return;
    g.drawImage(image, 0, 0, 32, 32);
    g.fillStyle = '#c5281c';
    g.beginPath(); g.arc(21, 11, 11, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#fff'; g.font = 'bold 16px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(count > 9 ? '9+' : String(count), 21, 12);
    icon.href = c.toDataURL('image/png');
  };
  if (image?.complete) { draw(); return; }
  image = new Image();
  image.onload = () => { if (waiting.length) draw(); };
  image.src = plain;
}

function show() {
  if (!waiting.length) { if (base !== null) document.title = base; base = null; paint(0); return; }
  base ??= document.title;
  document.title = `(${waiting.length}) ${waiting.at(-1).short} · ${ctx.state?.project.name ?? 'Дашборд'}`;
  paint(waiting.length);
}

function push(notes) {
  const wanted = notes.filter((n) => n && settings.rules[n.rule]);
  if (!wanted.length || !document.hidden) return;
  for (const n of wanted) {
    if (!fresh(n.key)) continue;
    waiting.push(n);
    if (!settings.enabled || permission() !== 'granted' || isQuiet(settings.quiet)) continue;
    try {
      const note = new Notification(n.title, { body: n.body, tag: n.key, silent: true, icon: 'data:image/svg+xml,' + encodeURIComponent(new XMLSerializer().serializeToString(logo(64))) });
      note.onclick = () => { window.focus(); ctx.navigate(n.href); note.close(); };
    } catch { /* some browsers allow notifications only from a service worker */ }
  }
  show();
}

export function init(context) {
  ctx = context;
  document.addEventListener('visibilitychange', () => { if (!document.hidden && waiting.length) { waiting = []; show(); } });
}
/** True while the tab title belongs to the counter. */
export const isActive = () => waiting.length > 0;
export const onState = (next, prev) => push(changes(prev, next));
export const onEvent = (e) => push([guardNote(e)]);
