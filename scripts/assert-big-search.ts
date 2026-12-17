// Поиск «по слову» на доске БЧ (владелец 14.12): товары сделки, товарные группы, описание задачи; слова в любом порядке.
// npm run test:big-search
import assert from 'node:assert/strict';
import { matchFilters, publicCard } from '../features/big-deals-kanban/engine/filters';
import { SEARCH_EXTRA_MAX, SEARCH_MAX, compactDigits, phoneKey, searchExtraOf, searchTextOf } from '../features/big-deals-kanban/engine/search';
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


// ── «Хочу искать по всем параметрам» (владелец 17.12) ──
assert.equal(phoneKey('+7 (916) 123-45-67'), '9161234567');
assert.equal(phoneKey('8 916 123 45 67'), '9161234567');
assert.equal(phoneKey('123'), null);
assert.equal(compactDigits('+7 (916) 123'), '7916123');
assert.equal(compactDigits('иванов 287'), null);
const extra = searchExtraOf({ address: 'МО, Истринский р-н, д. Падиково', purpose: 'Строительство дома', comment: '[b]Срочно[/b] до пятницы', rop: 'Осипов Дмитрий' });
assert.ok(extra.includes('падиково') && extra.includes('строительство дома') && extra.includes('срочно') && !extra.includes('[b]') && extra.includes('осипов'), extra);
assert.equal(searchExtraOf({ comment: 'я'.repeat(5000) }).length, SEARCH_EXTRA_MAX);
const full = card({
  id: 2002, title: 'Газобетон | 287 тыс', deal: {
    id: 777, title: 'Сделка Петрова', amount: 287000, stageName: 'Отправил счёт и договор (Бронь)', assigned: { id: '5', name: 'Анна Смирнова' },
    nextActivity: { at: null, type: 'Звонок', name: 'Уточнить дату отгрузки' },
  },
  client: 'Петров', column: 'assigned', stageTitle: 'Назначил менеджера', groupId: 74, groupShort: 'ОС',
  responsible: { id: '7', name: 'Мария Кузнецова' }, creator: { id: '9', name: 'Олег Руденко' },
  productGroup: 'Стеновые', productGroups: ['Стеновые', 'Клей'],
  searchExtra: extra, phones: ['9161234567'],
});
const fq = (text: string) => matchFilters(full, { q: text }, Date.now());
assert.equal(fq('кузнецова'), true);              // исполнитель — фамилия отдельно
assert.equal(fq('Мария'), true);
assert.equal(fq('руденко'), true);                // постановщик
assert.equal(fq('смирнова'), true);               // ответственный по сделке
assert.equal(fq('осипов'), true);                 // РОП
assert.equal(fq('бронь'), true);                  // стадия сделки
assert.equal(fq('счет договор'), true);           // ё→е, слова в любом порядке
assert.equal(fq('падиково'), true);               // адрес сделки (не из описания)
assert.equal(fq('строительство'), true);          // «для каких целей»
assert.equal(fq('пятницы'), true);                // комментарий сделки
assert.equal(fq('назначил менеджера'), true);     // колонка
assert.equal(fq('ос'), true);                     // проект
assert.equal(fq('большие сделки ос'), true);
assert.equal(fq('клей'), true);                   // товарная группа
assert.equal(fq('отгрузки'), true);               // ближайшее дело
assert.equal(fq('звонок'), true);
assert.equal(fq('287000'), true);                 // сумма
assert.equal(fq('287 000'), true);
assert.equal(fq('+7 (916) 123-45-67'), true);     // телефон в любом формате
assert.equal(fq('89161234567'), true);
assert.equal(fq('916 123 45'), true);
assert.equal(fq('2002'), true);
assert.equal(fq('#777'), true);
assert.equal(fq('8 999 000 11 22'), false);
assert.equal(fq('кузнецова knauf'), false);
// Цифры телефона и строки поиска в ответ клиенту не уходят
const pub = publicCard(full);
assert.equal('phones' in pub || 'searchExtra' in pub || 'search' in pub, false);

console.log('assert-big-search: OK');
