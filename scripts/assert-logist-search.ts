// Поиск на доске логиста «по всем параметрам» (17.12): npm run test:logist-search.
import assert from 'node:assert/strict';
import { logistHay, logistPhones, logistSearchText, matchLogistQuery, type LogistSearchable } from '../features/logist-kanban/engine/tasks/search';

const t: LogistSearchable = {
  id: 184413,
  title: { raw: 'Газобетон D500 · 24 м3 · Мытищи, ул. Лесная 5', productGroup: 'Газобетон', volume: '24 м3', address: 'Мытищи, ул. Лесная 5', pickup: false, free: false },
  deal: { id: 312345, url: '#', title: 'Ёлкин Пётр', amount: 287000, soldAmount: null, stageName: 'Счёт выставлен', outcome: null, outcomeAt: null },
  client: 'Ёлкин Пётр',
  manager: { id: '10', name: 'Иванова Мария' },
  logist: { id: '20', name: 'Балацырь Анна' },
  project: { id: 101, name: 'мск_Газобетон, кирпич', region: 'МСК' },
  requestKind: 'cheaper',
  goodsSum: 154500,
  result: { text: 'Нашли транзит, 48 000 ₽ доставка', at: null, authorId: '20' },
  search: logistSearchText({
    description: '[B]Товар:[/B] Газобетон СК D500\n[B]Цена конкурента:[/B] 4900 руб\n[B]Комментарий:[/B] клиент просит разгрузку манипулятором',
    groups: ['Стеновые'], products: ['Блок газобетонный СК 600x300x250'],
  }),
  phones: logistPhones(['Газобетон · тел. +7 (916) 123-45-67'], ['9031112233']),
};

// номера
assert.ok(matchLogistQuery(t, '184413'), '№ задачи');
assert.ok(matchLogistQuery(t, '#312345'), '№ сделки с решёткой');
assert.ok(!matchLogistQuery(t, '999999'));
// люди: менеджер, логист, РОП менеджера
assert.ok(matchLogistQuery(t, 'иванова'));
assert.ok(matchLogistQuery(t, 'балацырь'));
assert.ok(matchLogistQuery(t, 'петров', 'Петров Олег'), 'РОП');
assert.ok(!matchLogistQuery(t, 'петров'), 'без РОПа — не находит');
// заказчик, ё→е, слова в любом порядке и в разных полях
assert.ok(matchLogistQuery(t, 'елкин петр'));
assert.ok(matchLogistQuery(t, 'ЁЛКИН мытищи газобетон'), 'слова из разных полей');
assert.ok(!matchLogistQuery(t, 'елкин кирпичи'), 'каждое слово должно найтись');
// товар, группа, адрес, текст запроса, ответ, тип, стадия
assert.ok(matchLogistQuery(t, 'стеновые'));
assert.ok(matchLogistQuery(t, '600x300'));
assert.ok(matchLogistQuery(t, 'лесная'));
assert.ok(matchLogistQuery(t, 'манипулятором'), 'комментарий в описании');
assert.ok(matchLogistQuery(t, 'транзит'), 'ответ логиста');
assert.ok(matchLogistQuery(t, 'дешевле'), 'тип запроса');
assert.ok(matchLogistQuery(t, 'счет выставлен'), 'стадия сделки, ё→е');
// цены
assert.ok(matchLogistQuery(t, '4900'), 'цена конкурента из описания');
assert.ok(matchLogistQuery(t, '287 000'), 'сумма сделки с пробелом');
assert.ok(matchLogistQuery(t, '154500'), 'сумма товаров');
// телефон: по цифрам в любом формате, только совпадение
assert.ok(matchLogistQuery(t, '+7 916 123-45-67'));
assert.ok(matchLogistQuery(t, '89161234567'));
assert.ok(matchLogistQuery(t, '903 111 22 33'), 'телефон клиента сделки');
assert.ok(!matchLogistQuery(t, '+7 916 000-00-00'));
assert.ok(!logistHay(t).includes('9161234567'), 'телефон из заголовка — только в цифрах phones, не отдельным полем');
// пустой запрос — всё
assert.ok(matchLogistQuery(t, '   '));
// строки поиска: BB-коды вырезаны, нижний регистр, предел длины
assert.ok(!t.search!.includes('[b]'));
assert.equal(logistSearchText({ description: 'x'.repeat(9000) }).length, 2500);
// телефоны: суммы и № сделки — не телефоны
assert.deepEqual(logistPhones(['сумма 287 000 руб, сделка 312345']), []);
assert.deepEqual(logistPhones(['8-916-123-45-67']), ['9161234567']);
console.log('assert-logist-search: OK');
