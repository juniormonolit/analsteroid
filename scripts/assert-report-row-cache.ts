// Память отчётов (зависание прода 24.12): кэш строк с потолком, «По клиентам» считает только запрошенное,
// и сумма на ТВ не бывает «1000 тыс».
// Запуск: npm run test:report-row-cache
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CellBudget, createRowCache } from '../lib/reports/boundedCache.ts';

const rows = (n: number, cols = 10) => Array.from({ length: n }, () => Object.fromEntries(Array.from({ length: cols }, (_, i) => [`c${i}`, i])));
const e = (n: number, at = Date.now()) => ({ rows: rows(n), at });

{ // общий потолок на два движка, вытесняется давно не нужное
  const b = new CellBudget(1000, 100);
  const a = createRowCache('a', 60_000, b), c = createRowCache('c', 60_000, b);
  a.set('1', e(40)); c.set('1', e(40)); assert.equal(b.cells, 800);
  assert.ok(a.get('1'));             // освежили a:1 — старейшим стал c:1
  a.set('2', e(40));
  assert.ok(a.get('1')); assert.ok(a.get('2')); assert.equal(c.get('1'), undefined);
  assert.ok(b.cells <= 1000);
  a.set('1', e(10)); assert.equal(b.cells, 500); // перезапись не двоит счёт
  a.set('big', e(60)); assert.equal(a.get('big'), undefined); assert.ok(a.get('2')); // гигант не вытесняет
}
{ // просроченное удаляется и при чтении, и при чужой записи
  const b = new CellBudget(1000, 100);
  const a = createRowCache('a', 1000, b);
  a.set('old', e(10, Date.now() - 5000)); assert.equal(a.get('old'), undefined); assert.equal(b.cells, 0);
  a.set('old', e(10, Date.now() - 5000)); a.set('new', e(10)); assert.equal(b.slots.size, 1);
}
{ // потолок по числу записей
  const b = new CellBudget(1e6, 3); const a = createRowCache('a', 1000, b);
  for (let i = 0; i < 9; i++) a.set(String(i), e(1));
  assert.equal(b.slots.size, 3); assert.ok(a.get('8'));
}
{ // движки не держат строки в голом Map
  for (const f of ['byManagers', 'byProductGroups', 'bySources', 'byPeriods', 'byDealBuckets', 'byClients']) {
    assert.ok(!/_rowCache = new Map/.test(fs.readFileSync(`features/reports/engine/${f}.ts`, 'utf8')), f);
  }
}
{ // ТВ: настоящая функция со страницы
  const src = fs.readFileSync('features/tv/engine/page.ts', 'utf8');
  const grab = (n: string) => { const i = src.indexOf(`function ${n}(`); return src.slice(i, src.indexOf('\nfunction ', i + 5)); };
  const js = (grab('grp') + '\n' + grab('fmtMoney')).replace(/\\u([0-9A-F]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  const fmt = new Function(`${js}; return fmtMoney;`)() as (v: number) => string;
  assert.equal(fmt(999_499), '999 тыс ₽');
  assert.equal(fmt(999_500), '1 млн ₽');
  assert.equal(fmt(999_999), '1 млн ₽');
  assert.equal(fmt(1_000_000), '1 млн ₽');
  assert.equal(fmt(2_140_000), '2,1 млн ₽');
  assert.equal(fmt(226_000), '226 тыс ₽');
}
console.log('report-row-cache: ok');
