// Проверка правил «Висяков» канбана РОПа (features/rop-kanban/engine/staleRules.ts) на синтетике — без БД.
// npm run test:rop-stale
import assert from 'node:assert/strict';
import {
  callBaseMs, inWindow, isStale, isUnprocessedOverdue, mskAtMinutes, prevWorkingDate, workingMinutes,
} from '../features/rop-kanban/engine/staleRules.ts';
import { buildCycleText, chunkText, dueCheck } from '../lib/jobs/ropCycles.ts';
import { bucketOf, filterControlReport, funnelIs, parseClient, resKindMatch, summarizeUnproc, tilesFor, type CDeal, type ControlReport } from '../features/rop-kanban/engine/controlShared.ts';
import { filterResults, type ResultsReport } from '../features/rop-kanban/engine/resultsShared.ts';
import { buildHier } from '../features/rop-kanban/ui/hier.ts';

const at = (date: string, hh: number, mm = 0) => mskAtMinutes(date, hh * 60 + mm);
let n = 0;
const ok = (name: string, fn: () => void) => { fn(); n++; console.log(`ok ${n} — ${name}`); };

// 01.12.2026 — вторник, 30.11 — понедельник, 28–29.11 — выходные.
ok('рабочие минуты внутри дня', () => assert.equal(workingMinutes(at('2026-12-01', 10), at('2026-12-01', 11, 30)), 90));
ok('ночь не считается: вечер → утро', () => assert.equal(workingMinutes(at('2026-11-30', 20), at('2026-12-01', 10, 5)), 65));
ok('выходные не считаются: пт 17:00 → пн 10:00', () => assert.equal(workingMinutes(at('2026-11-27', 17), at('2026-11-30', 10)), 120));
ok('прошлый рабочий день понедельника — пятница', () => assert.equal(prevWorkingDate('2026-11-30'), '2026-11-27'));

ok('необработанная: пришла в 9:30, без звонка, в 10:31 — висяк', () =>
  assert.equal(isStale('unprocessed', at('2026-12-01', 9, 30), null, at('2026-12-01', 10, 31)), true));
ok('необработанная: в 10:29 ещё не висяк', () =>
  assert.equal(isStale('unprocessed', at('2026-12-01', 9, 30), null, at('2026-12-01', 10, 29)), false));
ok('необработанная: звонок после попадания снимает', () =>
  assert.equal(isStale('unprocessed', at('2026-12-01', 9, 30), at('2026-12-01', 9, 40), at('2026-12-01', 12)), false));
ok('необработанная: звонок ДО попадания в стадию не считается', () =>
  assert.equal(isStale('unprocessed', at('2026-12-01', 9, 30), at('2026-12-01', 9, 0), at('2026-12-01', 12)), true));
ok('необработанная позавчерашняя — вне окна (кладбище)', () =>
  assert.equal(inWindow('unprocessed', at('2026-11-27', 15), at('2026-12-01', 12)), false));
ok('необработанная пятничная в понедельник — в окне', () =>
  assert.equal(inWindow('unprocessed', at('2026-11-27', 15), at('2026-11-30', 12)), true));
ok('ночной лид 20:00 к 09:30 ещё не висит', () =>
  assert.equal(isStale('unprocessed', at('2026-11-30', 20), null, at('2026-12-01', 9, 30)), false));

ok('«Озвучил» после 12:00: база — 12:00, утренний звонок не закрывает', () => {
  assert.equal(callBaseMs('priced', at('2026-11-28', 10), at('2026-12-01', 16)), at('2026-12-01', 12));
  assert.equal(isStale('priced', at('2026-11-28', 10), at('2026-12-01', 10), at('2026-12-01', 16)), true);
  assert.equal(isStale('priced', at('2026-11-28', 10), at('2026-12-01', 13), at('2026-12-01', 16)), false);
});
ok('«Озвучил» старше 7 дн. — вне окна', () => assert.equal(isStale('priced', at('2026-11-20', 10), null, at('2026-12-01', 16)), false));
ok('«Продано»: звонок сегодня утром снимает в 12:00', () =>
  assert.equal(isStale('sold', at('2026-11-25', 10), at('2026-12-01', 9, 10), at('2026-12-01', 12)), false));
ok('«Продано»: вчерашний звонок не снимает', () =>
  assert.equal(isStale('sold', at('2026-11-25', 10), at('2026-11-30', 17), at('2026-12-01', 12)), true));

ok('главная цифра: старая необработанная без звонка — в счёте, с звонком после попадания — нет', () => {
  assert.equal(isUnprocessedOverdue(at('2026-09-01', 10), null, at('2026-12-01', 12)), true);
  assert.equal(isUnprocessedOverdue(at('2026-09-01', 10), at('2026-10-01', 10), at('2026-12-01', 12)), false);
  assert.equal(isUnprocessedOverdue(at('2026-12-01', 11, 30), null, at('2026-12-01', 12)), false);
});
ok('расписание: 12:10 — не пора, 12:16 — c12, 12:31 — окно прошло (без догона), суббота — нет', () => {
  assert.equal(dueCheck(at('2026-12-01', 12, 10)), null);
  assert.equal(dueCheck(at('2026-12-01', 12, 16))?.check.key, 'c12');
  assert.equal(dueCheck(at('2026-12-01', 13, 5)), null);
  assert.equal(dueCheck(at('2026-12-01', 12, 31)), null, 'догона позже +30 мин нет');
  assert.equal(dueCheck(at('2026-12-01', 12, 29))?.check.key, 'c12');
  assert.equal(dueCheck(at('2026-12-01', 17, 46))?.check.key, 'c1730');
  assert.equal(dueCheck(at('2026-11-28', 12, 16)), null);
});

ok('корзины необработанных: свежая / разговор / недозвон / не трогали', () => {
  assert.equal(bucketOf(50, undefined), 'fresh');
  assert.equal(bucketOf(61, undefined), 'untouched');
  assert.equal(bucketOf(61, { outSince: true, talkSince: false }), 'noAnswer');
  assert.equal(bucketOf(61, { outSince: true, talkSince: true }), 'talked');
  const s = summarizeUnproc([{ bucket: 'fresh' }, { bucket: 'untouched' }, { bucket: 'noAnswer' }, { bucket: 'untouched' }] as never);
  assert.deepEqual(s, { total: 4, over1h: 3, untouched: 2, noAnswer: 1, talked: 0 });
});

ok('текст отчёта v3: главная цифра, отделы по убыванию, Δ, блоки по проверке, без списков', () => {
  const deal = (id: number, mid: string, extra: Record<string, unknown> = {}) => ({
    id, title: `Сделка ${id}`, amount: 0, stageId: 'NEW', stageName: 's', managerId: mid, since: '2026-12-01T07:00:00Z',
    workMin: 200, days: 0, lastCall: null, calledToday: false, url: `https://x/${id}`, ...extra,
  });
  const P = (name: string, teamId: string, teamName: string, ropId: string, ropName: string) => ({ name, teamId, teamName, ropId, ropName, branch: 'МСК' });
  const people = { '11': P('Иванов', 't1', 'Малый отдел', '10', 'Малый'), '21': P('Петров', 't2', 'Большой отдел', '20', 'Большой'), '22': P('Сидоров', 't2', 'Большой отдел', '20', 'Большой') };
  const r = {
    generatedAt: '', evalAt: '2026-12-01T13:00:00Z', callsFrontier: null, callsStale: false, reserveDay: '2026-11-30', people,
    unprocessed: [deal(1, '21', { bucket: 'untouched' }), deal(2, '21', { bucket: 'noAnswer' }), deal(3, '22', { bucket: 'untouched' }),
      deal(4, '11', { bucket: 'untouched' }), deal(5, '11', { bucket: 'fresh', workMin: 10 })],
    repeatNew: [deal(6, '11', { bucket: 'untouched' })],
    reservations: [], reserveShare: [deal(7, '21', { calledToday: true }), deal(8, '21')],
    priced: [deal(9, '11', { days: 10 }), deal(10, '11', { days: 2 })],
    betterPrice: [], logistRequest: [], salesToday: [], resToday: [], callsByManager: {},
  };
  const c16 = buildCycleText(r as never, { key: 'c16', title: 'Цикл 2 (до 16:00)', minutes: 960, groups: [] }, '2026-12-01', { t2: 1, t9: 4 }, null);
  assert.equal(c16.unprocessedAll, 4);
  assert.ok(c16.text.split('\n')[1].includes('Необработанных > 1 ч: 4[/B] из 5 — не трогали 3, недозвон 1'), 'главная цифра второй строкой');
  assert.ok(c16.text.includes('Зависших в «Озвучил» > 7 дн.: 1 из 2'));
  assert.ok(!c16.text.includes('Прозвон броней'), 'брони — не в 16:00');
  assert.ok(c16.text.indexOf('Большой отдел') < c16.text.indexOf('Малый отдел'), 'худший отдел первым');
  assert.ok(c16.text.includes('[B]1. Большой отдел ([USER=20]Большой[/USER])[/B] — необраб. > 1 ч: [B]3[/B] (не трогали 2, недозвон 1) ↑ +2'));
  assert.ok(!c16.text.includes('[URL=https://x/'), 'без ссылок на сделки');
  assert.ok(!c16.text.includes('Петров'), 'без списков менеджеров');
  assert.ok(c16.text.includes('Ещё 1 отдел'), 'отдел t9 был, теперь 0');
  const c1730 = buildCycleText(r as never, { key: 'c1730', title: 'Цикл 3', minutes: 1050, groups: [] }, '2026-12-01', null, null);
  assert.ok(c1730.text.includes('Прозвон броней за 30.11: 50% (1 из 2)'));
  assert.ok(c1730.text.includes('Повторных необработанных > 1 ч: 1 из 1'));
  assert.equal(chunkText('a'.repeat(3000) + '\n\n' + 'b'.repeat(3000)).length, 2);
});

ok('таблица-иерархия: филиал → отдел → менеджер, итоги, процент, индекс ячеек', () => {
  const P = (name: string, teamId: string, teamName: string, branch: string) => ({ name, teamId, teamName, branch, ropId: 'r', ropName: 'РОП' });
  const people = { a: P('Аня', 't1', 'Отдел 1', 'МСК'), b: P('Боря', 't1', 'Отдел 1', 'МСК'), c: P('Вика', 't2', 'Отдел 2', 'КРД'), z: P('Ноль', 't2', 'Отдел 2', 'КРД') };
  const cols = [{ id: 'moved', name: 'Переведено' }, { id: 'called', name: 'Прозвонено' }, { id: 'pct', name: '%', type: 'percent' as const, pct: ['called', 'moved'] as [string, string] }];
  const data: Record<string, Record<string, { ids: number[] }>> = {
    a: { moved: { ids: [1, 2] }, called: { ids: [1] } }, b: { moved: { ids: [3] }, called: { ids: [] } }, c: { moved: { ids: [4] }, called: { ids: [4] } }, z: {},
  };
  const h = buildHier(people, ['a', 'b', 'c', 'z'], cols, mid => data[mid]);
  assert.deepEqual(h.rows.map(r => r.dimensionName), ['КРД', 'МСК'], 'филиалы по алфавиту');
  const msk = h.rows[1];
  assert.equal(msk.children?.[0].dimensionName, 'Отдел 1');
  assert.equal(msk.children?.[0].children?.length, 2, 'менеджеры в отделе; пустой «Ноль» не показан');
  assert.equal(msk.deltas.moved.current, 3);
  assert.equal(msk.deltas.pct.current, 33.3, 'процент от сумм, а не сумма процентов');
  assert.equal(h.totals.pct.current, 50);
  assert.deepEqual(h.index.get('t:t1|moved')?.ids, [1, 2, 3], 'дрилл-даун отдела — сделки всех менеджеров');
  assert.deepEqual(h.teamIds.sort(), ['t:t1', 't:t2']);
});

ok('фильтр броней «Все / Бронь / Подтверждённая» (ТЗ 03.12)', () => {
  assert.ok(resKindMatch('all', 'c') && resKindMatch('all', undefined));
  assert.ok(resKindMatch('r', 'r') && !resKindMatch('r', 'c'));
  assert.ok(resKindMatch('c', 'c') && !resKindMatch('c', 'r'));
  assert.ok(resKindMatch('r', 'rc') && resKindMatch('c', 'rc'), 'вчера прошла обе — видна в обоих фильтрах');
});

ok('подсветка «не прозвонены» (mark) суммируется по иерархии', () => {
  const P = { name: 'А', teamId: 't', teamName: 'Отдел', branch: 'СПб', ropId: 'r', ropName: 'РОП' };
  const cols = [{ id: 'moved', name: 'Поставлено вчера' }];
  const h = buildHier({ a: P, b: { ...P, name: 'Б' } }, ['a', 'b'], cols, mid => ({
    moved: mid === 'a' ? { ids: [1, 2], mark: { ids: [2], title: 'Не прозвонены' } } : { ids: [3], mark: { ids: [3], title: 'Не прозвонены' } },
  }));
  assert.deepEqual(h.index.get('t:t|moved')?.mark?.ids, [2, 3], 'отдел — подсветка всех непрозвоненных менеджеров');
});

ok('фильтр ЧЛ / ЮЛ: воронки 0,2 — ЧЛ, 1,3 — ЮЛ, прочие и без воронки — ни туда ни туда (17.12)', () => {
  assert.ok(funnelIs('chl', 0) && funnelIs('chl', 2) && !funnelIs('chl', 1) && !funnelIs('chl', null));
  assert.ok(funnelIs('ul', 1) && funnelIs('ul', 3) && !funnelIs('ul', 0) && !funnelIs('ul', 7));
  assert.equal(parseClient('chl'), 'chl');
  assert.equal(parseClient('ul'), 'ul');
  assert.equal(parseClient('all'), null);
  assert.equal(parseClient(null), null);
});

ok('фильтр ЧЛ / ЮЛ режет все списки и звонки отчёта на сервере', () => {
  const D = (id: number, funnel: number | null, managerId = 'a'): CDeal => ({
    id, title: `С${id}`, amount: 100, stageId: 'NEW', stageName: 'Новая', managerId, since: '2026-12-17T07:00:00Z',
    workMin: 90, days: 0, lastCall: null, calledToday: false, url: '', funnel,
  });
  const deals = [D(1, 0), D(2, 1), D(3, 2), D(4, 3), D(5, null)];
  const r: ControlReport = {
    generatedAt: '', evalAt: '', callsFrontier: null, callsStale: false, reserveDay: '2026-12-16', people: {},
    unprocessed: deals.map(d => ({ ...d, bucket: 'untouched' as const })), repeatNew: [], reservations: deals, reserveShare: deals,
    priced: deals, betterPrice: deals, logistRequest: deals, salesToday: deals, resToday: deals,
    callsByManager: { a: [10, 6, 600] }, callsByManagerClient: { chl: { a: [4, 3, 200] }, ul: { a: [5, 2, 300] } },
  };
  const chl = filterControlReport(r, 'chl');
  for (const k of ['unprocessed', 'reservations', 'reserveShare', 'priced', 'betterPrice', 'logistRequest', 'salesToday', 'resToday'] as const) {
    assert.deepEqual(chl[k].map(d => d.id), [1, 3], `ЧЛ: ${k}`);
  }
  assert.deepEqual(filterControlReport(r, 'ul').priced.map(d => d.id), [2, 4]);
  assert.deepEqual(chl.callsByManager, { a: [4, 3, 200] }, 'звонки — только по сделкам ЧЛ');
  assert.equal(chl.client, 'chl');
  const t = tilesFor(chl, () => true);
  assert.equal(t.unprocessed, 2);
  assert.equal(t.callsAll, 4);
  assert.equal(t.salesSum, 200);
  const all = filterControlReport(r, null);
  assert.equal(all.priced.length, 5, 'без фильтра — всё, включая сделки без воронки');
  assert.deepEqual(all.callsByManager, { a: [10, 6, 600] });
});

ok('фильтр ЧЛ / ЮЛ в обучениях и задачах — только канбаны по сделкам', () => {
  const I = (id: string, funnel: number | null) => ({ id, title: id, managerId: 'a', outcome: 'open', amount: 0, at: '', url: null, dealId: 1, funnel });
  const r = {
    period: 'day', fromDate: '', toDate: '', generatedAt: '', warnings: [], people: {},
    trainings: [I('t', null)], tests: [I('x', null)], trainerTasks: [I('y', null)],
    big: [I('b0', 0), I('b1', 1)], repeat: [I('r2', 2), I('r3', 3), I('rn', null)],
  } as ResultsReport;
  const ul = filterResults(r, 'ul');
  assert.deepEqual(ul.big.map(x => x.id), ['b1']);
  assert.deepEqual(ul.repeat.map(x => x.id), ['r3']);
  assert.equal(ul.trainings.length + ul.tests.length + ul.trainerTasks.length, 3, 'не привязанные к сделкам — без изменений');
  assert.equal(filterResults(r, null).repeat.length, 3);
});

console.log(`\nВсе ${n} проверок пройдены.`);
