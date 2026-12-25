// The demo project of the design mock-up ("Moment Notes") as a real git repository with a roadmap, a journal and worktrees.
// The mock-up shows the day at 17:52; every time below is written as on the screens and shifted so that 17:52 = now.
//   node harness/scripts/dashboard/tests/fixtures/demo.mjs <empty dir>   creates it for a manual look at the screens
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const STATUSES = ['TODO', 'IN_PROGRESS', 'IN_REVIEW', 'CHANGES_REQUESTED', 'VERIFIED', 'CONFIGURED', 'BLOCKED', 'FAILED', 'NOT_APPLICABLE'];

export function makeDemo(dir, { now = Date.now(), journal = true } = {}) {
  const at = (hhmm, s = 0) => { const [h, m] = hhmm.split(':').map(Number); return new Date(now - (17 * 60 + 52 - h * 60 - m) * 60000 + s * 1000).toISOString(); };
  const write = (p, text) => { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), text); };
  const old = new Date(now - 6 * 3600 * 1000).toISOString();
  const git = (...a) => {
    const r = spawnSync('git', ['-c', 'user.name=demo', '-c', 'user.email=demo@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: old, GIT_COMMITTER_DATE: old } });
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  };

  const task = (id, phase, title, agent, status, deps, owns, acceptance, extra = {}) => ({
    id, phase, priority: 'P1', title, agent, model: 'sonnet', deps, owns: [owns], status, acceptance: [acceptance], evidence: [], review: null, blockers: [], retries: 0, claimedBy: null, claimedAt: null, ...extra,
  });
  const done = (time, waived = null) => ({
    evidence: [waived ? 'Макеты согласованы' : 'gate green'], review: 'Ревью пройдено',
    verification: { gate: waived ? null : { fingerprint: 'f'.repeat(64), head: null, at: at(time) }, waived, review: 'Ревью пройдено', skipped: [], at: at(time) },
  });
  const roadmap = {
    version: 1, name: 'Moment Notes', branch: 'development', limits: { maxConcurrentAgents: 4, retryBudget: 2 }, statuses: STATUSES,
    markdown: { path: 'TASKS.md', scope: 'open', phases: { 1: 'Основа', 2: 'Заказы' } },
    questions: [{ id: 'Q-1', text: 'Нужна ли доставка за пределы страны?', status: 'open' }],
    tasks: [
      ...['Каркас API', 'Каркас веба', 'Вход по почте', 'Загрузка фото', 'Профиль'].map((t, i) => task(`T-00${i + 1}`, 1, t, i % 2 ? 'frontend' : 'backend', 'VERIFIED', [], `apps/core/${i + 1}/**`, 'Тесты зелёные', done('11:00'))),
      task('T-012', 1, 'Модель товара', 'backend', 'VERIFIED', [], 'apps/api/src/products/**', 'CRUD и тесты', done('13:20')),
      task('T-011', 2, 'Дизайн витрины', 'implementer', 'VERIFIED', [], 'design/shop/**', 'Макеты согласованы', done('13:50', 'только макеты')),
      task('T-018', 2, 'Схема заказов', 'backend', 'VERIFIED', ['T-012'], 'apps/api/prisma/**', 'Миграция применяется на пустой базе', done('15:25')),
      task('T-017', 2, 'Оплата печати', 'implementer', 'BLOCKED', ['T-012'], 'apps/api/src/payments/**', 'Тестовый платёж проходит', { retries: 2, blockers: ['Нет доступа к тестовому кабинету провайдера'], claimedBy: 'implementer', claimedAt: at('14:10') }),
      task('T-019', 2, 'Каталог рамок', 'backend', 'IN_REVIEW', ['T-018'], 'apps/api/src/catalog/**', 'Список рамок с ценами', { retries: 1, evidence: ['typecheck и тесты прошли'], claimedBy: 'backend', claimedAt: at('15:15') }),
      task('T-021', 2, 'API корзины', 'backend', 'IN_PROGRESS', ['T-018'], 'apps/api/src/cart/**', 'Добавление, удаление, пересчёт суммы; тесты зелёные', { claimedBy: 'backend', claimedAt: at('17:34') }),
      task('T-022', 2, 'Экран выбора рамки', 'frontend', 'IN_PROGRESS', ['T-018'], 'apps/web/src/frames/**', 'Три рамки, превью фото, адаптив', { claimedBy: 'frontend', claimedAt: at('17:11') }),
      task('T-024', 2, 'Письмо о заказе', 'backend', 'TODO', ['T-021'], 'apps/api/src/mail/**', 'Письмо уходит после оплаты'),
      task('T-025', 2, 'Админка заказов', 'frontend', 'TODO', ['T-021', 'T-022'], 'apps/web/src/**', 'Видны статус и состав заказа'),
    ],
  };
  write('.claude/tasks/roadmap.json', JSON.stringify(roadmap, null, 2) + '\n');
  write('.claude/harness.config.json', JSON.stringify({ project: { name: 'Moment Notes' }, git: { integrationBranch: 'development' } }, null, 2) + '\n');
  for (const [name, job, model] of [['Explore', 'поиск по коду', 'haiku'], ['implementer', 'общий исполнитель', 'sonnet'], ['backend', 'сервер', 'sonnet'], ['frontend', 'веб', 'sonnet'], ['mobile', 'iOS и Android', 'sonnet'], ['qa', 'живая проверка', 'sonnet'], ['reviewer', 'независимое ревью', 'opus']])
    write(`.claude/agents/${name}.md`, `---\nname: ${name}\ndescription: ${job}\ntools: Read\nmodel: ${model}\n---\n\nmodel: not a field\n`);
  write('.gitignore', '.claude/state/\n');
  for (const f of ['apps/core/1/a.ts', 'apps/core/2/a.ts', 'apps/core/3/a.ts', 'apps/core/4/a.ts', 'apps/core/5/a.ts', 'apps/api/prisma/schema.prisma', 'apps/api/src/cart/cart.ts', 'apps/api/src/catalog/list.ts', 'apps/api/src/payments/pay.ts',
    'apps/api/src/products/product.ts', 'apps/web/src/frames/Frames.tsx', 'apps/web/src/shared/Button.tsx', 'packages/ui/index.ts', 'design/shop/shop.fig']) write(f, '//\n');
  git('init', '-q', '-b', 'development');
  git('add', '-A');
  git('commit', '-qm', 'demo');
  git('worktree', 'add', '-q', '-b', 'feat/T-021-cart', join(dir, '..', 'wt-T-021'));
  git('worktree', 'add', '-q', '-b', 'feat/T-022-frames', join(dir, '..', 'wt-T-022'));

  const checks = (s) => s.split(' ').map((p) => { const [name, k] = p.split(':'); return { name, ok: k !== 'x', ...(k === 's' ? { skipped: true } : {}) }; });
  const run = (time, taskId, ok, list, durationMs, fingerprint) => ({ ts: at(time), type: 'gate.run', ok, checks: checks(list), durationMs, fingerprint, files: 3, task: taskId });
  const claim = (time, taskId, agent) => ({ ts: at(time), type: 'task.claim', task: taskId, agent });
  const status = (time, taskId, from, to, agent, retries = 0) => ({ ts: at(time), type: 'task.status', task: taskId, from, to, agent, retries });
  const agent = (time, type, agentType, taskId, n) => ({ ts: at(time), type: `agent.${type}`, agentType, agentId: `${agentType}-${n}`, task: taskId, runner: 'claude' });
  const guard = (time, agentType, taskId, decision, rule, summary) => ({ ts: at(time), type: 'guard.decision', decision, rule, tool: 'Bash', summary, agentType, ...(taskId ? { task: taskId } : {}), runner: 'claude' });
  const events = [
    claim('14:05', 'T-018', 'backend'), claim('14:10', 'T-017', 'implementer'),
    guard('14:44', 'main', null, 'ask', 'G-HARNESS', 'правка .claude/settings.json'),
    claim('15:00', 'T-020', 'frontend'),
    run('15:08', 'T-018', false, 'lint typecheck:x test', 45000, 'a91f03aa812c'), { ts: at('15:08', 20), type: 'gate.block', agentType: 'backend', agentId: 'backend-1', task: 'T-018' },
    run('15:10', 'T-018', true, 'lint typecheck test', 47000, 'b5c3aa1078d1'), status('15:10', 'T-018', 'IN_PROGRESS', 'IN_REVIEW', 'backend'),
    agent('15:10', 'start', 'reviewer', 'T-018', 1), claim('15:15', 'T-019', 'backend'), agent('15:25', 'stop', 'reviewer', 'T-018', 1), status('15:25', 'T-018', 'IN_REVIEW', 'VERIFIED', 'backend'),
    guard('15:36', 'implementer', 'T-017', 'deny', 'G-PROD', 'docker compose -f docker-compose.production.yml up'),
    run('15:40', 'T-017', true, 'lint typecheck test e2e-payments:s', 40000, '0d2c77b10f4e'), status('15:40', 'T-017', 'IN_PROGRESS', 'BLOCKED', 'implementer', 2),
    status('16:20', 'T-019', 'IN_PROGRESS', 'IN_REVIEW', 'backend'), agent('16:20', 'start', 'reviewer', 'T-019', 2),
    run('16:30', 'T-020', true, 'lint typecheck test', 52000, 'e31099ab05bd'), status('16:30', 'T-020', 'IN_PROGRESS', 'IN_REVIEW', 'frontend'),
    guard('16:31', 'reviewer', 'T-019', 'deny', 'G-REVIEWER', 'правка файла ревьюером'),
    agent('16:40', 'stop', 'reviewer', 'T-019', 2), status('16:40', 'T-019', 'IN_REVIEW', 'CHANGES_REQUESTED', 'backend'), status('16:40', 'T-019', 'CHANGES_REQUESTED', 'IN_PROGRESS', 'backend', 1),
    agent('16:45', 'start', 'qa', 'T-020', 1), guard('16:58', 'qa', 'T-020', 'deny', 'G-SHARED-DOCKER', 'docker stop postgres'),
    run('17:05', 'T-019', false, 'lint typecheck test:x', 63000, '77aa5501bc90'), { ts: at('17:05', 20), type: 'gate.block', agentType: 'backend', agentId: 'backend-2', task: 'T-019' },
    status('17:10', 'T-019', 'IN_PROGRESS', 'IN_REVIEW', 'backend', 1), claim('17:11', 'T-022', 'frontend'),
    run('17:12', 'T-019', true, 'lint typecheck test', 72000, '4b7d00c1ee21'), guard('17:12', 'backend', 'T-019', 'ask', 'G-PUSH', 'git push origin feat/T-019-catalog'),
    agent('17:15', 'stop', 'qa', 'T-020', 1), status('17:15', 'T-020', 'IN_REVIEW', 'VERIFIED', 'frontend'), claim('17:34', 'T-021', 'backend'),
    { ts: at('17:40'), type: 'agent.heartbeat', task: 'T-022', agent: 'frontend', runner: 'codex' },
    run('17:50', 'T-021', false, 'lint typecheck:x test', 48000, '9c1ea0013a07'), guard('17:51', 'backend', 'T-021', 'deny', 'G-SECRET', 'cat .env'),
    { ts: at('17:51', 40), type: 'agent.heartbeat', agentType: 'backend', agentId: 'backend-3', task: 'T-021', runner: 'claude' },
  ];
  mkdirSync(join(dir, '.claude/state'), { recursive: true });
  if (journal) appendFileSync(join(dir, '.claude/state/events.jsonl'), events.map((e) => JSON.stringify({ v: 1, ...e }) + '\n').join(''));
  write('.claude/state/gate.json', JSON.stringify({ fingerprint: `4b7d00c1ee21${'0'.repeat(52)}`, ok: true, at: at('17:12'), checks: checks('lint typecheck test').map((c) => ({ ...c, cmd: `npm run ${c.name}`, durationMs: 20000 })) }, null, 2));
  return { dir, roadmap, events, at };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = resolve(process.argv[2] ?? '');
  if (!process.argv[2]) { console.error('usage: demo.mjs <empty dir>'); process.exit(1); }
  mkdirSync(dir, { recursive: true });
  makeDemo(dir);
  console.log(`Demo project: ${dir}`);
}
