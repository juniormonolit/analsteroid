// Поиск «по слову» на доске БЧ (владелец 14.12): товары сделки, товарные группы, описание задачи; слова в любом порядке.
// npm run test:big-search
import assert from 'node:assert/strict';
import { matchFilters, publicCard } from '../features/big-deals-kanban/engine/filters';
import { SEARCH_MAX, searchTextOf } from '../features/big-deals-kanban/engine/search';
import type { BigTaskCard } from '../features/big-deals-kanban/engine/types';

const desc = '[b]Клиент: [/b]Пётр Ёлкин\n[b]Адрес:[/b] Химки, ул. Заводская 5\n[table][tr][td]Weber.vetonit TT40, 25 кг[/td][td]40 шт[/td][/tr][/table]\nКомментарий: ждёт цену до пятницы';
const s = searchTextOf({ description: desc, products: ['Газобетон D500 Bonolit'], groups: ['Стеновые', 'Сухие смеси'] });
// BB-коды выкинуты, регистр нижний, ё→е, товары и группы в начале
assert.ok(!s.includes('[b]') && !s.includes('[td]'), s);
assert.ok(s.startsWith('газобетон d500 bonolit'), s);
assert.ok(s.includes('weber.vetonit tt40') && s.includes('химки') && s.includes('елкин') && s.includes('сухие смеси'), s);
assert.equal(searchTextOf({}), '');
assert.equal(searchTextOf({ description: 'х'.repeat(10_000) }).length, SEARCH_MAX);

const card = (over: Partial<BigTaskCard>): BigTaskCard => ({
  id: 1001, title: 'Большой чек | Кровля', deal: { id: 555, title: 'Сделка Иванова' }, client: 'Иванов', note: null,
  column: 'new', state: 'in_progress', productGroups: [], ...over,
} as unknown as BigTaskCard);
const c = card({ search: s });
const q = (text: string, x = c) => matchFilters(x, { q: text }, Date.now());
// Новое: товар из описания задачи, товар сделки, товарная группа, адрес
assert.equal(q('weber'), true);
assert.equal(q('Ветонит'), false);             // кириллица ≠ латиница — честно не находим
assert.equal(q('vetonit'), true);
assert.equal(q('bonolit'), true);
assert.equal(q('сухие смеси'), true);
assert.equal(q('химки'), true);
assert.equal(q('ЁЛКИН'), true);                // ё/Ё → е
// Слова в любом порядке и из разных полей
assert.equal(q('tt40 weber'), true);
assert.equal(q('иванов bonolit'), true);       // клиент + товар сделки
assert.equal(q('weber knauf'), false);         // каждое слово обязательно
// Старое поведение сохранено: номер задачи / сделки, название, клиент
assert.equal(q('1001'), true);
assert.equal(q('#555'), true);
assert.equal(q('кровля'), true);
assert.equal(q('нет такого'), false);
// Карточка без search (архив аналитики, старый снимок в Redis) — ищется по-старому, без падений
assert.equal(q('иванов', card({})), true);
assert.equal(q('weber', card({})), false);
// В ответ клиенту строка поиска не уходит
assert.equal('search' in publicCard(c), false);
assert.equal(publicCard(c).id, 1001);
const plain = card({});
assert.equal(publicCard(plain), plain);

console.log('assert-big-search: OK');
