// «Поставить задачу» из любой строки отчёта на любом уровне дриллдауна (встреча 21.12): какую задачу ставить.
// npm run test:report-row-task (без БД).
import assert from 'node:assert/strict';
import { planRowTask, rowTaskPath, type RowTaskInput } from '../features/reports/rowTask';
import { parseReportFigures } from '../features/tasker/ropTask';

const base: Omit<RowTaskInput, 'row'> = {
  productGroupMode: 'kc', reportTitle: 'Товары - Сравнительный',
  period: { from: '2026-12-01', to: '2026-12-20' },
  figures: [{ label: 'Кол-во сделок (перв.)', value: '149' }, { label: 'CR Сделка → Бронь', value: '—' }],
};
const all = { manager: true, rop: true };
const pg = { kind: 'product-group' as const, id: '77', name: 'Утеплитель Минеральная вата' };
const mgr = { kind: 'manager' as const, id: '2098', name: 'Софья З.' };

// Строка основного отчёта «по менеджерам» — задача менеджеру, тема — колонка отчёта (productGroup нет).
const p1 = planRowTask({ ...base, row: mgr }, all);
assert.equal(p1?.kind, 'manager');
assert.deepEqual(p1?.kind === 'manager' && p1.managerIds, ['2098']);
assert.equal(p1?.kind === 'manager' && p1.productGroup, null);

// Дриллдаун «товарная группа → менеджеры»: задача менеджеру, тема — группа, путь в описании.
const p2 = planRowTask({ ...base, row: mgr, parent: pg }, all);
assert.ok(p2?.kind === 'manager');
assert.deepEqual(p2.productGroup, { id: '77', name: 'Утеплитель Минеральная вата' });
assert.equal(p2.contextNote, 'Товары - Сравнительный · Утеплитель Минеральная вата → Софья З. · 01.12 — 20.12');

// Дриллдаун «менеджер → товарные группы»: задача тому же менеджеру, тема — группа строки.
const p3 = planRowTask({ ...base, row: pg, parent: mgr }, all);
assert.ok(p3?.kind === 'manager');
assert.deepEqual(p3.managerIds, ['2098']);
assert.equal(p3.productGroup?.id, '77');

// Строка товарной группы основного отчёта — «Задача по товару» с цифрами строки («—» отбрасываются).
const p4 = planRowTask({ ...base, row: pg }, all);
assert.ok(p4?.kind === 'rop');
assert.equal(p4.metricId, 'pg_77_amount');
assert.deepEqual(p4.figures?.rows, [{ label: 'Кол-во сделок (перв.)', value: '149' }]);
assert.ok(parseReportFigures(p4.figures), 'цифры проходят серверный разбор');

// Не шкала КЦ — id строки не id группы: темы нет, задача РОПу с цифрами; менеджеру — тема из колонок.
const p5 = planRowTask({ ...base, productGroupMode: 'by_max', row: pg }, all);
assert.ok(p5?.kind === 'rop');
assert.equal(p5.metricId, '');
assert.equal(p5.label, 'Утеплитель Минеральная вата');
const p5m = planRowTask({ ...base, productGroupMode: 'by_max', row: mgr, parent: pg }, all);
assert.ok(p5m?.kind === 'manager');
assert.equal(p5m.productGroup, null);

// Источник / период — «Задача РОПу» без темы.
const p6 = planRowTask({ ...base, row: { kind: 'other', id: 'Авито', name: 'Авито' } }, all);
assert.ok(p6?.kind === 'rop' && p6.metricId === '');

// Команда — все её менеджеры; пустая команда без прав РОПу — ничего.
const team = { kind: 'manager' as const, id: '__team__u1', name: 'ОП-2' };
const p7 = planRowTask({ ...base, row: team, teamManagerIds: ['1', '2', '2', '__x'] }, all);
assert.ok(p7?.kind === 'manager');
assert.deepEqual(p7.managerIds, ['1', '2']);
assert.equal(planRowTask({ ...base, row: team, teamManagerIds: [] }, { manager: true, rop: false }), null);
assert.equal(planRowTask({ ...base, row: { kind: 'other', id: '__total__', name: 'Итого' } }, all), null);

// Права: без assign менеджер внутри группы → «Задача по товару» (если можно РОПам); без всего — null.
const p8 = planRowTask({ ...base, row: mgr, parent: pg }, { manager: false, rop: true });
assert.ok(p8?.kind === 'rop' && p8.metricId === 'pg_77_amount');
assert.equal(planRowTask({ ...base, row: pg }, { manager: true, rop: false }), null);
assert.equal(planRowTask({ ...base, row: mgr }, { manager: false, rop: false }), null);

assert.equal(rowTaskPath({ ...base, row: pg, scopeNote: 'выбранные отделы' }),
  'Товары - Сравнительный · Утеплитель Минеральная вата · 01.12 — 20.12 · выбранные отделы');

console.log('assert-report-row-task: ok');
