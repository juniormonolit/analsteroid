// Поиск «по слову» на доске БЧ (владелец 14.12): товары сделки, товарные группы, описание задачи; слова в любом порядке.
// npm run test:big-search
import assert from 'node:assert/strict';
import { dealFunnel, filtersFromQuery, matchFilters, normalizeFilters, publicCard } from '../features/big-deals-kanban/engine/filters';
import { filtersToParams } from '../features/big-deals-kanban/ui/filters';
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

// ── Кнопки «ЧЛ» / «ЮЛ» (владелец 17.12): воронка сделки, не название стадии ──
const chl = card({ deal: { id: 1, title: 'x', stageId: 'FINAL_INVOICE', stageName: 'Бронь (ЮЛ)', categoryId: 0 } as never });
const ul = card({ deal: { id: 2, title: 'y', stageId: 'C1:NEW', stageName: 'Новая (ЧЛ)', categoryId: 1 } as never });
const ulOld = card({ deal: { id: 3, title: 'z', stageId: 'C1:PREPARATION', stageName: 'Счёт' } as never }); // старый снимок без categoryId
const chlOld = card({ deal: { id: 4, title: 'w', stageId: 'NEW', stageName: 'Новая' } as never });
const other = card({ deal: { id: 5, title: 'v', stageId: 'C7:NEW', stageName: 'Тендер', categoryId: 7 } as never });
const chlRep = card({ deal: { id: 7, title: 'r', stageId: 'C2:NEW', categoryId: 2 } as never });   // повторные частные
const ulRep = card({ deal: { id: 8, title: 's', stageId: 'C3:NEW' } as never });                  // повторные юрлица, по префиксу
const noDeal = card({ deal: null });
assert.deepEqual([chl, ul, ulOld, chlOld, other, noDeal, chlRep, ulRep].map(dealFunnel), [0, 1, 1, 0, 7, null, 2, 3]);
const cl = (x: BigTaskCard, client: 'chl' | 'ul') => matchFilters(x, { client }, Date.now());
assert.deepEqual([chl, ul, ulOld, chlOld, other, noDeal, chlRep, ulRep].map(x => cl(x, 'chl')), [true, false, false, true, false, false, true, false]);
assert.deepEqual([chl, ul, ulOld, chlOld, other, noDeal, chlRep, ulRep].map(x => cl(x, 'ul')), [false, true, true, false, false, false, false, true]);
assert.equal([chl, ul, other, noDeal].every(x => matchFilters(x, {}, Date.now())), true); // ни одна не нажата — все
// Вместе с поиском и проектами
const ulOs = card({ groupId: 74, title: 'Кровля для ООО', deal: { id: 6, title: 'q', stageId: 'C1:NEW', categoryId: 1 } as never });
assert.equal(matchFilters(ulOs, { client: 'ul', q: 'кровля', groups: [74] }, Date.now()), true);
assert.equal(matchFilters(ulOs, { client: 'chl', q: 'кровля', groups: [74] }, Date.now()), false);
assert.equal(matchFilters(ulOs, { client: 'ul', q: 'кровля', groups: [72] }, Date.now()), false);
// URL: client=chl|ul туда и обратно, мусор отбрасывается
assert.equal(filtersFromQuery(new URLSearchParams('client=ul')).client, 'ul');
assert.equal(filtersFromQuery(new URLSearchParams('client=xx')).client, undefined);
assert.equal(normalizeFilters({ client: 'chl' }).client, 'chl');
assert.equal(filtersToParams({ client: 'chl', q: 'a' }).get('client'), 'chl');

console.log('assert-big-search: OK');
