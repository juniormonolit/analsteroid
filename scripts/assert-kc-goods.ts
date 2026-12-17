/**
 * «Товары КЦ в сделке» (миграция 325): правило совпадения classifyKcGoods + обвязка метрики.
 * Запуск: npm run test:kc-goods
 */
import {
  buildKcGoodsIndex, classifyKcGoods, nameMatchesPattern, patternKeywords, kcGoodsParts,
  kcGoodsDrillBaseMetricId, isKcGoodsMetric, kcGoodsMatchSql, positionsWord, shortMoney,
  type KcGoodsMapRow,
} from '../lib/reports/kcGoods.ts';
import { resolveFilterClause } from '../lib/metrics/sqlGen.ts';

let failures = 0;
let passed = 0;
function check(cond: boolean, label: string) {
  if (cond) { passed++; return; }
  failures++;
  console.error('FAIL:', label);
}

// Категории КЦ: 10 — Щебень…, 20 — Минвата, 21 — ЭППС, 30 — Вывоз мусора (услуга), 40 — без строк соответствия.
// Группы позиций: 1 — Щебень, 2 — Песок, 181 — Перевозка, 5 — Теплоизоляция и утеплитель, 6 — Вывоз.
const map: KcGoodsMapRow[] = [
  { productGroupId: '10', headGroupId: '1', namePattern: null },
  { productGroupId: '20', headGroupId: '5', namePattern: 'вата|минплит|rockwool' },
  { productGroupId: '21', headGroupId: '5', namePattern: 'эппс | XPS|пеноплэкс' },
  { productGroupId: '30', headGroupId: '6', namePattern: null },
  { productGroupId: '30', headGroupId: '181', namePattern: null },   // категория-услуга: перевозка — её товар
];
const idx = buildKcGoodsIndex(map);

const sheben = { name: 'Щебень гранитный 20-40', head_group_id: 1, head_group_name: 'Щебень', sum: '150000' };
const sheben2 = { name: 'Щебень гравийный 5-20', head_group_id: '1', head_group_name: 'Щебень', price: 2000, quantity: 81 };
const pesok = { name: 'Песок карьерный', head_group_id: 2, head_group_name: 'Песок', sum: 50000 };
const dostavka = { name: 'Доставка самосвалом', head_group_id: 181, head_group_name: 'Перевозка', sum: 30000 };
const vata = { name: 'Минвата ROCKWOOL Лайт Баттс', head_group_id: 5, head_group_name: 'Теплоизоляция и утеплитель', sum: 40000 };
const eppsLine = { name: 'Пеноплэкс Комфорт 50 мм', head_group_id: 5, head_group_name: 'Теплоизоляция и утеплитель', sum: 20000 };
const vyvoz = { name: 'Вывоз мусора контейнер 8 м3', head_group_id: 6, head_group_name: 'Вывоз', sum: 9000 };

// 1. Совпадение: две позиции категории, сумма — sum, иначе price × quantity.
{
  const r = classifyKcGoods(idx, 10, [sheben, sheben2, dostavka]);
  check(r.status === 'match', 'щебень: есть');
  check(r.matchedCount === 2, 'щебень: 2 позиции');
  check(r.matchedSum === 150000 + 162000, `щебень: сумма 312 000 (получили ${r.matchedSum})`);
  check(positionsWord(r.matchedCount) === '2 позиции' && shortMoney(r.matchedSum) === '312 тыс.', 'щебень: «2 позиции, 312 тыс.»');
}
// 2. Несовпадение: в сделке «Щебень…» только песок и перевозка.
{
  const r = classifyKcGoods(idx, 10, [pesok, dostavka]);
  check(r.status === 'mismatch', 'щебень без щебня: нет');
  check(r.otherGroups.join(', ') === 'Песок, Перевозка', `группы сделки: «${r.otherGroups.join(', ')}»`);
  check(!r.categoryUnmapped, 'категория сопоставлена');
}
// 3. Товаров нет — отдельно, не расхождение (и не-массив products — тоже пусто).
check(classifyKcGoods(idx, 10, []).status === 'no_products', 'пустой products: товаров нет');
check(classifyKcGoods(idx, 10, null).status === 'no_products', 'products null: товаров нет');
check(classifyKcGoods(idx, 10, { a: 1 }).status === 'no_products', 'products не массив: товаров нет');
// 4. Услуги: у обычной категории перевозка — не товар категории; у категории-услуги — товар.
check(classifyKcGoods(idx, 10, [dostavka]).status === 'mismatch', 'щебень: одна перевозка — нет');
check(classifyKcGoods(idx, 30, [dostavka]).status === 'match', 'вывоз мусора: перевозка — есть');
check(classifyKcGoods(idx, 30, [vyvoz]).status === 'match', 'вывоз мусора: вывоз — есть');
// 5. name_pattern: одна группа «Теплоизоляция…» на минвату и ЭППС.
check(classifyKcGoods(idx, 20, [vata]).status === 'match', 'минвата: Rockwool — есть (регистр не важен)');
check(classifyKcGoods(idx, 20, [eppsLine]).status === 'mismatch', 'минвата: пеноплэкс — нет');
check(classifyKcGoods(idx, 21, [eppsLine]).status === 'match', 'ЭППС: пеноплэкс — есть');
check(classifyKcGoods(idx, 21, [vata]).status === 'mismatch', 'ЭППС: минвата — нет');
check(classifyKcGoods(idx, 21, [{ ...eppsLine, name: 'Плита XPS 30' }]).status === 'match', 'ЭППС: «XPS» с пробелом в шаблоне');
check(nameMatchesPattern('что угодно', null) && nameMatchesPattern('что угодно', ' | '), 'пустой шаблон — любое название');
check(patternKeywords(' А | |б ').join(',') === 'а,б', 'ключевые слова: нижний регистр, без пустых');
// 6. Нет категории / категория без соответствий.
{
  const r = classifyKcGoods(idx, null, [sheben]);
  check(r.status === 'no_category', 'без КЦ-категории: no_category');
  const u = classifyKcGoods(idx, 40, [sheben]);
  check(u.status === 'mismatch' && u.categoryUnmapped, 'категория без строк соответствия: нет + «не сопоставлена»');
}
// 7. Позиция без группы — не товар категории; группа «без группы» в подписи.
{
  const r = classifyKcGoods(idx, 10, [{ name: 'Щебень (текстом)', head_group_id: null }]);
  check(r.status === 'mismatch' && r.otherGroups[0] === 'без группы', 'позиция без группы: нет');
}

check(shortMoney(111_234_567_890) === '111 млрд', `мусорная сумма: «${shortMoney(111_234_567_890)}»`);

// ── Обвязка метрики ──
check(JSON.stringify(kcGoodsParts('primary_kc_goods_pct')) === JSON.stringify({
  match: 'primary_kc_goods_match_count', base: 'primary_kc_goods_base_count', empty: 'primary_kc_goods_empty_count' }), 'части перв.');
check(kcGoodsParts('kc_goods_pct')?.base === 'kc_goods_base_count', 'части «все»');
check(kcGoodsParts('primary_deals_count') === null, 'чужая метрика — без частей');
check(kcGoodsDrillBaseMetricId('repeat_kc_goods_pct') === 'repeat_deals_created_count', 'разбивка повт. → сделки (повт.) по созданию');
check(kcGoodsDrillBaseMetricId('kc_goods_match_count') === 'deals_created_count', 'разбивка все → сделки (все) по созданию');
check(kcGoodsDrillBaseMetricId('sales_count') === null && !isKcGoodsMetric('sales_count'), 'чужая метрика — без подмены');
{
  const sql = resolveFilterClause({ field: '_kc_goods_match', op: 'eq', value: '' }, 'd');
  check(sql === kcGoodsMatchSql('d'), 'виртуальное поле _kc_goods_match → kcGoodsMatchSql');
  check(sql.includes('public.kc_goods_map') && sql.includes('d.product_group_id') && !sql.includes('::bigint'),
    'SQL: таблица соответствий, категория сделки, без рискованного каста');
  check(sql.includes("string_to_array(lower(_km.name_pattern), '|')") && sql.includes('strpos('), 'SQL: уточнение — подстрокой, как nameMatchesPattern');
}

console.log(`kc-goods: ${passed} ok, ${failures} fail`);
if (failures) process.exit(1);
