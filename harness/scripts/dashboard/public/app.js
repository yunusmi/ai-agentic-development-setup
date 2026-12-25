// Shell of the dashboard: header, routes, intro, live data, keyboard. A screen is a module screens/<name>.js:
//   render(state, root, ctx)          draws into root; called again on every change, must use patch()
//   onEvent(event, state, ctx)        optional: a new journal event while the screen is open
//   leave()                           optional: stop timers when the user goes to another screen
import { h, patch, svg } from './lib/dom.js';
import { connect, fetchState, usageCache } from './lib/live.js';
import { SCREENS, introDelay, parseRoute, shortcuts } from './lib/router.js';
import { clock, plural } from './lib/format.js';
import { copy, empty, logo, themeIcon, toast } from './lib/ui.js';

const app = document.getElementById('app');
const palette = document.getElementById('palette');
const help = document.getElementById('help');
let state = null, live = false, failed = null;
let route = parseRoute(location.hash);
let screen = null; // the loaded module of the current route
let main = h('main', { class: 'main', tabindex: -1 });
let paletteModule = null, notifyModule = null;

const ctx = {
  get params() { return route.params; },
  get state() { return state; },
  navigate: (hash) => { location.hash = hash; },
  update: () => draw(),
  toast, copy,
  usage: usageCache(() => draw()),
};

const load = (path) => import(path).catch((e) => { console.error(e); return null; });

// ---------- header ----------
function header() {
  const name = state?.project.name ?? 'Дашборд';
  const light = document.documentElement.dataset.theme === 'light';
  return h('header', { class: 'head', key: 'head' },
    h('h1', { title: name }, name),
    h('nav', { class: 'nav', 'aria-label': 'Экраны' }, SCREENS.map((s) => h('a', { href: `#/${s.name}`, 'aria-current': s.name === route.name ? 'page' : null }, s.label))),
    h('div', { class: 'head-side' },
      h('span', { class: `head-live ${live ? 'tone-done' : 'tone-warn'}`, title: live ? 'Данные обновляются сами' : 'Нет связи с сервером, переподключаюсь' }, h('span', { class: `dot${live ? '' : ' still'}`, 'aria-hidden': 'true' }), live ? 'живые данные' : 'нет связи'),
      h('span', { class: 'head-where' }, `localhost · ${state?.project.branch ?? '—'}`),
      h('button', { type: 'button', class: 'btn btn-icon', onClick: () => window.toggleTheme(), 'aria-label': light ? 'Включить тёмную тему' : 'Включить светлую тему', title: light ? 'Тёмная тема' : 'Светлая тема' }, themeIcon(light)),
      h('button', { type: 'button', class: 'btn', onClick: openPalette, 'aria-keyshortcuts': 'Control+K' }, 'Поиск', h('kbd', { 'aria-hidden': 'true' }, 'Ctrl K'))));
}

function banner() {
  const text = failed && !state ? `Не получилось загрузить состояние: ${failed}. Проверь, что сервер запущен.`
    : state?.roadmapError === 'missing' ? 'Нет .claude/tasks/roadmap.json: задач пока не видно.'
      : state?.roadmapError ? `roadmap.json не читается: ${state.roadmapError}`
        : state?.cycle ? `В зависимостях задач цикл: ${state.cycle.join(' → ')}`
          : state?.configError ? `Ошибка в harness.config.json: ${state.configError}` : null;
  return text && h('div', { class: 'banner', role: 'alert', key: 'banner' }, text);
}

const skeleton = () => [h('div', { class: 'stats', 'aria-hidden': 'true' }, [1, 2, 3, 4, 5].map(() => h('div', { class: 'stat skeleton' }))), h('div', { class: 'skeleton tall', 'aria-hidden': 'true' }), h('p', { class: 'sr-only', role: 'status' }, 'Загружаю данные')];

function draw() {
  patch(app, [header(), banner(), main]);
  if (!state) { patch(main, skeleton()); return; }
  if (!screen) return;
  if (screen.missing) { patch(main, [empty('Этот экран ещё не готов.')]); return; }
  try { screen.render(state, main, ctx); } catch (e) { console.error(e); patch(main, [empty(`Экран не отрисовался: ${e.message}`)]); }
}

// ---------- routes ----------
async function go(focus) {
  const next = parseRoute(location.hash);
  const same = screen && next.name === route.name;
  route = next;
  if (same) { draw(); return; }
  screen?.leave?.();
  screen = null;
  // A new node: the page animation plays once, the header stays where it is.
  main = h('main', { class: 'main', tabindex: -1, key: `page-${route.name}-${Date.now()}` });
  draw();
  const { name, label } = SCREENS.find((s) => s.name === route.name);
  const mod = await load(`./screens/${name}.js`);
  if (route.name !== name) return;
  screen = mod ?? { missing: true };
  main.setAttribute('aria-label', label);
  draw();
  const nav = app.querySelector('.nav'), cur = nav.querySelector('[aria-current]');
  nav.scrollTo({ left: cur.offsetLeft - (nav.clientWidth - cur.offsetWidth) / 2 });
  if (focus) { scrollTo(0, 0); main.focus({ preventScroll: true }); }
}

// ---------- dialogs and keys ----------
async function openPalette() {
  if (palette.open) { palette.close(); return; }
  if (help.open) help.close();
  palette.showModal();
  paletteModule ??= await load('./palette/index.js');
  if (!palette.open) return;
  if (paletteModule) paletteModule.open(palette, ctx);
  else patch(palette, [h('p', { class: 'empty' }, 'Поиск ещё не готов.')]);
}
function openHelp() {
  if (help.open || palette.open) return;
  const row = (keys, text) => [h('dt', null, keys.map((k) => [h('kbd', { class: 'key' }, k), ' '])), h('dd', null, text)];
  patch(help, [h('h2', { id: 'help-title' }, 'Клавиши'),
    h('dl', null, row(['Ctrl', 'K'], 'поиск'), SCREENS.filter((s) => s.key).map((s) => row(['G', s.key.toUpperCase()], s.label)), row(['?'], 'эта подсказка'), row(['Esc'], 'закрыть')),
    h('button', { type: 'button', class: 'btn', onClick: () => help.close() }, 'Закрыть')]);
  help.showModal();
}
// A click on the backdrop closes a dialog.
for (const d of [palette, help]) d.addEventListener('click', (e) => {
  const r = d.getBoundingClientRect();
  if (e.target === d && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) d.close();
});
const hotkey = shortcuts();
addEventListener('keydown', (e) => {
  const inField = e.target instanceof Element && (e.target.closest('input, textarea, select, [contenteditable]') !== null);
  const action = hotkey({ ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, shiftKey: e.shiftKey, code: e.code, key: e.key, inField: inField || palette.open || help.open });
  if (!action) return;
  e.preventDefault();
  if (e.repeat || app.inert) return; // a held key, or the loading screen is on top
  if (action === 'palette') openPalette();
  else if (action === 'help') openHelp();
  else ctx.navigate(`#/${action}`);
});

// ---------- intro ----------
function intro() {
  const line = (cls, d) => svg('path', { class: `path-line ${cls}`, pathLength: 100, d });
  const item = (cls, name, value) => h('li', { class: `rise ${cls}` }, h('span', null, h('span', { class: value === null ? 'muted' : 'tone-done', 'aria-hidden': 'true' }, value === null ? '· ' : '✓ '), name), h('span', { class: 'muted' }, value ?? '…'));
  const el = h('div', { class: 'intro', role: 'status', 'aria-label': 'Собираю состояние харнесса' });
  const render = () => patch(el, [h('div', { class: 'intro-box' },
    svg('svg', { role: 'img', 'aria-label': 'Четыре агента сходятся в одну ветку', viewBox: '0 0 500 200' },
      [40, 80, 120, 160].map((y, i) => line(`l${i + 1}`, `M 10 ${y} L 230 ${y} C 320 ${y} 320 100 400 100`)), line('l5', 'M 400 100 L 476 100'),
      svg('circle', { class: 'ring', cx: 484, cy: 100, r: 7 }), svg('circle', { class: 'core', cx: 484, cy: 100, r: 7 })),
    h('div', { class: 'rise i4' }, h('div', { class: 'intro-title' }, state?.project.name ?? 'Дашборд'), h('p', { class: 'muted' }, 'Собираю состояние харнесса')),
    h('ul', { class: 'intro-list' },
      item('i1', 'roadmap.json', state ? `${state.tasks.length} ${plural(state.tasks.length, 'задача', 'задачи', 'задач')}` : null),
      item('i2', 'события агентов', state ? (state.eventsMissing ? 'журнала нет' : String(state.events.length)) : null),
      item('i3', 'последний gate', state ? (state.gate ? clock(state.gate.at) : 'не запускался') : null)),
    h('div', { class: 'intro-track' }, h('div')))]);
  render();
  document.body.append(el);
  app.inert = true;
  const t0 = performance.now();
  let timer = null;
  const close = () => { el.remove(); app.inert = false; };
  const arm = (ready) => { clearTimeout(timer); timer = setTimeout(close, introDelay(performance.now() - t0, ready)); };
  arm(false);
  return { ready: () => { if (el.isConnected) { render(); arm(true); } } };
}

// ---------- start ----------
function onState(next) {
  const prev = state;
  state = next; failed = null;
  if (!prev) loading.ready();
  if (!notifyModule || !notifyModule.isActive()) document.title = `${state.project.name} · дашборд`;
  notifyModule?.onState?.(state, prev, ctx);
  draw();
}
const loading = intro();
document.getElementById('favicon').href = `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(logo(32)))}`;
addEventListener('themechange', () => draw());
addEventListener('hashchange', () => go(true));
go(false);
load('./notify/index.js').then((m) => { notifyModule = m; m?.init?.(ctx); if (state) m?.onState?.(state, null, ctx); });
fetchState().then((s) => { if (!state) onState(s); }).catch((e) => { failed = e.message; draw(); });
connect({
  onState,
  onStatus: (ok) => { if (ok !== live) { live = ok; draw(); } },
  onEvent: (e) => { if (!state) return; notifyModule?.onEvent?.(e, state, ctx); screen?.onEvent?.(e, state, ctx); },
});
// "20 с назад" gets older by itself.
setInterval(() => { if (state && !document.hidden) draw(); }, 10000);
