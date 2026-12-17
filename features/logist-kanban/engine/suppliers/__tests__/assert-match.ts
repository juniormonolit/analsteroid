/**
 * Assert-скрипт: сопоставление позиций запроса логисту с номенклатурой закупок (../match.ts), сортировка закупок и
 * регион (../repo.ts), разбор архива (../importer.ts buildImportData). Номенклатура и поставщики — ВЫМЫШЛЕННЫЕ
 * (реальные данные Базы поставщиков в репозиторий не кладём: внутри ПДн).
 *
 * Запуск: npm run test:logist-suppliers
 */
import assert from 'node:assert/strict';
import { buildIndex, matchPosition, normName, stripQty } from '../match';
import { dataRegion, mergePositions, sortPurchases } from '../repo';
import { buildImportData } from '../importer';

let n = 0;
const t = (name: string, fn: () => void) => { try { fn(); n++; } catch (e) { console.error(`✗ ${name}`); throw e; } };

const NOMENCLATURE = [
  { id: 1, name: 'Газобетон D500 600х300х200 Тестолит', unit: 'м3', weight: 40 },
  { id: 2, name: 'Газобетон D500 625х250х300 Пробалит', unit: 'м3', weight: 12 },
  { id: 3, name: 'Клей для газобетона зимний 25 кг Тестолит', unit: 'шт', weight: 30 },
  { id: 4, name: 'Штуцер латунный 1/2 под шланг', unit: 'шт', weight: 3 },
  { id: 5, name: 'Штуцер стальной 3/4', unit: 'шт', weight: 1 },
  { id: 6, name: 'Арматура А500С 12 мм', unit: 'т', weight: 50 },
  { id: 7, name: 'Арматура А500С 10 мм', unit: 'т', weight: 45 },
  { id: 8, name: 'Бетон B25 П4 F200 W6', unit: 'м3', weight: 100 },
  { id: 9, name: 'Доставка манипулятором', unit: 'рейс', weight: 20 },
  { id: 10, name: 'Песок карьерный мытый', unit: 'т', weight: 15 },
];
const idx = buildIndex(NOMENCLATURE);

t('normName: регистр, ё, латинские двойники, размеры, запятая в числе', () => {
  assert.equal(normName('Газобетон D500 600 x 300 × 200'), normName('газобетон Д500 600х300х200'));
  assert.equal(normName('Бетон В25'), normName('бетон b25'));
  assert.equal(normName('Щебень 5-20, 1,5 т'), 'щебень 5 20 1.5 т');
  assert.equal(normName('Ёлка'), 'елка');
});

t('stripQty: срезает только хвост количества', () => {
  assert.equal(stripQty('штуцер хуюцер 10 шт'), 'штуцер хуюцер');
  assert.equal(stripQty('Газобетон D500 — 24 м3'), 'Газобетон D500');
  assert.equal(stripQty('Арматура 12 мм'), 'Арматура 12 мм', 'мм — не количество');
  assert.equal(stripQty('Песок 3 000 т'), 'Песок');
});

t('exact: то же имя после нормализации → «покупали»', () => {
  const m = matchPosition(idx, 'газобетон d500 600x300x200 тестолит');
  assert.equal(m.kind, 'exact');
  assert.deepEqual(m.hits.map(h => h.id), [1]);
  assert.equal(matchPosition(idx, 'Бетон В25 П4 F200 W6').kind, 'exact', 'В/B кириллица-латиница');
  assert.equal(matchPosition(idx, 'Доставка манипулятором 2 рейс').kind, 'similar', 'рейс не в списке единиц — не точное');
});

t('exact после среза количества', () => {
  const m = matchPosition(idx, 'Песок карьерный мытый 30 т');
  assert.equal(m.kind, 'exact');
  assert.equal(m.hits[0].id, 10);
});

t('similar: короткая позиция находит длинные имена 1С, частые выше', () => {
  const m = matchPosition(idx, 'Газобетон D500');
  assert.equal(m.kind, 'similar');
  assert.deepEqual(m.hits.slice(0, 2).map(h => h.id), [1, 2]);
  assert.ok(m.hits.length <= 5);
  assert.ok(m.hits.every(h => h.score > 0 && h.score < 1));
});

t('similar: позиция не из 1С («штуцер хуюцер 10 шт») находит штуцеры', () => {
  const m = matchPosition(idx, 'штуцер хуюцер 10 шт');
  assert.equal(m.kind, 'similar');
  assert.ok(m.hits.length >= 1);
  assert.ok(m.hits.every(h => /штуцер/i.test(h.name)), JSON.stringify(m.hits));
});

t('similar: размер в имени важен — 12 мм выше 10 мм', () => {
  const m = matchPosition(idx, 'Арматура 12мм');
  assert.equal(m.hits[0].id, 6);
});

t('none: ничего общего', () => {
  assert.equal(matchPosition(idx, 'Кофемашина капсульная').kind, 'none');
  assert.equal(matchPosition(idx, '').kind, 'none');
  assert.equal(matchPosition(idx, 'аб').kind, 'none');
});

t('sortPurchases: свой регион первым, затем свежие, затем дешёвые', () => {
  const s = sortPurchases([
    { id: 'a', sameRegion: false, lastDate: '2026-12-01', lastPrice: 100 },
    { id: 'b', sameRegion: true, lastDate: '2026-01-01', lastPrice: 500 },
    { id: 'c', sameRegion: false, lastDate: '2026-12-01', lastPrice: 90 },
    { id: 'd', sameRegion: false, lastDate: null, lastPrice: 1 },
  ]);
  assert.deepEqual(s.map(x => x.id), ['b', 'c', 'a', 'd']);
});

t('sortPurchases: при «похожих» ближайший товар первым, даже если далёкий свежее и в своём регионе', () => {
  const near = new Map([[1, 0.82], [2, 0.38]]);
  const s = sortPurchases([
    { id: 'far-fresh', productId: 2, sameRegion: true, lastDate: '2026-11-07', lastPrice: 2600 },
    { id: 'near-old', productId: 1, sameRegion: false, lastDate: '2026-01-10', lastPrice: 1500 },
    { id: 'near-own', productId: 1, sameRegion: true, lastDate: '2025-05-01', lastPrice: 1200 },
  ], near);
  assert.deepEqual(s.map(x => x.id), ['near-own', 'near-old', 'far-fresh']);
});

t('dataRegion: регион проекта → регион данных', () => {
  assert.equal(dataRegion('СПБ'), 'СПб');
  assert.equal(dataRegion('Санкт-Петербург'), 'СПб');
  assert.equal(dataRegion('МСК'), 'МСК');
  assert.equal(dataRegion('Краснодар'), 'КРД');
  assert.equal(dataRegion(null), null);
  assert.equal(dataRegion('Казань'), null);
});

t('mergePositions: без дублей по имени, описание задачи первым', () => {
  const m = mergePositions(
    [{ name: 'Клей 25 кг', source: 'task', kind: 'product', qtyText: '3 шт' }],
    [{ name: 'клей  25 кг', source: 'deal', kind: 'product', qtyText: null }, { name: 'Песок', source: 'deal', kind: 'product', qtyText: null }],
  );
  assert.deepEqual(m.map(x => `${x.source}:${x.name}`), ['task:Клей 25 кг', 'deal:Песок']);
});

t('buildImportData: формат архива (вымышленный) → строки таблиц', () => {
  const d3 = {
    prod: [['Газобетон D500', '600х300х200', 0, 'м3'], ['Клей', '', 1, 'шт']] as [string, string, number, string][],
    cats: [['Газобетон', -1], ['Клей', -1]] as [string, number][],
    sup: [['ООО ТЕСТ-ПОСТАВКА', '7800000001', 'Производство', 'Газобетон'], ['ИП Пример', '', '', '']],
    pp: [[[0, 1, 3, 30, 150000, 5000, 5200, '01.02.25', '05.11.26'], [0, 1, 1, 1, 1, 1, 1, '01.02.25', '01.02.25']], []],
    regions: ['СПб', 'МСК', 'КРД', 'ЕКБ'],
    meta: { dateBase: '2025-01-01', uo: 5, built: '10.12.2026' },
    quotes: { ti: [1, 1], si: [1, 0], rg: [0, 1], dt: [0, 700], p: [390, 400], oi: [5, 4], e: [0, 0], task: ['123', ''], id: [7, 7], fx: ['', 'Пример'] },
    qEmp: ['Снабженец Тестовый'],
  };
  const r = buildImportData(d3, {
    contacts: new Map([['7800000001', { name: 'Отдел продаж', phone: '+7 000 000-00-00', email: null }]]),
    names: new Map([['7800000001', 'Тест-Поставка']]),
  });
  assert.equal(r.products[0].name, 'Газобетон D500 600х300х200');
  assert.equal(r.products[0].category, 'Газобетон');
  assert.equal(r.products[1].name, 'Клей');
  assert.equal(r.suppliers[0].name, 'Тест-Поставка', 'имя карточки главнее имени 1С');
  assert.equal(r.suppliers[0].phone, '+7 000 000-00-00');
  assert.equal(r.suppliers[1].inn, null);
  assert.equal(r.purchases.length, 1, 'дубль товар×поставщик×регион отброшен');
  assert.deepEqual({ ...r.purchases[0] }, { productId: 0, supplierId: 0, region: 'МСК', docs: 3, qty: 30, sum: 150000, avg: 5000, last: 5200, first: '2025-02-01', lastDate: '2026-11-05' });
  assert.equal(r.quotes.length, 1, 'дубль id котировки отброшен');
  assert.deepEqual({ ...r.quotes[0] }, { id: 7, productId: 1, supplierId: 1, supplierText: null, region: 'СПб', date: '2025-01-01', price: 390, cash: true, taskId: 123, employee: 'Снабженец Тестовый' });
  assert.throws(() => buildImportData({ ...d3, meta: {} as never }, { contacts: new Map(), names: new Map() }), /формат архива/);
});

console.log(`✓ assert-match: ${n} проверок`);
