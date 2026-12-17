/**
 * Assert-скрипт формы «Ответить на запрос» (../*.ts, инструкция коллег MONOLITIKA_BUTTON.md): цена менеджера (п. 4),
 * разбор дела задачи и таблиц (п. 3), текст ответа, товары сделки read-merge-write, тело /api/logisti (п. 5.5),
 * порядок шагов отправки и стоп на первой ошибке — на моках, без сети.
 *
 * Запуск: npm run test:logist-answer
 */
import assert from 'node:assert/strict';
import { coefOf, managerPrice, multiplierOf, multipliersFor } from '../managerPrice';
import { itemsFromDescription, normalizePayForm, parseActivityDescription } from '../parse';
import { answerText, rub } from '../text';
import { activityFields, dealChanges, logistiPayload, mergeDealRows, todayNineMsk, validateSend } from '../build';
import { answerFlags, sendBlockedReason } from '../config';
import { runAnswerSteps, StepUnsure, type AnswerDeps } from '../steps';
import type { AnswerMargins, AnswerRowInput, AnswerSendBody } from '../contract';
import type { BxProductRow } from '../../bitrix/format';
import { goodsSimilarity, innOf, matchProduction, nomenclatureOf, normalizeUnit, normSupplier, pickNomenclature, sameGoods, searchQueryOf } from '../match';

let n = 0;
const eq = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
const tests: [string, () => void | Promise<void>][] = [];
const t = (name: string, fn: () => void | Promise<void>) => { tests.push([name, fn]); };

// ── п. 4: цена менеджера ────────────────────────────────────────────────────

t('пример инструкции: 1000 при 1,30 → 1428,57', () => {
  assert.equal(managerPrice(1000, { nal: multiplierOf(1.3), unnal: multiplierOf(1.3) }, 'Безнал'), 1428.57);
  assert.equal(Math.round(multiplierOf(1.3) * 1e6) / 1e6, 1.428571);
});
t('коэффициент: пусто и 1 — «не задано», < 1 — настоящее', () => {
  assert.equal(coefOf(''), null); assert.equal(coefOf(null), null); assert.equal(coefOf('1.00'), null); assert.equal(coefOf(1), null);
  assert.equal(coefOf('1.3'), 1.3); assert.equal(coefOf('1,25'), 1.25); assert.equal(coefOf('0.95'), 0.95); assert.equal(coefOf('0'), 0);
  assert.equal(multiplierOf(null), 1); assert.equal(multiplierOf(2), 1); assert.equal(multiplierOf(2.5), 1); assert.equal(multiplierOf(0), 0.5);
});

const M: AnswerMargins = {
  region: [
    { payment_type: 'cash', region: 'СПб', nal: '1.08', unnal: '1.30' },
    { payment_type: 'nonCash', region: 'СПб', nal: '1.10', unnal: '1.25' },
    { payment_type: 'nonCash', region: 'МСК', nal: '1', unnal: '1' },
  ],
  priceList: [
    { payment_type: 'nonCash', peice_list_bd: 'storage_beton', nal: '1.08', unnal: '1.50', effective_nal: '1.00', effective_unnal: '1.40' },
  ],
  category: [
    { payment_type: 'nonCash', price_list_bd: 'storage_beton', category: 'Бетон П3/П4 и раствор', nal: '0.95', unnal: '' },
  ],
  production: [
    { payment_type: 'nonCash', production: 'СТД СКС ООО', nal: '1.3', unnal: null },
    { payment_type: 'cash', production: 'СТД СКС ООО', nal: '1.1', unnal: '1.2' },
  ],
  priceListIndex: { 'Бетон|СПБ': 'storage_beton' },
};

t('уровни: production → category → priceList → region, nal/unnal независимо', () => {
  // поставщик задан только для nal (Безнал-закупка): nal с production, unnal — дальше по уровням
  const a = multipliersFor(M, { production: 'СТД СКС ООО', category: 'Бетон П3/П4 и раствор', calculator: 'Бетон', region: 'СПБ', purchaseType: 'Безнал' });
  assert.equal(a.from.nal, 'production'); eq(a.nal, 1 / 0.7);
  // unnal: category пустое → priceList effective_unnal 1.40
  assert.equal(a.from.unnal, 'priceList'); eq(a.unnal, 1 / 0.6);
  // без поставщика: nal — category 0.95
  const b = multipliersFor(M, { production: 'Другой', category: 'Бетон П3/П4 и раствор', calculator: 'Бетон', region: 'СПБ', purchaseType: 'Безнал' });
  assert.equal(b.from.nal, 'category'); eq(b.nal, 1 / 1.05);
  // нет калькулятора → только регион (регион «СПб» в справочнике, «СПБ» у логиста)
  const c = multipliersFor(M, { production: null, category: null, calculator: null, region: 'СПБ', purchaseType: 'Безнал' });
  assert.equal(c.from.nal, 'region'); eq(c.nal, 1 / 0.9); eq(c.unnal, 1 / 0.75);
  // payment_type — как закупаем: Нал → cash
  const d = multipliersFor(M, { production: 'СТД СКС ООО', category: null, calculator: null, region: 'СПБ', purchaseType: 'Нал' });
  eq(d.nal, 1 / 0.9); eq(d.unnal, 1 / 0.8);
  // нигде не задано (МСК: 1 и 1) → множитель 1
  const e = multipliersFor(M, { production: null, category: null, calculator: null, region: 'МСК', purchaseType: 'Безнал' });
  assert.deepEqual([e.nal, e.unnal, e.from.nal], [1, 1, null]);
});
t('цена менеджера — по форме ПРОДАЖИ', () => {
  const m = { nal: 1 / 0.9, unnal: 1 / 0.75 };
  assert.equal(managerPrice(900, m, 'Нал'), 1000);
  assert.equal(managerPrice(750, m, 'Безнал'), 1000);
  assert.equal(managerPrice(0, m, 'Нал'), 0);
});

// ── сверка с managerPrice.js коллег (17.12): каждый случай — их результат (посчитан руками по их коду) и прежний наш ──
const P = (o: Partial<Parameters<typeof multipliersFor>[1]> = {}) => ({ production: null, category: null, calculator: null, region: 'СПБ', purchaseType: 'Безнал' as const, ...o });
t('сверка: effective_* пусто → обычные nal/unnal (было: уровень прайса пропускался)', () => {
  const m: AnswerMargins = { ...M, priceList: [{ payment_type: 'nonCash', peice_list_bd: 'storage_beton', nal: '1.20', unnal: '1.20', effective_nal: null, effective_unnal: null }] };
  const r = multipliersFor(m, P({ calculator: 'Бетон' }));
  // их: 1/(2−1,20) = 1,25 → 1000 × 1,25 = 1250.00; прежний наш: регион СПб nal 1,10 → 1111,11
  assert.equal(r.from.nal, 'priceList'); eq(r.nal, 1.25); assert.equal(managerPrice(1000, r, 'Нал'), 1250);
});
t('сверка: регион не найден/не задан → первая строка того же payment_type (было: множитель 1)', () => {
  const r = multipliersFor(M, P({ region: null }));
  // их: regionCandidates[0] = nonCash «СПб» 1,10/1,25 → 1000 → 1111.11 / 1333.33; прежний наш: 1000 / 1000
  assert.equal(managerPrice(1000, r, 'Нал'), 1111.11); assert.equal(managerPrice(1000, r, 'Безнал'), 1333.33);
  assert.equal(multipliersFor(M, P({ region: 'Новосибирск' })).from.unnal, 'region');
});
t('сверка: на уровне — первая подходящая строка, её пустое поле уходит ниже (было: искали строку с заданным)', () => {
  const m: AnswerMargins = { ...M, production: [
    { payment_type: 'nonCash', production: 'Завод', nal: '1', unnal: '1' }, { payment_type: 'nonCash', production: 'Завод', nal: '1.5', unnal: '1.5' }] };
  const r = multipliersFor(m, P({ production: 'Завод' }));
  // их: первая строка «Завод» — 1/1 не задано → регион СПб 1,10 → 1111.11; прежний наш: вторая строка 1,5 → 2000
  assert.equal(r.from.nal, 'region'); assert.equal(managerPrice(1000, r, 'Нал'), 1111.11);
});
t('сверка: поставщик и категория — точное имя (было: без регистра)', () => {
  const r = multipliersFor(M, P({ production: 'стд скс ооо' }));
  // их: «стд скс ооо» ≠ «СТД СКС ООО» → регион 1,10; прежний наш: поставщик 1,3 → 1428,57
  assert.equal(r.from.nal, 'region'); eq(r.nal, 1 / 0.9);
});
t('сверка: коэффициент ≤ 0 — настоящее значение (было: пропускался)', () => {
  const m: AnswerMargins = { ...M, production: [{ payment_type: 'nonCash', production: 'Завод', nal: '0', unnal: '2.5' }] };
  const r = multipliersFor(m, P({ production: 'Завод' }));
  // их: nal 0 → 1/2 = 0,5 → 500.00; unnal 2,5 задан, но 2−2,5 < 0 → множитель 1 (не уходит ниже) → 1000.00
  eq(r.nal, 0.5); eq(r.unnal, 1); assert.equal(r.from.unnal, 'production');
  assert.equal(managerPrice(1000, r, 'Нал'), 500); assert.equal(managerPrice(1000, r, 'Безнал'), 1000);
});
t('сверка: маржа не загрузилась → резервная матрица напрямую, в базу ответов null (было: множитель 1)', () => {
  const r = multipliersFor(null, P({ region: 'МСК' }));
  // их: nonCash/МСК: Нал 0,95, Безнал 1,09 → 950.00 / 1090.00; прежний наш: 1000 / 1000
  assert.equal(r.fallback, true); assert.equal(managerPrice(1000, r, 'Нал'), 950); assert.equal(managerPrice(1000, r, 'Безнал'), 1090);
  // регион неизвестен → СПБ; закупка Нал → cash 1,08 / 1,3
  const c = multipliersFor({ region: [], priceList: [], category: [], production: [{ payment_type: 'cash', production: 'X', nal: '1.5', unnal: '1.5' }], priceListIndex: {} }, P({ region: null, purchaseType: 'Нал', production: 'X' }));
  assert.equal(c.fallback, true); assert.equal(managerPrice(1000, c, 'Нал'), 1080); assert.equal(managerPrice(1000, c, 'Безнал'), 1300);
  assert.deepEqual(logistiPayload(body({ rows: [row({ multipliers: null })] }), ctx).marginMultipliers, [null]);
  assert.equal(validateSend(body({ rows: [row({ multipliers: null })] })), null);
});
t('сверка: округление toFixed(2), форма оплаты не Нал/Безнал — без накрутки', () => {
  // их: (1.005).toFixed(2) = "1.00"; прежний наш round2 → 1.01
  assert.equal(managerPrice(1.005, { nal: 1, unnal: 1 }, 'Нал'), 1);
  assert.equal(managerPrice(1000, { nal: 1.25, unnal: 1.5 }, null), 1000);
});

// ── п. 3: разбор ────────────────────────────────────────────────────────────

t('форма оплаты: «безнал» первым, пусто — Нал', () => {
  assert.equal(normalizePayForm('Безнал'), 'Безнал'); assert.equal(normalizePayForm('безналичный расчёт'), 'Безнал');
  assert.equal(normalizePayForm('Нал'), 'Нал'); assert.equal(normalizePayForm(''), 'Нал'); assert.equal(normalizePayForm(null), 'Нал');
  assert.equal(normalizePayForm('Без нал'), 'Безнал');
});
t('DESCRIPTION дела: BBCode', () => {
  const r = parseActivityDescription('[B]Менеджер:[/B] Ирина\n[B]Форма оплаты:[/B] Безнал\n[B]Цена которую предлагают конкуренты:[/B] 1 200 руб\n[B]Комментарий:[/B] срочно,\nдо пятницы\n[B]Дата:[/B] 12.12');
  assert.deepEqual(r, { paymentForm: 'Безнал', competitorPrice: '1 200 руб', comment: 'срочно,\nдо пятницы' });
});
t('DESCRIPTION дела: HTML старых задач', () => {
  const r = parseActivityDescription('<p><strong>Форма оплаты:</strong> Нал<br><strong>Цена которую предлагают конкуренты:</strong> -<br><strong>Комментарий:</strong> звонить&nbsp;после 12</p>');
  assert.deepEqual(r, { paymentForm: 'Нал', competitorPrice: null, comment: 'звонить после 12' });
  assert.equal(parseActivityDescription('').paymentForm, 'Нал');
});
t('товары: BB-таблица описания (готовый разбор окна)', () => {
  const d = `[B]Продукция из товаров:[/B]
[TABLE][TR][TD][B]Товар[/B][/TD][TD][B]Кол-во[/B][/TD][TD][B]Наша цена[/B][/TD][TD][B]Сумма[/B][/TD][/TR][TR][TD]Газобетон D400[/TD][TD]10 шт[/TD][TD]1 000 руб[/TD][TD]10 000 руб[/TD][/TR][/TABLE]
[B]Доставка и услуги:[/B]
[TABLE][TR][TD]Наименование[/TD][TD]Кол-во[/TD][TD]Цена[/TD][/TR][TR][TD]Доставка[/TD][TD]1 рейс[/TD][TD]5000[/TD][/TR][/TABLE]`;
  assert.deepEqual(itemsFromDescription(d), [{ name: 'Газобетон D400', qty: 10, unit: 'шт', price: 1000, productId: null }]);
});
t('товары: HTML-таблица старых задач', () => {
  const T = 'table'; // не литералом: lint:responsive ищет тег в исходниках UI
  const d = `<p>Товары:</p><${T}><tr><th>Товар</th><th>Кол-во</th><th>Наша цена</th></tr><tr><td>Кирпич М150</td><td>1 000 шт</td><td>25,50 руб</td></tr><tr><td> </td><td></td><td></td></tr></${T}>`;
  assert.deepEqual(itemsFromDescription(d), [{ name: 'Кирпич М150', qty: 1000, unit: 'шт', price: 25.5, productId: null }]);
  assert.deepEqual(itemsFromDescription('[B]Комментарий:[/B] нет таблицы'), []);
});

// ── текст ───────────────────────────────────────────────────────────────────

t('текст ответа — как в инструкции', () => {
  assert.equal(rub(14285.7), '14 285,7');
  const s = answerText({ rows: [{ name: 'Газобетон D400', qty: 10, unit: 'шт', managerPrice: 1428.57, production: 'Поставщик' }], logist: 'Иван Иванов', paymentForm: 'Безнал', comment: '' });
  assert.equal(s, 'Из сервиса "Ответы" 💜\n\nГазобетон D400 10 шт по 1 428,57 руб. (14 285,7 руб.)  Поставщик\nОбщая сумма: 14 285,7 руб.\nЛогист: Иван Иванов\nФорма оплаты: Безнал\nДоп. информация:\nНет');
});

// ── п. 5 ────────────────────────────────────────────────────────────────────

const row = (o: Partial<AnswerRowInput> = {}): AnswerRowInput => ({
  sourceName: 'Газоблок', name: 'Газобетон D400', bitrixId: '555', production: 'Поставщик', unit: 'шт', qty: 10,
  purchasePrice: 1000, purchaseType: 'Безнал', managerPrice: 1428.57, multipliers: { nal: 1.25, unnal: 1 / 0.7 }, characteristic: '', skipCalculator: false, ...o,
});
const body = (o: Partial<AnswerSendBody> = {}): AnswerSendBody => ({ rows: [row()], paymentForm: 'Безнал', comment: '', region: 'СПБ', ...o });

t('товары сделки: строке своей позиции запроса меняется ТОЛЬКО цена, товар/кол-во/налог как были; нет в сделке — добавляется', () => {
  const existing: BxProductRow[] = [
    { ID: 1, PRODUCT_ID: 555, PRODUCT_NAME: 'Газобетон старое имя', PRICE: 900, QUANTITY: 10, TAX_RATE: 20, TAX_INCLUDED: 'Y' },
    { ID: 2, PRODUCT_ID: 0, PRODUCT_NAME: 'Доставка', PRICE: 5000, QUANTITY: 1, MEASURE_NAME: 'рейс' },
    { ID: 3, PRODUCT_ID: 0, PRODUCT_NAME: 'газоблок', PRICE: 1, QUANTITY: 1 },
  ];
  const m = mergeDealRows(existing, [row(), row({ name: 'Клей', bitrixId: null, sourceName: null, qty: null, managerPrice: 300, unit: 'мешок' })]);
  // «газоблок» (позиция запроса) остаётся «газоблоком» с ID 0 и кол-вом 1 — только цена 1428.57; порядок строк сделки прежний
  assert.deepEqual(m.rows.map(r => r.PRODUCT_NAME), ['Газобетон старое имя', 'Доставка', 'газоблок', 'Клей']);
  assert.deepEqual(m.rows[2], { PRODUCT_ID: 0, PRODUCT_NAME: 'газоблок', PRICE: 1428.57, QUANTITY: 1 });
  assert.deepEqual(m.rows[0], { PRODUCT_ID: 555, PRODUCT_NAME: 'Газобетон старое имя', PRICE: 900, QUANTITY: 10, TAX_RATE: 20, TAX_INCLUDED: 'Y' });
  assert.deepEqual([m.rows[3].PRODUCT_ID, m.rows[3].PRICE, m.rows[3].QUANTITY, m.rows[3].MEASURE_NAME], [0, 300, 1, 'мешок']);
  assert.deepEqual([m.kept, m.priced, m.added], [2, 1, 1]);
  assert.deepEqual(m.changes.map(c => [c.kind, c.before?.name ?? null, c.after?.name ?? null]), [
    ['price', 'газоблок', 'Газобетон D400'], ['add', null, 'Клей'],
    ['keep', 'Газобетон старое имя', null], ['keep', 'Доставка', null]]);
  // без позиции запроса — по ID товара; название, кол-во, налог сделки — свои, цена — новая, CUSTOMIZED (каталожный товар)
  const k = mergeDealRows([{ ID: 1, PRODUCT_ID: 555, PRODUCT_NAME: 'Газобетон  d400', PRICE: 1, QUANTITY: 3, TAX_RATE: 20, DISCOUNT_SUM: 5 }], [row({ sourceName: null, qty: 99 })]);
  assert.deepEqual(k.rows, [{ PRODUCT_ID: 555, PRODUCT_NAME: 'Газобетон  d400', PRICE: 1428.57, QUANTITY: 3, TAX_RATE: 20, CUSTOMIZED: 'Y' }]);
});
t('дело менеджеру: контакт → компания → нет дела', () => {
  assert.equal(todayNineMsk(new Date('2026-12-17T20:00:00Z')), '2026-12-17T09:00:00+03:00'); // 23:00 МСК — ещё 17-е
  const a = activityFields(67890, { ASSIGNED_BY_ID: '7', CONTACT_ID: '11', COMPANY_ID: '0' }, 'txt', new Date('2026-12-17T06:00:00Z'))!;
  assert.deepEqual(a.COMMUNICATIONS, [{ ENTITY_ID: 11, ENTITY_TYPE: 'CONTACT', VALUE: 'example@example.com' }]);
  assert.deepEqual([a.OWNER_ID, a.OWNER_TYPE_ID, a.TYPE_ID, a.SUBJECT, a.RESPONSIBLE_ID, a.START_TIME], [67890, 2, 2, 'Связаться с клиентом', 7, '2026-12-17T09:00:00+03:00']);
  assert.deepEqual(activityFields(1, { CONTACT_ID: null, COMPANY_ID: '5' }, 'x')!.COMMUNICATIONS, [{ ENTITY_ID: 5, ENTITY_TYPE: 'COMPANY', VALUE: 'example@example.com' }]);
  assert.equal(activityFields(1, { CONTACT_ID: '0', COMPANY_ID: '' }, 'x'), null);
});
t('МСК-дата для «сегодня» после 21:00 UTC', () => {
  assert.equal(todayNineMsk(new Date('2026-12-17T21:30:00Z')), '2026-12-18T09:00:00+03:00');
});

const ctx = { taskId: 12345, dealId: 67890, taskStatus: '2', taskCreatedAt: '2026-12-17T09:00:00+03:00', responsible: { id: '100', name: 'Иван Иванов' }, creator: { id: '200', name: 'Пётр Петров' }, senderName: 'Иван Иванов', taskProducts: ['Газоблок'], now: new Date('2026-12-17T10:00:00Z') };

t('/api/logisti: порядок полей строки и параллельные массивы', () => {
  const p = logistiPayload(body(), ctx);
  assert.deepEqual(p.rows, [['2026-12-17', '12345', 'Иван Иванов', '555', 'Газобетон D400', 'Поставщик', '1000', '1428.57', 'Безнал', 'Безнал', '', 'шт']]);
  assert.deepEqual(p.marginMultipliers, [{ nal: 1.25, unnal: 1.428571 }]);
  assert.deepEqual(p.skipCalculatorFlags, [false]);
  assert.equal(p.rows.length, p.marginMultipliers.length);
  assert.deepEqual(p.allNamesMappings, [{ was: 'Газоблок', became: 'Газобетон D400' }]);
  assert.deepEqual([p.newItemsRows, p.newItemsMarginMultipliers, p.newItemsMappings], [[], [], []]);
  assert.deepEqual(p.analyticsPayload, {
    task_id: 12345, deal_id: 67890, task_status: '2', task_created_at: '2026-12-17T09:00:00+03:00',
    responsible_id: 100, responsible_name: 'Иван Иванов', creator_id: 200, creator_name: 'Пётр Петров',
    region: 'СПБ', payment_method: 'Безнал', task_products: ['Газоблок'], productions: ['Поставщик'],
    items_total_count: 1, items_selected_count: 1, total_sum: 14285.7, avg_price: 1428.57, min_price: 1428.57, max_price: 1428.57,
  });
});
t('проверка тела', () => {
  assert.equal(validateSend(body()), null);
  assert.match(validateSend(body({ rows: [] }))!, /ни одной строки/);
  assert.match(validateSend(body({ rows: [row({ purchasePrice: 0 })] }))!, /больше 0/);
  assert.match(validateSend(body({ rows: [row({ production: ' ' })] }))!, /поставщик/);
  assert.match(validateSend(body({ region: 'ЕКБ' }))!, /регион/);
  assert.equal(validateSend(body({ rows: [row({ qty: null })] })), null); // количество форма не проверяет
});
t('флаги: по умолчанию выключено; dry-run в dev; белые списки', () => {
  const f0 = answerFlags({});
  assert.equal(f0.form, false); assert.equal(f0.dryRun, true); assert.equal(f0.repeatSec, 600);
  assert.equal(answerFlags({ NODE_ENV: 'production' }).dryRun, false);
  assert.equal(answerFlags({ LOGIST_ANSWER_DRY_RUN: '0' }).dryRun, false);
  const f = answerFlags({ LOGIST_ANSWER_FORM: '1', LOGIST_ANSWER_API_URL: 'https://svc.example/', LOGIST_ANSWER_ONLY_DEALS: '67890' });
  assert.equal(f.apiUrl, 'https://svc.example');
  assert.equal(sendBlockedReason(f, 1, 67890), null);
  assert.match(sendBlockedReason(f, 1, 5)!, /ONLY_DEALS/);
  assert.match(sendBlockedReason(answerFlags({ LOGIST_ANSWER_FORM: '1' }), 1, 2)!, /LOGIST_ANSWER_API_URL/);
  assert.match(sendBlockedReason(answerFlags({ LOGIST_ANSWER_FORM: '1', LOGIST_ANSWER_API_URL: 'https://x', LOGIST_ANSWER_ONLY_TASKS: '7' }), 1, 2)!, /ONLY_TASKS/);
});

// ── шаги на моках ───────────────────────────────────────────────────────────

function mocks(over: Partial<AnswerDeps> = {}) {
  const log: string[] = [];
  const deps: AnswerDeps = {
    taskComment: async () => { log.push('task'); return 'user'; },
    dealComment: async () => { log.push('deal'); return 'user'; },
    readDealRows: async () => { log.push('read'); return [{ ID: 9, PRODUCT_ID: 0, PRODUCT_NAME: 'Второй товар', PRICE: 50, QUANTITY: 2 }]; },
    backupDealRows: async b => { log.push(`backup:${b.before.length}`); return 'db:1'; },
    writeDealRows: async (_d, rows) => { log.push(`write:${rows.length}`); return 'user'; },
    getDeal: async () => { log.push('getDeal'); return { ASSIGNED_BY_ID: '7', CONTACT_ID: '11' }; },
    addActivity: async () => { log.push('activity'); return 'user'; },
    postLogisti: async () => { log.push('logisti'); },
    ...over,
  };
  return { log, deps };
}
const input = { taskId: 12345, dealId: 67890, text: 'txt', body: body(), author: { id: '100', name: 'Иван Иванов' }, logisti: ctx };

t('шаги: порядок п. 5, второй товар сделки остаётся', async () => {
  const { log, deps } = mocks();
  const r = await runAnswerSteps(input, deps);
  assert.deepEqual(log, ['task', 'deal', 'read', 'backup:1', 'write:2', 'getDeal', 'activity', 'logisti']);
  assert.match(r.steps[2].detail!, /сохранены \(db:1\)/);
  assert.ok(r.steps.every(s => s.status === 'ok')); assert.equal(r.viaWebhook, false);
});
t('стоп на первой ошибке: остальные not_run', async () => {
  const { log, deps } = mocks({ dealComment: async () => { throw new Error('Битрикс crm.timeline.comment.add: ACCESS_DENIED'); } });
  const r = await runAnswerSteps(input, deps);
  assert.deepEqual(log, ['task']);
  assert.deepEqual(r.steps.map(s => s.status), ['ok', 'error', 'not_run', 'not_run', 'not_run']);
  assert.match(r.steps[1].detail!, /ACCESS_DENIED/);
});
t('товары сделки не прочитались — НЕ пишем, дальше не идём', async () => {
  const { log, deps } = mocks({ readDealRows: async () => { throw new Error('timeout'); } });
  const r = await runAnswerSteps(input, deps);
  assert.ok(!log.some(x => x.startsWith('write')));
  assert.equal(r.steps[2].status, 'error'); assert.match(r.steps[2].detail!, /не прочитались/);
  assert.deepEqual(r.steps.slice(3).map(s => s.status), ['not_run', 'not_run']);
});
t('таймаут — unsure, без повтора', async () => {
  let calls = 0;
  const { deps } = mocks({ postLogisti: async () => { calls++; throw new StepUnsure('Сервис ответов не ответил'); } });
  const r = await runAnswerSteps(input, deps);
  assert.equal(calls, 1); assert.equal(r.steps[4].status, 'unsure'); assert.match(r.steps[4].detail!, /мог пройти/);
});
t('нет контакта и компании — дело пропущено, база ответов всё равно', async () => {
  const { log, deps } = mocks({ getDeal: async () => ({ ASSIGNED_BY_ID: '7' }) });
  const r = await runAnswerSteps(input, deps);
  assert.equal(r.steps[3].status, 'skipped'); assert.equal(r.steps[4].status, 'ok'); assert.ok(!log.includes('activity'));
});
t('вебхук без токена — viaWebhook', async () => {
  const { deps } = mocks({ taskComment: async () => 'webhook' });
  const r = await runAnswerSteps(input, deps);
  assert.equal(r.viaWebhook, true); assert.match(r.steps[0].detail!, /подписью/);
});

t('журнал «до» не записался — товары сделки не пишем', async () => {
  const { log, deps } = mocks({ backupDealRows: async () => { throw new Error('не сохранились прежние товары сделки (журнал «до»)'); } });
  const r = await runAnswerSteps(input, deps);
  assert.ok(!log.some(x => x.startsWith('write'))); assert.equal(r.steps[2].status, 'error'); assert.match(r.steps[2].detail!, /журнал/);
});
t('номенклатура ответа с другим названием — строка сделки пишется с прежним товаром, без подтверждений', async () => {
  const a = mocks({ readDealRows: async () => [{ ID: 9, PRODUCT_ID: 0, PRODUCT_NAME: 'Газоблок', PRICE: 50, QUANTITY: 2 }] });
  const r = await runAnswerSteps(input, a.deps);
  assert.equal(r.steps[2].status, 'ok'); assert.ok(a.log.includes('write:1')); assert.match(r.steps[2].detail!, /товары сделки не менялись/);
});

// ── задача 188861 (17.12): «ПБ 42 15 8» подставилось как «ПБ 82 15 8» и заменило строки сделки ──
const PB = () => ['Плита перекрытия ЖБИ ПБ 82 15 8', 'Плита перекрытия ЖБИ 2,2 ПБ 45 10 8', 'Плита перекрытия ЖБИ 2,2 ПБ 48 12 8', 'Плита перекрытия ЖБИ ПБ 2,2 - 45 12 8']
  .map((n, i) => nom(String(4547 + i), n, 'шт'));
t('188861: ни одна похожая плита не подставляется сама — только варианты', () => {
  for (const q of ['Плита перекрытия ЖБИ 2,2 ПБ 42 15 8', 'Плита перекрытия ЖБИ 2,2 ПБ 45 15 8', 'Плита перекрытия ЖБИ 2,2 ПБ 37 15 8',
    'Плита перекрытия ЖБИ 2,2 ПБ 24 10 8', 'Плита перекрытия ЖБИ 2,2 ПБ 20 10 8']) {
    const r = pickNomenclature(q, PB());
    assert.equal(r.pick, null, q); assert.ok(r.alternatives.length > 0, q);
  }
  // точная — подставляется (и с другим написанием: регистр, пробелы, «2.2»)
  assert.equal(pickNomenclature('плита перекрытия жби 2.2 пб 45  10 8', PB()).pick?.name, 'Плита перекрытия ЖБИ 2,2 ПБ 45 10 8');
});
t('188861: разные числа размеров режут похожесть, а не «3 общих слова из 5»', () => {
  assert.ok(goodsSimilarity('ПБ 42 15 8', 'ПБ 82 15 8') < 0.25);
  assert.ok(goodsSimilarity('ПБ 42 15 8', 'ПБ 42 15 8 усиленная') > 0.5);
  assert.equal(sameGoods('Плита ПБ 42 15 8', 'Плита ПБ 82 15 8'), false);
});
t('188861: строка сделки «ПБ 42 15 8» остаётся ПБ 42, даже если логист выбрал «ПБ 82 15 8» — меняется только цена', () => {
  const ex: BxProductRow[] = [{ ID: 1, PRODUCT_ID: 0, PRODUCT_NAME: 'Плита перекрытия ЖБИ 2,2 ПБ 42 15 8', PRICE: 0, QUANTITY: 5, MEASURE_CODE: 796 },
    { ID: 2, PRODUCT_ID: 0, PRODUCT_NAME: 'Плита перекрытия ЖБИ 2,2 ПБ 45 15 8', PRICE: 0, QUANTITY: 1 }];
  const m = mergeDealRows(ex, [row({ sourceName: 'Плита перекрытия ЖБИ 2,2 ПБ 42 15 8', name: 'Плита перекрытия ЖБИ ПБ 82 15 8', bitrixId: '4547', qty: 7, managerPrice: 12000 })]);
  assert.deepEqual(m.rows, [{ PRODUCT_ID: 0, PRODUCT_NAME: 'Плита перекрытия ЖБИ 2,2 ПБ 42 15 8', PRICE: 12000, QUANTITY: 5, MEASURE_CODE: 796 },
    { PRODUCT_ID: 0, PRODUCT_NAME: 'Плита перекрытия ЖБИ 2,2 ПБ 45 15 8', PRICE: 0, QUANTITY: 1 }]);
  assert.deepEqual(m.changes.map(c => c.kind), ['price', 'keep']);
});

// ── автоподстановки (правка 17.12, задача 188814) ──
const nom = (bitrix_id: string, name: string, measure: string | null = 'м3') => ({ bitrix_id, name, category: 'Газобетон', measure });
t('поиск: латинская x в размерах → кириллическая х', () => {
  assert.equal(searchQueryOf('Газобетон Istkult D400 400x250x600 мм'), 'Газобетон Istkult D400 400х250х600 мм');
  assert.equal(searchQueryOf('Блок 600 X 300'), 'Блок 600х300');
});
t('номенклатура: точное название — подставляется (латинская x = кириллическая х, «мм»)', () => {
  const r = pickNomenclature('Газобетон Istkult D400 400x250x600 мм', [nom('1', 'Газобетон Istkult D500 400х250х600 мм'), nom('95772', 'Газобетон Istkult D400 400х250х600 мм')]);
  assert.deepEqual([r.pick?.bitrix_id, r.by], ['95772', 'name']);
  assert.equal(pickNomenclature('Газобетон Istkult D400 400x250x600', [nom('95772', 'Газобетон Istkult D400 400х250х600 мм')]).pick?.bitrix_id, '95772');
});
t('номенклатура: PRODUCT_ID товара сделки главнее названия', () => {
  const r = pickNomenclature('Газобетон Istkult D400 400x250x600', [nom('95772', 'Газобетон Istkult D400 400х250х600 мм'), nom('777', 'Совсем другое')], 777);
  assert.deepEqual([r.pick?.bitrix_id, r.by], ['777', 'product_id']);
});
t('номенклатура: похожие без точной — НЕ подставляются, только варианты', () => {
  const r = pickNomenclature('Газобетон D400 600х300х250', [nom('1', 'Газобетон Istkult D400 600х300х250 мм'), nom('2', 'Газобетон Bonolit D400 600х300х250 мм')]);
  assert.equal(r.pick, null); assert.equal(r.alternatives.length, 2);
  // две точные с разными ID — тоже не угадываем
  assert.equal(pickNomenclature('Блок', [nom('1', 'Блок'), nom('2', 'блок')]).pick, null);
});
t('номенклатура: ничего похожего — пусто и без вариантов', () => {
  assert.deepEqual(pickNomenclature('Кирпич облицовочный красный', [nom('1', 'Газобетон Istkult D400')]), { pick: null, by: null, alternatives: [] });
});
t('нечёткий ответ поиска (label/bitrixId) читается так же', () => {
  assert.deepEqual(nomenclatureOf({ value: 'X', label: 'Газобетон', bitrixId: 95772, measure: 'м3', category: 'Газобетон' }),
    { bitrix_id: '95772', name: 'Газобетон', category: 'Газобетон', measure: 'м3' });
  assert.equal(nomenclatureOf({ bitrix_id: '5', name: 'Блок', category: null, measure: 'шт' }).name, 'Блок');
});
t('единица: из запроса и синонимы → справочник', () => {
  const units = ['кг', 'тн', 'м', 'м2', 'пог. м', 'шт', 'м3', 'лист'];
  assert.equal(normalizeUnit('м3', units), 'м3'); assert.equal(normalizeUnit('м³', units), 'м3');
  assert.equal(normalizeUnit('куб.м', units), 'м3'); assert.equal(normalizeUnit('шт.', units), 'шт');
  assert.equal(normalizeUnit('ед.', units), null); assert.equal(normalizeUnit('', units), null);
});
const prods = [
  { production: 'Исткульт, Егорьевск', inn: null, kpp: null }, { production: 'Исткульт, Можайск', inn: null, kpp: null },
  { production: 'Куби Блок Егорьевский', inn: '3328019713', kpp: null }, { production: 'Бонолит', inn: null, kpp: null },
];
t('поставщик: ИНН, нормализованное название, неоднозначность → поиск', () => {
  assert.equal(normSupplier('ООО «Бонолит»'), 'бонолит');
  assert.equal(innOf('Куби, ИНН 3328019713'), '3328019713');
  assert.equal(matchProduction('Совсем иначе', '3328019713', prods).production, 'Куби Блок Егорьевский');
  assert.equal(matchProduction('ООО "Бонолит"', null, prods).production, 'Бонолит');
  const m = matchProduction('Исткульт Виктор', null, prods);
  assert.equal(m.production, null); assert.equal(m.query, 'исткульт');
  assert.deepEqual(matchProduction('Неизвестный завод', null, prods), { production: null, query: 'неизвестный завод' });
});

for (const [name, fn] of tests) {
  try { await fn(); n++; } catch (e) { console.error(`✗ ${name}`); throw e; }
}
console.log(`✓ logist answer: ${n} проверок`);
