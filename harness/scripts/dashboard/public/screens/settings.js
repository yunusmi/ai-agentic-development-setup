// «Настройки»: models by role, limits, gate checks. Saving needs --allow-writes and the token from the terminal of the owner.
// The server builds the diff; what is not saved yet lives in `draft`, so live updates never touch it.
import { h, patch } from '../lib/dom.js';
import { title } from '../lib/ui.js';

export const MODELS = ['haiku', 'sonnet', 'opus', 'inherit'];
export const LIMITS = [
  { key: 'maxConcurrentAgents', label: 'Агентов параллельно', min: 1, max: 12 },
  { key: 'retryBudget', label: 'Попыток исправления', min: 0, max: 5 },
];
const CHECK_NAME = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$/;
const MAX_CHECKS = 20;
const PREVIEW_DELAY_MS = 250;

/** The model without YAML quotes and a comment; null when the file does not set it. */
export const plainModel = (v) => String(v ?? '').replace(/^("[^"]*"|'[^']*'|.*?)(?:\s+#.*)?$/, '$1').replace(/^(["'])(.*)\1$/, '$2') || null;

/** The first sentence of an agent description. */
export function shortJob(text) {
  const s = String(text ?? '').split(/\.\s/)[0].replace(/\.$/, '');
  return s.length > 120 ? `${s.slice(0, 119)}…` : s;
}

export const parseChecks = (text) => [...new Set(text.split(',').map((x) => x.trim()).filter(Boolean))];

// Without a prototype: role names come from files, and one may be called __proto__.
export const emptyDraft = () => ({ models: Object.create(null), limits: {}, checks: null });

/** What differs from the project now: { changes, errors, count }. Inputs keep raw text, so half-typed values are errors, not zeros. */
export function changesOf(state, draft) {
  const changes = {}, errors = {};
  let count = 0;
  for (const r of state.roles) {
    const v = draft.models[r.name];
    if (v !== undefined && v !== plainModel(r.model)) { (changes.models ??= Object.create(null))[r.name] = v; count++; }
  }
  for (const { key, min, max } of LIMITS) {
    const v = draft.limits[key];
    if (v === undefined || v === String(state.limits[key] ?? '')) continue;
    count++;
    if (!/^\d{1,3}$/.test(v) || Number(v) < min || Number(v) > max) errors[key] = `Целое число от ${min} до ${max}`;
    else if (Number(v) !== state.limits[key]) (changes.limits ??= {})[key] = Number(v);
    else count--;
  }
  if (draft.checks !== null) {
    const list = parseChecks(draft.checks), bad = list.find((x) => !CHECK_NAME.test(x));
    if (JSON.stringify(list) !== JSON.stringify(state.settings.workspaceTasks)) {
      count++;
      if (!list.length) errors.checks = 'Нужна хотя бы одна проверка';
      else if (list.length > MAX_CHECKS) errors.checks = `Не больше ${MAX_CHECKS} проверок`;
      else if (bad !== undefined) errors.checks = `Не похоже на имя скрипта: ${bad}`;
      else changes.gate = { workspaceTasks: list };
    }
  }
  return { changes, errors, count };
}

// Anything that is not a plain word is quoted: a value from a file must not look like another line of the diff.
const shown = (v) => (typeof v === 'string' && /^[\w.:/[\]-]+$/.test(v) ? v : JSON.stringify(v));
/** Text of the diff from the answer of /api/settings/preview. */
export const diffText = (files) => files.map((f) => [f.created ? `${f.path} (новый файл)` : f.path,
  ...f.fields.flatMap((x) => [x.before === null ? null : `- ${x.field}: ${shown(x.before)}`, `+ ${x.field}: ${shown(x.after)}`]),
  f.derived ? '  обновится сам: это таблица из roadmap.json' : null].filter((x) => x !== null).join('\n')).join('\n\n');

const MESSAGES = {
  token: 'Токен не подошёл. Скопируй его из терминала, где запущен сервер: после перезапуска он новый.',
  readonly: 'Сервер запущен только для чтения.',
  conflict: 'Файлы изменились после просмотра, ничего не сохранено. Проверь обновлённый список и сохрани ещё раз.',
  locked: 'Трекер сейчас занят другой командой. Попробуй ещё раз.',
  origin: 'Сервер не узнал эту страницу. Открой дашборд по адресу из терминала.',
  override: 'Сервер запущен с HARNESS_CONFIG, а он подменяет настройки проекта. Запусти сервер без него.',
};
/** A sentence for an error of the server: { code, error }. */
export const explain = (e) => MESSAGES[e.code]
  ?? (e.code === 'rollback' ? `Сохранить не получилось, и часть файлов не вернулась обратно. Проверь их через git diff: ${e.error}`
    : e.code === 'invalid' || e.code === 'broken' ? `Так сохранить нельзя: ${e.error}`
      : e.code === 'failed' ? `Ничего не сохранено: ${e.error}` : `Сервер не ответил: ${e.error}`);

// ---------- live part ----------
let draft = emptyDraft();
let preview = null; // { key, files, revision } or { key, failure }
let asked = null; // what the running or finished preview was asked for: { key, state }
let timer = null, turn = 0, saving = false, note = null;

export function leave() {
  // The edits stay for the next visit, everything about a finished or running save does not.
  clearTimeout(timer); turn++;
  preview = null; asked = null; note = null;
}

async function post(path, body, headers = {}) {
  let r;
  // The default mode matters: with "Referrer-Policy: no-referrer" a same-origin mode would send "Origin: null".
  try { r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }); } catch (e) { return { failure: { code: 'network', error: e.message } }; }
  const data = await r.json().catch(() => null);
  return r.ok && data ? { data } : { failure: { code: data?.code, error: data?.error ?? `ответ ${r.status}` } };
}

/** Asks for the diff when the edits or the files of the project changed. The old diff stays until the new one arrives. */
function askPreview(state, changes, token, ctx) {
  const key = JSON.stringify(changes);
  if (asked && asked.key === key && asked.state === state) return;
  asked = { key, state };
  clearTimeout(timer);
  const mine = ++turn;
  timer = setTimeout(async () => {
    const { data, failure } = await post('/api/settings/preview', { changes }, { 'X-Harness-Token': token });
    if (mine !== turn) return;
    preview = failure ? { key, failure } : { key, ...data };
    ctx.update();
  }, preview?.key === key ? 0 : PREVIEW_DELAY_MS);
}

// The token lives only in the field of the page and is read from there when a request needs it.
const typedToken = () => document.getElementById('settings-token')?.value.trim() ?? '';
// Header values are limited to such characters, and the token has no others.
const looksLikeToken = (token) => /^[0-9a-f]{64}$/.test(token);

async function save(ctx, changes) {
  const input = document.getElementById('settings-token'), token = typedToken();
  if (!looksLikeToken(token)) {
    note = { tone: 'blocked', text: token ? 'Это не похоже на токен: в нём 64 символа, цифры и буквы a–f.' : 'Вставь токен из терминала, где запущен сервер.' };
    ctx.update(); input.focus();
    return;
  }
  const sent = JSON.stringify(draft);
  saving = true; note = null;
  ctx.update();
  const { data, failure } = await post('/api/settings/apply', { changes, revision: preview.revision }, { 'X-Harness-Token': token });
  saving = false; asked = null;
  if (data) {
    input.value = '';
    if (JSON.stringify(draft) === sent) draft = emptyDraft();
    preview = null;
    note = { tone: 'done', text: 'Сохранено. Применится с новой сессии Claude Code.' };
  } else note = { tone: 'blocked', text: explain(failure) };
  ctx.update();
}

export function render(state, root, ctx) {
  const writable = state.writable === true;
  const edits = writable ? draft : emptyDraft();
  const { changes, errors, count } = changesOf(state, edits);
  const any = Object.keys(changes).length > 0, bad = Object.keys(errors).length > 0;
  const token = writable ? typedToken() : '', tokenOk = looksLikeToken(token);
  if (writable && any && !bad && !saving && tokenOk) askPreview(state, changes, token, ctx);
  else if (!saving && (!any || bad || !tokenOk)) { clearTimeout(timer); turn++; preview = null; asked = null; }
  const fresh = any && !bad && preview?.key === JSON.stringify(changes) && !preview.failure;
  const ready = fresh && preview.files.length > 0 && !saving;

  const edit = (fn) => { fn(); note = null; ctx.update(); };
  const changed = (on) => `field${on ? ' changed' : ''}`;
  const error = (id) => (errors[id] ? h('p', { class: 'small tone-blocked', id: `settings-${id}-error`, role: 'alert', key: `${id}-error` }, errors[id]) : null);
  const described = (id) => ({ 'aria-invalid': errors[id] ? 'true' : null, 'aria-describedby': errors[id] ? `settings-${id}-error` : null });

  const role = (r) => {
    const now = plainModel(r.model), value = edits.models[r.name] ?? now ?? '';
    const known = MODELS.includes(value);
    return h('label', { class: 'setting', key: `role-${r.file}` },
      h('span', null, h('span', { class: 'strong' }, r.name), ' ', h('span', { class: 'muted small' }, shortJob(r.description))),
      h('select', { class: changed(changes.models?.[r.name]), value, disabled: !writable || saving, onChange: (e) => { const v = e.target.value; edit(() => { draft.models[r.name] = v; }); } },
        known ? null : h('option', { value, key: 'other' }, value || 'не задана'), MODELS.map((m) => h('option', { value: m, key: m }, m))));
  };
  const limit = ({ key, label, min, max }) => [h('label', { class: 'setting', key }, label,
    h('input', { type: 'number', class: changed(errors[key] || changes.limits?.[key] !== undefined), min, max, step: 1, value: edits.limits[key] ?? String(state.limits[key] ?? ''), disabled: !writable || saving || Boolean(state.roadmapError), ...described(key),
      onInput: (e) => { const v = e.target.validity.badInput ? '?' : e.target.value; edit(() => { draft.limits[key] = v; }); } })), error(key)];

  const verdict = !writable ? null
    : bad ? 'Сначала исправь отмеченные поля'
      : !any ? 'Изменений пока нет'
        : !tokenOk && !saving ? (token ? 'Это не похоже на токен: в нём 64 символа, цифры и буквы a–f.' : 'Вставь токен из терминала, и здесь появятся изменения.')
        : preview?.failure ? explain(preview.failure)
          : preview?.files ? diffText(preview.files) : 'Собираю изменения…';

  patch(root, [title('Настройки'),
    writable ? null : h('section', { class: 'panel', key: 'readonly' }, h('h2', null, 'Сейчас только просмотр'),
      h('p', null, 'Чтобы менять настройки, останови сервер и запусти его сам, в своём терминале: ', h('code', null, 'node scripts/harness/dashboard/server.mjs --allow-writes'), '. Он напечатает токен для сохранения.')),
    h('div', { class: 'cols', key: 'cols' },
      h('section', { class: 'col-main panel', key: 'roles' }, h('h2', null, 'Модели по ролям'),
        h('p', { class: 'muted small' }, 'Пишется в ', h('code', null, '.claude/agents/*.md'), '. Действует с новой сессии.'),
        state.roles.length ? h('div', null, state.roles.map(role)) : h('p', { class: 'muted' }, 'В .claude/agents пока нет ролей.')),
      h('div', { class: 'col-side', key: 'side' },
        h('section', { class: 'panel', key: 'limits' }, h('h2', null, 'Лимиты и проверки'),
          LIMITS.map(limit),
          h('label', { class: 'section', key: 'checks' }, 'Проверки quality gate, через запятую',
            h('input', { type: 'text', class: changed(errors.checks || changes.gate), value: edits.checks ?? state.settings.workspaceTasks.join(', '), disabled: !writable || saving || Boolean(state.configError), autocomplete: 'off', spellcheck: 'false', ...described('checks'), onInput: (e) => { const v = e.target.value; edit(() => { draft.checks = v; }); } })),
          error('checks'),
          h('p', { class: 'muted small', key: 'hint' }, 'После смены проверок gate нужно запустить заново: старый результат не засчитается.')),
        h('section', { class: 'panel panel-danger', key: 'security' }, h('h2', null, 'Безопасность · только чтение'),
          h('p', null, 'Защищённые ветки: ', state.settings.protectedBranches.length ? h('code', null, state.settings.protectedBranches.join(', ')) : 'не заданы'),
          h('p', null, 'Прод-хосты: ', state.settings.productionHosts.length ? h('code', null, state.settings.productionHosts.join(', ')) : 'не заданы'),
          h('p', { class: 'muted small' }, 'Меняется только в редакторе, руками владельца.')),
        writable ? h('section', { class: 'panel', key: 'save', 'aria-label': 'Что изменится' }, h('h2', null, 'Что изменится'),
          h('pre', { class: `diff${preview?.failure && any && !bad ? ' tone-blocked' : ''}`, key: 'diff' }, verdict),
          h('label', { class: 'section', key: 'token' }, 'Токен из терминала',
            // Read from the field when a request needs it and never kept anywhere else.
            h('input', { type: 'password', id: 'settings-token', class: 'field', autocomplete: 'off', spellcheck: 'false', onInput: () => { asked = null; note = null; ctx.update(); }, onKeydown: (e) => { if (e.key === 'Enter' && ready) save(ctx, changes); } })),
          h('button', { type: 'button', class: 'btn btn-primary', key: 'apply', disabled: !ready, onClick: () => save(ctx, changes) }, saving ? 'Сохраняю…' : 'Подтвердить и сохранить'),
          count ? h('button', { type: 'button', class: 'btn', key: 'reset', disabled: saving, onClick: () => edit(() => { draft = emptyDraft(); }) }, 'Отменить изменения') : null,
          h('p', { class: `small ${note ? `tone-${note.tone}` : 'muted'}`, role: 'status', key: 'note' }, note?.text ?? 'Применится с новой сессии Claude Code.')) : null))]);
}
