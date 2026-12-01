// Проверка правил «Висяков» канбана РОПа (features/rop-kanban/engine/staleRules.ts) на синтетике — без БД.
// npm run test:rop-stale
import assert from 'node:assert/strict';
import {
  callBaseMs, inWindow, isStale, isUnprocessedOverdue, mskAtMinutes, prevWorkingDate, workingMinutes,
} from '../features/rop-kanban/engine/staleRules.ts';
import { buildCycleText, chunkText, dueCheck } from '../lib/jobs/ropCycles.ts';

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

ok('текст отчёта: РОПы по убыванию, «не раскидано», Δ, только группы проверки', () => {
  const deal = (id: number, group: 'unprocessed' | 'priced', waitMin = 90) => ({
    id, title: `Сделка ${id}`, amount: 0, stageName: 's', group, since: '2026-12-01T07:00:00Z', waitMin, lastCall: null, url: `https://x/${id}`,
  });
  const z = { unprocessed: 0, priced: 0, repeatNew: 0, sold: 0 };
  const report = {
    generatedAt: '', evalAt: '2026-12-01T13:00:00Z', callsFrontier: null, callsStale: false,
    totals: { ...z, unprocessed: 2, priced: 3, all: 5, unprocessedAll: 40 },
    rops: [
      { id: '10', name: 'Малый', counts: { ...z, priced: 1 }, total: 1, unprocessedAll: 0, notDistributed: { onLeader: 0, onInactive: 0, onIdle: 0, deals: [], idleNames: [] },
        managers: [{ id: '11', name: 'Иванов', holder: 'manager' as const, idleToday: false, counts: { ...z, priced: 1 }, total: 1, unprocessedAll: 0, deals: [deal(1, 'priced')] }] },
      { id: '20', name: 'Большой', counts: { ...z, unprocessed: 2, priced: 2, sold: 5 }, total: 9, unprocessedAll: 40,
        notDistributed: { onLeader: 0, onInactive: 1, onIdle: 0, deals: [deal(2, 'unprocessed')], idleNames: [] },
        managers: [
          { id: '21', name: 'Петров', holder: 'manager' as const, idleToday: false, counts: { ...z, unprocessed: 1, priced: 2 }, total: 3, unprocessedAll: 30, deals: [deal(3, 'unprocessed', 200), deal(4, 'priced')] },
          { id: '22', name: 'Уволенный', holder: 'inactive' as const, idleToday: false, counts: { ...z, unprocessed: 1 }, total: 1, unprocessedAll: 10, deals: [deal(2, 'unprocessed')] },
        ] },
    ],
  };
  const check = { key: 'c16' as const, title: 'Цикл 2 (до 16:00)', minutes: 960, groups: ['unprocessed', 'priced'] as ('unprocessed' | 'priced')[] };
  const t = buildCycleText(report, check, '2026-12-01', { '20': 38, '30': 4 }, null);
  assert.equal(t.unprocessedAll, 40);
  assert.ok(t.text.split('\n')[1].includes('Необработанных > 1 ч без звонка: 40[/B] (свежих — сегодня и прошлый рабочий день: 2)'), 'главная цифра второй строкой');
  assert.ok(t.text.includes('необраб. > 1 ч: [B]40[/B] (свежих 2) ↑ +2'), 'главная цифра первой у РОПа, Δ по ней');
  assert.ok(t.text.includes('Петров — необраб. 30 (свеж. 1), озвучил 2'));
  assert.ok(t.text.indexOf('Большой') < t.text.indexOf('Малый'), 'худший РОП первым');
  assert.ok(t.text.includes('[USER=20]Большой[/USER]'));
  assert.ok(t.text.includes('на уволенных/неактивных 1'));
  assert.ok(t.text.includes('[URL=https://x/3]#3[/URL] Петров 3 ч 20 мин'));
  assert.ok(!t.text.includes('продано'), 'группы не этой проверки не показываются');
  assert.ok(t.text.includes('Ещё 1 РОП'), 'РОП, у которого были необработанные, а теперь 0');
  assert.ok(!t.text.includes('Уволенный —'), 'неактивный — в «не раскидано», не в строке менеджеров');
  assert.equal(chunkText('a'.repeat(3000) + '\n\n' + 'b'.repeat(3000)).length, 2);
});

console.log(`\nВсе ${n} проверок пройдены.`);
