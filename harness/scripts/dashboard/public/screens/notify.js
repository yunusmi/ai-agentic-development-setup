// «Уведомления»: rules, quiet hours, permission of the browser and a live example.
import { h, patch } from '../lib/dom.js';
import { logo, title } from '../lib/ui.js';
import { RULES } from '../notify/rules.js';
import { enable, getSettings, permission, saveSettings } from '../notify/index.js';

/** Examples use the first real task, so that they look like the notifications of this project. */
export function samples(state) {
  const t = state.tasks[0] ?? { id: 'T-1', title: 'Название задачи' }, href = state.tasks[0] ? `#/tasks/${encodeURIComponent(t.id)}` : '#/tasks';
  return [
    { id: 'blocker', label: 'блокер', title: `Блокер: ${t.id} ${t.title}`, body: 'Попытки исправления израсходованы. Нужно твоё решение.', tab: '(1) Блокер', count: 1, href },
    { id: 'silent', label: 'агент молчит', title: 'Агент молчит 12 мин', body: `${t.id} ${t.title}. Проверь сессию.`, tab: '(2) Агент молчит', count: 2, href },
    { id: 'wave', label: 'волна завершена', title: 'Волна 1 завершена', body: 'Все задачи готовы.', tab: '(1) Волна готова', count: 1, href: '#/graph' },
  ];
}

let sample = 0, shown = true, run = 0;
export const leave = () => { sample = 0; shown = true; };

const PERMISSION = {
  granted: (on) => (on ? 'Уведомления включены.' : 'Браузер разрешает уведомления, но здесь они выключены.'),
  denied: () => 'Браузер запретил уведомления. Разреши их в настройках сайта: значок слева от адреса.',
  default: () => 'Браузер спросит разрешение. Цифра на вкладке работает и без него.',
  unsupported: () => 'Этот браузер не умеет показывать уведомления. Цифра на вкладке работает.',
};

export function render(state, root, ctx) {
  const s = getSettings(), p = permission(), on = s.enabled && p === 'granted', list = samples(state), ex = list[sample], name = state.project.name;
  const save = (next) => { saveSettings({ ...s, ...next }); ctx.update(); };
  const toggle = (label, value, change) => h('button', { type: 'button', role: 'switch', class: 'switch', 'aria-checked': String(value), 'aria-label': label, onClick: change }, h('span'));
  const time = (label, key) => h('label', null, `${label} `, h('input', { type: 'time', class: 'field', value: s.quiet[key], disabled: !s.quiet.on, onChange: (e) => save({ quiet: { ...s.quiet, [key]: e.target.value } }) }));
  patch(root, [title('Уведомления'), h('div', { class: 'cols' },
    h('section', { class: 'col-main section' },
      h('h2', null, 'Так это выглядит, когда дашборд свёрнут'),
      h('div', { class: 'stage' },
        h('div', { class: 'tabs', 'aria-hidden': 'true' },
          h('div', { class: 'tab active' }, h('span', { class: 'tab-icon' }, logo(18), shown ? h('span', { class: 'tab-badge', key: `b${run}` }, String(ex.count)) : null), h('span', { class: 'title' }, shown ? `${ex.tab} · ${name}` : name)),
          h('div', { class: 'tab' }, h('span', { class: 'title' }, 'Другая вкладка'))),
        h('div', { class: 'desk' }, h('p', null, 'Ты в другом окне. На вкладке выросла цифра, в углу экрана всплыло уведомление.'),
          shown ? h('div', { class: 'note', key: `n${run}` }, h('div', { class: 'note-from' }, logo(14), `Дашборд · ${name} · сейчас`), h('div', { class: 'strong' }, ex.title), h('div', { class: 'small' }, ex.body),
            h('div', { class: 'btn-row' }, h('a', { class: 'btn btn-primary', href: ex.href }, 'Открыть'), h('button', { type: 'button', class: 'btn', onClick: () => { shown = false; ctx.update(); } }, 'Позже'))) : null)),
      h('div', { class: 'btn-row' }, list.map((x, i) => h('button', { type: 'button', class: 'btn', onClick: () => { sample = i; shown = true; run++; ctx.update(); } }, `Пример: ${x.label}`)))),
    h('section', { class: 'col-side panel' },
      h('h2', null, 'Когда уведомлять'),
      RULES.map((r) => h('div', { class: 'setting', key: r.id }, h('span', null, h('div', { class: 'strong' }, r.label), h('div', { class: 'muted caption' }, r.sub)), toggle(r.label, s.rules[r.id], () => save({ rules: { ...s.rules, [r.id]: !s.rules[r.id] } })))),
      h('div', { class: 'setting', key: 'quiet' }, h('span', null, h('div', { class: 'strong' }, 'Тихие часы'), h('div', { class: 'btn-row small' }, time('с', 'from'), time('до', 'to'))), toggle('Тихие часы', s.quiet.on, () => save({ quiet: { ...s.quiet, on: !s.quiet.on } }))),
      h('p', { class: 'muted small' }, 'Без звука. Приходят, только когда вкладка в фоне. Одинаковые события за минуту склеиваются в одно. Настройки хранятся в этом браузере.'),
      h('button', { type: 'button', class: `btn${on ? '' : ' btn-primary'}`, disabled: p === 'denied' || p === 'unsupported', onClick: async () => { if (on) saveSettings({ ...s, enabled: false }); else await enable(); ctx.update(); } }, on ? 'Выключить уведомления' : 'Разрешить уведомления в браузере'),
      h('p', { class: 'muted small', role: 'status' }, PERMISSION[p](s.enabled))))]);
}
