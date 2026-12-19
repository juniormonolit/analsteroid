// Правила отбора «дел и задач без сделок» Увольнятора (14.12): записи звонков и старые задачи. Без Битрикса и БД.
import assert from 'node:assert/strict';
import { resolvePlan, defaultPlan, sanitizePlan, type PlanItemRef } from '../features/dismissal/engine/plan.ts';
import { callClass, isStaleTask } from '../features/dismissal/rules.ts';
import type { DismissalKind } from '../features/dismissal/types.ts';

const NOW = Date.parse('2026-12-14T12:00:00+03:00');
const ago = (d: number) => new Date(NOW - d * 86_400_000).toISOString();
const ROP = 500, SRC = 100;
let ord = 0;
const it = (kind: DismissalKind, id: number, info: PlanItemRef['info']): PlanItemRef => ({ key: `${kind}:${id}`, kind, ord: ++ord, info });
const plan = () => ({ ...defaultPlan(), ropBitrixId: ROP });
const run = (items: PlanItemRef[], p = plan()) => {
  const r = resolvePlan(p, items, SRC, NOW);
  return { ...r, by: new Map(r.resolved.map(x => [x.key, x])) };
};

// звонки
assert.equal(callClass({ callRecord: true, created: ago(30) }, NOW), 'stale');
assert.equal(callClass({ callRecord: true, created: ago(3) }, NOW), 'fresh');
assert.equal(callClass({ callRecord: true, created: ago(30), deadline: ago(-1) }, NOW), null, 'со сроком — обычное дело');
assert.equal(callClass({ callRecord: true }, NOW), null, 'нет даты создания — не трогаем');
assert.equal(callClass({ created: ago(30) }, NOW), null, 'не запись звонка');

{
  const items = [
    it('activity_other', 1, { callRecord: true, created: ago(30) }),   // закрыть
    it('activity_other', 2, { callRecord: true, created: ago(2) }),    // перезвонить РОПу
    it('activity_other', 3, { callRecord: true, created: ago(30), deadline: ago(-2) }), // со сроком → РОПу
    it('activity_other', 4, { created: ago(400) }),                    // обычное дело → РОПу
    it('activity_other', 5, { callRecord: true }),                     // даты нет → РОПу
  ];
  const { by, problems } = run(items);
  assert.deepEqual(problems, []);
  assert.equal(by.get('activity_other:1')!.action, 'close');
  assert.equal(by.get('activity_other:1')!.target, null);
  for (const k of [2, 3, 4, 5]) { const r = by.get(`activity_other:${k}`)!; assert.equal(r.action, 'transfer'); assert.equal(r.target, ROP); }
  assert.match(by.get('activity_other:2')!.note ?? '', /перезвонить/);
  // исключение строки сильнее автоправила
  const p = plan(); p.overrides['activity_other:1'] = { action: 'transfer', target: null };
  assert.equal(run(items, p).by.get('activity_other:1')!.action, 'transfer');
  // правило вида «Не трогать» сильнее автоправила
  const p2 = plan(); p2.rules.activity_other = { action: 'skip', targets: [] };
  assert.equal(run(items, p2).by.get('activity_other:1')!.action, 'skip');
}

// задачи
{
  const p = plan();
  assert.equal(isStaleTask({ created: ago(61) }, p, NOW), true);
  assert.equal(isStaleTask({ created: ago(59) }, p, NOW), false);
  assert.equal(isStaleTask({ created: ago(500), upd: true }, p, NOW), false, 'УПД никогда не старая');
  assert.equal(isStaleTask({}, p, NOW), false, 'нет даты — не старая');
  const items = [it('task_other', 1, { created: ago(100) }), it('task_other', 2, { created: ago(10) }), it('task_other', 3, { created: ago(300), upd: true })];

  // по умолчанию старые тоже РОПу — молча не закрываем
  let r = run(items, p);
  assert.deepEqual([1, 2, 3].map(k => r.by.get(`task_other:${k}`)!.action), ['transfer', 'transfer', 'transfer']);

  // умолчание «Завершить» — закроются только старые, не УПД
  const pc = plan(); pc.staleTaskAction = 'close';
  r = run(items, pc);
  assert.equal(r.by.get('task_other:1')!.action, 'close');
  assert.equal(r.by.get('task_other:2')!.action, 'transfer');
  assert.equal(r.by.get('task_other:3')!.action, 'transfer');
  assert.equal(r.by.get('task_other:3')!.target, ROP);

  // порог 0 — не выделять
  const p0 = plan(); p0.staleTaskAction = 'close'; p0.staleTaskDays = 0;
  assert.equal(run(items, p0).by.get('task_other:1')!.action, 'transfer');

  // «Завершить» исключением: старой можно, свежей — нет (читается как РОПу, как с 27.11), УПД — всегда РОПу
  const po = plan(); po.overrides['task_other:1'] = { action: 'close' }; po.overrides['task_other:2'] = { action: 'close' }; po.overrides['task_other:3'] = { action: 'close' };
  r = run(items, po);
  assert.equal(r.by.get('task_other:1')!.action, 'close');
  assert.equal(r.by.get('task_other:2')!.action, 'transfer');
  assert.equal(r.by.get('task_other:3')!.action, 'transfer');
  assert.deepEqual(r.problems, []);

  // правилом вида закрыть по-прежнему нельзя: close читается как «РОПу»
  const pr = plan(); (pr.rules as Record<string, unknown>).task_other = { action: 'transfer', targets: [] };
  assert.equal(run(items, pr).by.get('task_other:2')!.action, 'transfer');
}

// sanitize: новые поля
{
  const base = plan();
  const ok = sanitizePlan({ ...base, staleTaskDays: 90, staleTaskAction: 'close' }, new Map(), base);
  assert.ok('plan' in ok && ok.plan.staleTaskDays === 90 && ok.plan.staleTaskAction === 'close');
  const bad = sanitizePlan({ ...base, staleTaskDays: -5, staleTaskAction: 'brak' }, new Map(), base);
  assert.ok('plan' in bad && bad.plan.staleTaskDays === 0 && bad.plan.staleTaskAction === undefined);
  const ovr = sanitizePlan({ ...base, overrides: { 'task_other:9': { action: 'close' } } }, new Map([['task_other:9', 'task_other' as DismissalKind]]), base);
  assert.ok('plan' in ovr && ovr.plan.overrides['task_other:9']?.action === 'close');
}
// пустой аккаунт (логист без сделок): план без строк разворачивается без проблем — запуск «0 записей» допустим (19.12)
{
  const r = resolvePlan(plan(), [], SRC, NOW);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.resolved, []);
}
// логистика (v6): запросы — передать выбранному логисту, очереди — убрать
{
  const p = plan();
  p.rules.logist_request = { action: 'transfer', targets: [700] };
  const items = [it('logist_request', 11, {}), it('logist_request', 12, {}), it('logist_queue', 3, { logistRole: 'lead' })];
  const r = run(items, p);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(['logist_request:11', 'logist_request:12'].map(k => [r.by.get(k)!.action, r.by.get(k)!.target]), [['transfer', 700], ['transfer', 700]]);
  assert.equal(r.by.get('logist_queue:3')!.action, 'remove');
  // без получателя — проблема, запуск блокируется
  const empty = run(items, plan());
  assert.ok(empty.problems.some(x => x.includes('Логистика')), 'нет логиста — проблема плана');
  // «Не трогать»
  const sk = plan(); sk.rules.logist_request = { action: 'skip', targets: [] }; sk.rules.logist_queue = { action: 'skip', targets: [] };
  assert.deepEqual(run(items, sk).resolved.map(x => x.action), ['skip', 'skip', 'skip']);
  // «убрать» запросы нельзя, «передать» очередь нельзя
  const bad = sanitizePlan({ ...plan(), rules: { logist_request: { action: 'remove', targets: [] } } }, new Map(), plan());
  assert.ok('error' in bad);
  const bad2 = sanitizePlan({ ...plan(), rules: { logist_queue: { action: 'transfer', targets: [] } } }, new Map(), plan());
  assert.ok('error' in bad2);
}
console.log('assert-dismissal-rules: ok');
