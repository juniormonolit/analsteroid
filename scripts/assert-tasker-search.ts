// Поиск на доске Задачника (встреча 17.12): каждое слово где угодно, ё→е, регистр и порядок не важны; № задачи /
// задачи Битрикса / сделки; телефон клиента по цифрам в любом формате; скрытое (товары, адрес) — только из extra.
// npm run test:tasker (без БД).
import assert from 'node:assert/strict';
import { matchTaskerQuery, taskerExtraText, taskerSearchHay } from '../features/tasker/search';
import type { TaskerTask } from '../features/tasker/types';

const t = {
  id: 7016, bitrixTaskId: 551234, dealId: 188861, title: 'Сделка #188861', body: '[B]Перезвонить[/B] клиенту по счёту, уточнить объём',
  metricLabel: 'Сделки', departmentName: 'ОП-2',
  manager: { id: 100, name: 'Лебедева Ольга' }, rop: { id: 50, name: 'Смирнова Алёна' }, assignee: { id: 100, name: 'Лебедева Ольга' },
  creator: { id: 2098, name: 'Осипов Игорь' }, director: null,
  deal: { dealId: 188861, title: 'Газобетон на дачу', client: 'ООО «Ёлка»', stage: 'Счёт', managerName: 'Лебедева Ольга' },
  doneNote: null, note: { text: 'клиент думает до пятницы' }, returnComment: null,
} as unknown as TaskerTask;
const extra = { text: taskerExtraText({ products: ['Газобетон D500 Бонолит'], groups: ['Газобетон'], address: 'Москва, ул. Лёни Голикова, 5' }), phones: ['9161234567'] };
const m = (q: string, x: typeof extra | null = extra) => matchTaskerQuery(t, q, x);

assert.ok(m(''), 'пусто — всё');
// заказчик, сделка, люди, текст задачи, заметка; ё→е и регистр
assert.ok(m('елка'), 'заказчик через ё→е');
assert.ok(m('ГАЗОБЕТОН дачу'), 'название сделки');
assert.ok(m('осипов'), 'постановщик');
assert.ok(m('смирнова'), 'РОП');
assert.ok(m('алена'), 'РОП с ё');
assert.ok(m('перезвонить объём'), 'текст задачи без BB-кодов, ё→е');
assert.ok(!taskerSearchHay(t).includes('[b]'), 'BB-коды не попадают в строку поиска');
assert.ok(m('пятницы'), 'заметка');
// порядок слов не важен, все слова должны найтись
assert.ok(m('ольга лебедева'));
assert.ok(!m('лебедева петров'), 'одно слово не нашлось — не подходит');
// скрытое по сделке: товары, группа, адрес
assert.ok(m('d500 бонолит'), 'товар');
assert.ok(m('голикова'), 'адрес (ё→е)');
assert.ok(!m('бонолит', null), 'без extra товаров не видно');
// номера
assert.ok(m('7016'), '№ задачи');
assert.ok(m('#551234'), '№ задачи Битрикса');
assert.ok(m('№ 188861'), '№ сделки');
assert.ok(!m('7017'));
// телефон клиента — любой формат, от 5 цифр
assert.ok(m('+7 (916) 123-45-67'), 'полный номер с +7');
assert.ok(m('89161234567'), 'с восьмёркой');
assert.ok(m('123-45-67'), 'хвост номера');
assert.ok(!m('916 000 00 00'), 'чужой номер');
assert.ok(!m('+7 916 123 45 67', null), 'без extra телефонов не найти');
console.log('assert-tasker-search: OK');
