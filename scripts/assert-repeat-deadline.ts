// ПП на общем пикере срока (08.12): старые черновики формы решения {deadline: день, time} → одна строка МСК,
// строка → поля API (deadline + deadlineTime), режим allowPast («Вернуть» ту же задачу, «Срок — сейчас»).
// npm run test:repeat-deadline
import assert from 'node:assert/strict';
import { deadlineFromDraft, splitDeadline } from '../features/repeat-kanban/ui/deadlineDraft';
import { dayForTime, nowDeadline, quickDeadline } from '../components/task-window/deadline';

const at = (hmStr: string, ymd = '2026-12-08') => Date.parse(`${ymd}T${hmStr}:00+03:00`);

// Черновик новой формы — как есть
assert.equal(deadlineFromDraft('2026-12-09T17:50'), '2026-12-09T17:50');
assert.equal(deadlineFromDraft('2026-12-09T17:50', '10:00'), '2026-12-09T17:50'); // устаревший time игнорируется
// Старый черновик: день + время
assert.equal(deadlineFromDraft('2026-12-09', '16:30'), '2026-12-09T16:30');
// Старый черновик без времени / с битым временем — прежнее «по умолчанию» 19:00
assert.equal(deadlineFromDraft('2026-12-09'), '2026-12-09T19:00');
assert.equal(deadlineFromDraft('2026-12-09', '25:00'), '2026-12-09T19:00');
assert.equal(deadlineFromDraft('2026-12-09', 1900), '2026-12-09T19:00');
// Пусто и мусор — пусто, без исключений
assert.equal(deadlineFromDraft(''), '');
assert.equal(deadlineFromDraft(undefined, '19:00'), '');
assert.equal(deadlineFromDraft(null), '');
assert.equal(deadlineFromDraft(42), '');
assert.equal(deadlineFromDraft({ day: '2026-12-09' }), '');
assert.equal(deadlineFromDraft('09.12.2026'), '');
assert.equal(deadlineFromDraft('2026-12-09T24:00'), '');

// Строка → API: дата и время раздельно; пусто — null (откат/смена менеджера: «не задан — через 5 дней»)
assert.deepEqual(splitDeadline('2026-12-09T17:50'), { deadline: '2026-12-09', deadlineTime: '17:50' });
assert.deepEqual(splitDeadline(''), { deadline: null });
assert.deepEqual(splitDeadline('мусор'), { deadline: null });

// allowPast: «Срок — сейчас» — текущие МСК часы:минуты (на UTC-браузере тоже), время без дня — всегда сегодня
assert.equal(nowDeadline(at('17:16')), '2026-12-08T17:16');
assert.equal(nowDeadline(Date.parse('2026-12-08T22:05:30Z')), '2026-12-09T01:05');
assert.equal(dayForTime('10:00', at('17:16'), true), '2026-12-08');   // прошедшее время — сегодня, сразу просрочка
assert.equal(dayForTime('10:00', at('17:16')), '2026-12-09');         // без allowPast — завтра
assert.equal(dayForTime('10:00', at('17:16', '2026-12-11')), '2026-12-14'); // пятница → понедельник
// Быстрые кнопки в ПП — те же правила, что в БЧ (allowPast их не ослабляет)
assert.equal(quickDeadline('today', at('17:16')), null);
assert.equal(quickDeadline('tomorrow', at('17:16')), '2026-12-09T17:50');

console.log('assert-repeat-deadline: OK');
