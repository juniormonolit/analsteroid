/**
 * Assert-скрипт: «Задача руководителю логистики» (17.12) — чистые функции, без сети и БД.
 *  1. Срок по умолчанию — конец следующего рабочего дня (производственный календарь).
 *  2. Разбор запроса: обязательные логист, «что сделать», срок, ключ формы; цена конкурента необязательна.
 *  3. Текст задачи: позиции, адрес, оплата, ссылки на исходную задачу и карточку, маркер.
 *  4. Порядок логистов: руководители логистики сверху.
 *
 * Запуск: npm run test:logist-task
 */
import {
  LOGIST_TASK_MARKER_PREFIX, LogistTaskInputError, isLogistTaskMarker, itemLines, logistChatBody, logistLinksLine, logistTaskDescription, logistTaskTitle, logistTodo,
  nextWorkdayYmd, parseLogistTask,
} from '../features/tasker/logistTask.ts';
import { effectiveOrg, logistsHeadsFirst, pickableLogists, type OrgLink } from '../features/logist-kanban/engine/org/model.ts';

let failures = 0, passed = 0;
function check(cond: boolean, label: string, extra?: unknown) {
  if (cond) { passed++; console.log(`  ok   ${label}`); } else { failures++; console.error(`  FAIL ${label}`, extra ?? ''); }
}
const at = (s: string) => new Date(`${s}+03:00`);

console.log('1. срок по умолчанию');
check(nextWorkdayYmd(at('2026-12-15T10:00:00')) === '2026-12-16', 'вторник → среда');
check(nextWorkdayYmd(at('2026-12-18T17:00:00')) === '2026-12-21', 'пятница → понедельник');
check(nextWorkdayYmd(at('2026-12-19T12:00:00')) === '2026-12-21', 'суббота → понедельник');
check(nextWorkdayYmd(at('2026-12-15T23:30:00')) === '2026-12-16', 'поздний вечер по Москве — всё равно завтра');
check(nextWorkdayYmd(at('2026-11-03T12:00:00')) === '2026-11-05', 'перед праздником 4 ноября — через праздник');

console.log('2. разбор');
const ok = {
  board: 'big', sourceTaskId: 480001, dealId: 90001, logistBitrixId: '2062', comment: ' позвони и узнай про скидку 2 % ',
  address: 'Истра', payment: 'cashless', deadline: '2026-12-18', clientKey: 'abcdef12-3456',
  items: [{ name: 'Газобетон D500', quantity: 32, measure: 'м³', ourPrice: 7450, competitorPrice: null }, { name: '' }],
};
const r = parseLogistTask(ok);
check(r.comment === 'позвони и узнай про скидку 2 %' && r.items.length === 1 && r.items[0]!.competitorPrice === null && r.payment === 'cashless', 'нормальный запрос; пустая позиция отброшена; цена конкурента необязательна', r);
const bad = (patch: Record<string, unknown>, label: string) => {
  try { parseLogistTask({ ...ok, ...patch }); check(false, label); } catch (e) { check(e instanceof LogistTaskInputError, label, e); }
};
bad({ logistBitrixId: '' }, 'без логиста — ошибка');
bad({ comment: '  ' }, 'без «что сделать» — ошибка');
bad({ deadline: '18.12.2026' }, 'срок не в формате — ошибка');
bad({ clientKey: 'x' }, 'без ключа формы — ошибка');
bad({ board: 'other' }, 'чужая доска — ошибка');
check(parseLogistTask({ ...ok, payment: 'card', items: [] }).payment === null, 'оплата только Нал/Безнал');

console.log('3. текст');
const lines = itemLines([{ name: 'Газобетон [B]D500', quantity: 32, measure: 'м³', ourPrice: 7450, competitorPrice: 7100 }]);
check(/^• Газобетон \[ B\]D500 — 32 м³, наша цена 7.450 ₽, сумма 238.400 ₽, цена конкурента 7.100 ₽$/.test(lines[0]!), 'позиция строкой: кол-во, наша цена, сумма, цена конкурента; BB-коды погашены', lines);
check(!lines[0]!.includes('[B]'), 'BB из названия не ломает разметку');
const todo = logistTodo(r);
check(todo.startsWith('позвони') && todo.includes('[B]Позиции:[/B]') && todo.includes('[B]Адрес:[/B] Истра') && todo.includes('[B]Оплата:[/B] Безнал'), '«что сделать» первым, затем позиции, адрес, оплата', todo);
const marker = `${LOGIST_TASK_MARKER_PREFIX}-abcdef123456`;
const ctx = { dealTitle: 'Газобетон Истра', client: 'ООО «Дом»', dealUrl: 'https://p/crm/deal/details/90001/',
  sourceUrl: 'https://p/company/personal/user/0/tasks/task/view/480001/', appUrl: 'https://app/big-deals-kanban?task=480001', taskerUrl: 'https://app/tasker?task=7', marker };
const links = logistLinksLine(r, ctx);
check(links === '[URL=https://p/crm/deal/details/90001/]Сделка №90001[/URL] · [URL=https://p/company/personal/user/0/tasks/task/view/480001/]Задача БЧ №480001[/URL] · [URL=https://app/big-deals-kanban?task=480001]Монолитика[/URL] · [URL=https://app/tasker?task=7]Открыть в Задачнике[/URL]',
  'ссылки: сделка, задача БЧ, Монолитика, Задачник (владелец 17.12)', links);
const chat = logistChatBody(r, ctx);
check(chat.startsWith(todo) && chat.endsWith(`[B]Ссылки:[/B] ${links}`), 'первое сообщение чата: «что сделать», в конце — ссылки', chat);
check(logistLinksLine({ ...r, board: 'repeat' }, ctx).includes('Задача повторки №480001'), 'из повторки — «Задача повторки»');
const desc = logistTaskDescription(r, ctx);
check(desc.startsWith(`[B]Ссылки:[/B] ${links}`) && desc.includes(marker) && desc.includes('[B]Что сделать:[/B]'), 'описание: ссылки первым блоком, маркер в конце', desc);
check(logistTaskTitle(r, 'ООО «Дом»').startsWith('Логистика: сделка #90001 «ООО «Дом»» — Газобетон D500'), 'заголовок', logistTaskTitle(r, 'ООО «Дом»'));
check(isLogistTaskMarker(marker) && !isLogistTaskMarker('TSK-bga-1') && !isLogistTaskMarker(null), 'маркер задач логисту');

console.log('4. порядок логистов');
const L = (subject: string, object: string): OrgLink => ({ source: 'bitrix', kind: 'role', subject, object, effect: 'grant' });
const org = effectiveOrg([L('10', 'logist'), L('11', 'lead'), L('12', 'head'), L('13', 'head'), L('14', 'logist')]);
const people = new Map([['10', { name: 'Яна', active: true }], ['11', { name: 'Глеб', active: true }], ['12', { name: 'Тимошенко', active: true }],
  ['13', { name: 'Балацырь', active: true }], ['14', { name: 'Аня', active: true }]]);
check(pickableLogists(org, people, null, 'heads').map(x => x.name).join(',') === 'Балацырь,Тимошенко,Глеб,Аня,Яна', 'руководители логистики сверху, затем руководители логистов, затем логисты');

const roles = new Map<string, ('logist' | 'lead' | 'head')[]>([
  ['10', ['logist']], ['11', ['lead', 'logist']], ['1878', ['head']], ['1998', ['lead', 'logist']], ['1999', ['lead', 'logist']],
  ['14', ['logist']], ['15', ['logist']], ['16', ['lead']],
]);
const ppl2 = new Map([['10', { name: 'Яна', active: true }], ['11', { name: 'Глеб', active: true }], ['1878', { name: 'Сиваков', active: true }],
  ['1998', { name: 'Балацырь', active: true }], ['1999', { name: 'Тимошенко', active: true }], ['14', { name: 'Аня', active: true }],
  ['15', { name: 'Уволен', active: false }], ['16', { name: 'Аркадий', active: true }]]);
check(logistsHeadsFirst(roles, ppl2).map(x => x.name).join(',') === 'Балацырь,Тимошенко,Сиваков,Аркадий,Глеб,Аня,Яна',
  'Балацырь и Тимошенко закреплены первыми (решение 17.12), дальше head → lead → logist; уволенных нет', logistsHeadsFirst(roles, ppl2).map(x => x.name));
const noTim = new Map(roles); noTim.delete('1999');
check(logistsHeadsFirst(noTim, ppl2).map(x => x.name).slice(0, 2).join(',') === 'Балацырь,Сиваков', 'закреплённого нет в логистике — пропущен');
const firedB = new Map([...ppl2, ['1998', { name: 'Балацырь', active: false }]]);
check(logistsHeadsFirst(roles, firedB)[0]?.name === 'Тимошенко', 'уволенный закреплённый — не в списке');

console.log(`\n${passed} ok, ${failures} fail`);
if (failures) process.exit(1);
