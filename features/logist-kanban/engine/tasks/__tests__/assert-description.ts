/**
 * Assert-скрипт: разбор описания задачи-запроса логисту (../description.ts) — поля, BB-таблицы, позиции товаров.
 * Описания — реальные задачи прода (tasks.task.get, только чтение, 10.12): 186766 (одна позиция, баг склейки),
 * 186748 (строчные теги, ячейки с переносами, цена конкурента числом), 186747 (две таблицы: товары + «Доставка и
 * услуги»). Менеджеры и адреса обезличены, разметка и цифры — как в Битриксе.
 *
 * Запуск: npm run test:logist-description
 */
import assert from 'node:assert/strict';
import { competitorSummary, descriptionText, logistBrief, parseMoney, parseQty, parseTaskDescription, productRows, setCompetitorPrices } from '../description';

let n = 0;
const t = (name: string, fn: () => void) => { try { fn(); n++; } catch (e) { console.error(`✗ ${name}`); throw e; } };

const D186766 = `[B]Менеджер:[/B] [URL=https://td.example.ru/company/personal/user/1/]Ирина Тестова[/URL]
[B]Населенный пункт:[/B] 100000, Московская обл, г Тестовск
[B]Для каких целей:[/B] -
[B]Форма оплаты:[/B] Нал
[B]Дата поставки материала:[/B] 12.12.2026

[B]Продукция из товаров:[/B]
[TABLE][TR][TD][B]Товар[/B][/TD][TD][B]Кол-во[/B][/TD][TD][B]Наша цена[/B][/TD][TD][B]Сумма[/B][/TD][TD][B]Цена конкурента[/B][/TD][/TR][TR][TD]Бой кирпича фр. 20-40[/TD][TD]200 м3[/TD][TD]100 руб[/TD][TD]20 000.00 руб[/TD][TD]не указана[/TD][/TR][/TABLE]

[B]Комментарий:[/B] на отсыпку дороги нужна мелкая/ средняя фракция

[B]Общая сумма по всем товарам:[/B] 20 000.00 руб
[B]Общая сумма по сделке:[/B] 20 000.00 руб`;

const D186748 = `[b]Менеджер:[/b] [url=https://td.example.ru/company/personal/user/2/]Анна Тестова[/url]
[b]Населенный пункт:[/b] 100001, Ленинградская обл, гп Тестово
[b]Для каких целей:[/b] -
[b]Форма оплаты:[/b] Нал

[b]Продукция из товаров:[/b]

[table]
[tr][td][b]Товар[/b]
[/td][td][b]Кол-во[/b]
[/td][td][b]Наша цена[/b]
[/td][td][b]Сумма[/b]
[/td][td][b]Цена конкурента[/b]
[/td][/tr][tr][td]Ветро-влагозащита Изоспан A 110 г/м2 35 м2
[/td][td]1 рул
[/td][td]3778 руб
[/td][td]3 778.00 руб
[/td][td]2400
[/td][/tr][tr][td]Ветро-влагозащита Изоспан AQ Proff 150 г/м2 70 м2
[/td][td]1 рул
[/td][td]7100 руб
[/td][td]7 100.00 руб
[/td][td]4000
[/td][/tr][tr][td]Пароизоляция Изоспан В 70 г/м2 70 м2
[/td][td]1 рул
[/td][td]1980 руб
[/td][td]1 980.00 руб
[/td][td]1900
[/td][/tr][tr][td]Пароизоляция Изоспан FB 132 г/м2 35 м2
[/td][td]3 рул
[/td][td]2498 руб
[/td][td]7 494.00 руб
[/td][td]2000
[/td][/tr][tr][td]Лента клейкая Изоспан ML proff односторонняя акриловая 50 мм х 25 м
[/td][td]1 шт
[/td][td]1520 руб
[/td][td]1 520.00 руб
[/td][td]900
[/td][/tr]
[/table]
[b]Комментарий:[/b] Можем предложить аналог дешевле???

[b]Общая сумма по всем товарам:[/b] 21 872.00 руб
[b]Общая сумма по сделке:[/b] 66 071.00 руб`;

const D186747 = `[B]Менеджер:[/B] [URL=https://td.example.ru/company/personal/user/3/]Олег Тестов[/URL]
[B]Населенный пункт:[/B] 100002, Московская обл, г Тестовск
[B]Дата поставки материала:[/B] 16.12.2026

[B]Продукция из товаров:[/B]
[TABLE][TR][TD][B]Товар[/B][/TD][TD][B]Кол-во[/B][/TD][TD][B]Наша цена[/B][/TD][TD][B]Сумма[/B][/TD][TD][B]Цена конкурента[/B][/TD][/TR][TR][TD]Кольцо стеновое ЖБИ КС 10-9 d=1000 мм h=900 мм[/TD][TD]3 шт[/TD][TD]0 руб[/TD][TD]0.00 руб[/TD][TD]0 руб[/TD][/TR][TR][TD]Кольцо стеновое ЖБИ КС 7-9 d=700 мм h=900 мм[/TD][TD]2 шт[/TD][TD]0 руб[/TD][TD]0.00 руб[/TD][TD]0 руб[/TD][/TR][/TABLE]

[B]Доставка и услуги:[/B]
[TABLE][TR][TD][B]Наименование[/B][/TD][TD][B]Кол-во[/B][/TD][TD][B]Цена[/B][/TD][/TR][TR][TD]Доставка манипулятором с разгрузкой[/TD][TD]1 шт[/TD][TD]не указана[/TD][/TR][/TABLE]

[B]Комментарий:[/B] Оплата за наличку и по безналу 2 варианта
Доставить нужно будет маником
КС 10-9 - 3 штуки с замком
КС 7-9 - 2 штуки без замка

[B]Общая сумма по всем товарам:[/B] 0.00 руб
[B]Общая сумма по сделке:[/B] 0.00 руб`;

const HEAD = ['Товар', 'Кол-во', 'Наша цена', 'Сумма', 'Цена конкурента'];
const field = (fs: ReturnType<typeof parseTaskDescription>, l: string) => fs.find(f => f.label === l);

t('186766: таблица товаров — шапка и строка, не склейка', () => {
  const fs = parseTaskDescription(D186766);
  assert.deepEqual(fs.map(f => f.label), ['Менеджер', 'Населенный пункт', 'Для каких целей', 'Форма оплаты', 'Дата поставки материала', 'Продукция из товаров', 'Комментарий', 'Общая сумма по всем товарам', 'Общая сумма по сделке']);
  const p = field(fs, 'Продукция из товаров')!;
  assert.deepEqual(p.table, { head: HEAD, rows: [['Бой кирпича фр. 20-40', '200 м3', '100 руб', '20 000.00 руб', 'не указана']] });
  assert.equal(p.value, 'Товар · Кол-во · Наша цена · Сумма · Цена конкурента\nБой кирпича фр. 20-40 · 200 м3 · 100 руб · 20 000.00 руб · не указана');
  assert.ok(!p.value.includes('ТоварКол-во'));
  assert.equal(field(fs, 'Менеджер')!.value, 'Ирина Тестова');
  assert.equal(field(fs, 'Комментарий')!.value, 'на отсыпку дороги нужна мелкая/ средняя фракция');
  assert.equal(field(fs, 'Комментарий')!.table, undefined);
  assert.deepEqual(productRows(fs), [{ kind: 'product', name: 'Бой кирпича фр. 20-40', qtyText: '200 м3', qty: 200, unit: 'м3', price: 100, sum: 20000, competitorPrice: null }]);
});

t('186748: строчные теги, переносы в ячейках, цена конкурента числом', () => {
  const fs = parseTaskDescription(D186748);
  const p = field(fs, 'Продукция из товаров')!;
  assert.deepEqual(p.table!.head, HEAD);
  assert.equal(p.table!.rows.length, 5);
  assert.deepEqual(p.table!.rows[3], ['Пароизоляция Изоспан FB 132 г/м2 35 м2', '3 рул', '2498 руб', '7 494.00 руб', '2000']);
  const rows = productRows(fs);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows[3], { kind: 'product', name: 'Пароизоляция Изоспан FB 132 г/м2 35 м2', qtyText: '3 рул', qty: 3, unit: 'рул', price: 2498, sum: 7494, competitorPrice: 2000 });
  assert.equal(rows.reduce((s, r) => s + (r.sum ?? 0), 0), 21872);
  assert.equal(field(fs, 'Комментарий')!.value, 'Можем предложить аналог дешевле???');
});

t('186747: две таблицы — товары и «Доставка и услуги» (3 колонки)', () => {
  const fs = parseTaskDescription(D186747);
  assert.equal(field(fs, 'Продукция из товаров')!.table!.rows.length, 2);
  assert.deepEqual(field(fs, 'Доставка и услуги')!.table, { head: ['Наименование', 'Кол-во', 'Цена'], rows: [['Доставка манипулятором с разгрузкой', '1 шт', 'не указана']] });
  const rows = productRows(fs);
  assert.deepEqual(rows.map(r => [r.kind, r.name, r.qty, r.unit, r.price, r.competitorPrice]), [
    ['product', 'Кольцо стеновое ЖБИ КС 10-9 d=1000 мм h=900 мм', 3, 'шт', 0, 0],
    ['product', 'Кольцо стеновое ЖБИ КС 7-9 d=700 мм h=900 мм', 2, 'шт', 0, 0],
    ['service', 'Доставка манипулятором с разгрузкой', 1, 'шт', null, null],
  ]);
  // Многострочный комментарий — переносы на месте, строки «КС 10-9 - 3 штуки» не вопросы.
  assert.equal(field(fs, 'Комментарий')!.value.split('\n').length, 4);
});

t('числа и количество', () => {
  assert.equal(parseMoney('20 000.00 руб'), 20000);
  assert.equal(parseMoney('1 520,50 ₽'), 1520.5);
  assert.equal(parseMoney('не указана'), null);
  assert.equal(parseMoney('-'), null);
  assert.deepEqual(parseQty('3 000 шт'), { qty: 3000, unit: 'шт' });
  assert.deepEqual(parseQty('1,25 м3'), { qty: 1.25, unit: 'м3' });
  assert.deepEqual(parseQty('по месту'), { qty: null, unit: 'по месту' });
});

t('нумерованные вопросы БП из нетабличных полей убираются, описание без полей — пусто', () => {
  const fs = parseTaskDescription('[b]Комментарий:[/b] нужно срочно\n1. Когда нужен материал\n2. Какой объём');
  assert.equal(fs[0].value, 'нужно срочно');
  assert.deepEqual(parseTaskDescription('просто текст без полей'), []);
});

t('«Описание целиком»: таблица строками, не склейкой', () => {
  const txt = descriptionText(D186766);
  assert.ok(txt.includes('Продукция из товаров:\n'));
  assert.ok(txt.includes('Бой кирпича фр. 20-40 · 200 м3 · 100 руб · 20 000.00 руб · не указана'));
  assert.ok(!/ТоварКол-во|20-40200/.test(txt));
  assert.ok(!/\[\/?(b|table|tr|td|url)/i.test(descriptionText(D186748)));
});

t('карточка логиста: комментарий сверху, без менеджера, сумм и прочерков', () => {
  const src = '[B]Менеджер:[/B] Имя\n[B]Населенный пункт:[/B] г Город\n[B]Для каких целей:[/B] -\n[B]Форма оплаты:[/B] Безнал\n'
    + '[B]Продукция из товаров:[/B]\n[TABLE][TR][TD]Товар[/TD][TD]Кол-во[/TD][TD]Наша цена[/TD][TD]Сумма[/TD][TD]Цена конкурента[/TD][/TR]'
    + '[TR][TD]А[/TD][TD]10 шт[/TD][TD]100 руб[/TD][TD]1000 руб[/TD][TD]90 руб[/TD][/TR]'
    + '[TR][TD]Б[/TD][TD]5 шт[/TD][TD]200 руб[/TD][TD]1000 руб[/TD][TD]Нет цены[/TD][/TR][/TABLE]\n'
    + '[B]Комментарий:[/B] пришли сертификат\n[B]Общая сумма по всем товарам:[/B] 2000 руб\n[B]Общая сумма по сделке:[/B] 2000 руб';
  const fs = parseTaskDescription(src);
  const b = logistBrief(fs);
  assert.equal(b.comment, 'пришли сертификат');
  assert.deepEqual(b.terms.map(f => f.label), ['Населенный пункт', 'Форма оплаты']);
  const c = competitorSummary(productRows(fs))!;
  assert.deepEqual([c.rows, c.of, c.ours, c.theirs, c.diff, c.pct], [1, 2, 1000, 900, 100, 10]);
  assert.equal(competitorSummary(productRows(parseTaskDescription(src.replace('90 руб', 'Нет цены')))), null);
  assert.deepEqual(logistBrief([]), { comment: null, terms: [] });
});

t('цена конкурента: меняются только нужные ячейки, остальное — байт в байт', () => {
  for (const src of [D186766, D186748]) {
    const rows = productRows(parseTaskDescription(src)).filter(r => r.kind === 'product');
    if (!rows.length || !/конкурент/i.test(src)) continue;
    const next = setCompetitorPrices(src, [{ index: 0, name: rows[0].name, price: 87.5 }])!;
    assert.ok(next, 'переписано');
    assert.equal(productRows(parseTaskDescription(next)).filter(r => r.kind === 'product')[0].competitorPrice, 87.5);
    // Общие начало и конец: разница — одна ячейка.
    let a = 0; while (src[a] === next[a]) a++;
    let z = 0; while (src[src.length - 1 - z] === next[next.length - 1 - z]) z++;
    assert.ok(src.length - a - z < 25, `изменился кусок ${src.length - a - z}`);
  }
  const two = '[b]Продукция из товаров:[/b][table][tr][td][b]Товар[/b][/td][td]Кол-во[/td][td]Наша цена[/td][td]Цена конкурента[/td][/tr]'
    + '[tr][td]А "$1" &#91;x&#93; [/td][td]1 шт[/td][td]10 руб[/td][td]не указана [/td][/tr][tr][td]Б[/td][td]1 шт[/td][td]20 руб[/td][td]Нет цены[/td][/tr][/table]'
    + '[b]Доставка и услуги:[/b][table][tr][td]Наименование[/td][td]Кол-во[/td][td]Цена[/td][/tr][tr][td]Б[/td][td]1[/td][td]5 руб[/td][/tr][/table][b]Комментарий:[/b] А "1" & [i]ж[/i]';
  assert.equal(setCompetitorPrices(two, [{ index: 1, name: 'Б', price: 18 }]), two.replace('Нет цены', '18 руб'));
  assert.equal(setCompetitorPrices(two.replace('Нет цены', '18 руб'), [{ index: 1, name: 'Б', price: null }]), two.replace('Нет цены', 'не указана'));
  assert.equal(setCompetitorPrices(two, [{ index: 0, name: 'Б', price: 18 }]), null, 'строка не та — не пишем');
  assert.equal(setCompetitorPrices(two, [{ index: 5, name: 'Б', price: 18 }]), null);
  assert.equal(setCompetitorPrices('просто текст', [{ index: 0, name: 'А', price: 1 }]), null);
});

console.log(`✓ assert-description: ${n} проверок`);
