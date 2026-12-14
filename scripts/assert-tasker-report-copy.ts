// Задачник, собрание 14.12: отчёт «Что сделано» = копия комментария тренера; окно замера «с … по …»;
// напоминание об отчёте замеренной задаче, закрытой без него (задача 278). npm run test:tasker (без БД).
import assert from 'node:assert/strict';
import { copiedTrainerFeedback, normalizeReport, REPORT_COPY_THRESHOLD, similarity } from '../features/tasker/reportCopy';
import { measureWindow } from '../features/tasker/measureWindow';
import { measuredNoReportComment } from '../features/tasker/engine/noReportReopenCore';

const fb = 'Прозванивали брони + в конце устный тренинг "звонок после выставления счета"';
// Слово в слово (как у Новикова на собрании) — копия
assert.equal(copiedTrainerFeedback(fb, [fb]), fb);
// Регистр, ё/е, кавычки и пробелы не спасают
assert.equal(copiedTrainerFeedback('  прозванивали БРОНИ в конце устный тренинг «звонок после выставления счёта»  ', [fb]), fb);
// Комментарий тренера + пара слов от себя — всё ещё копия
assert.equal(copiedTrainerFeedback(`${fb}. Всё ок`, [fb]), fb);
// Своими словами — не копия
assert.equal(copiedTrainerFeedback('Разобрали с Марией три проигранные сделки: не уточняла ЛПР, договорились звонить после счёта в тот же день', [fb]), null);
// Длинный отчёт, в котором комментарий тренера — лишь цитата, — не копия
assert.equal(copiedTrainerFeedback(`${fb}. Дальше сам: разобрал с менеджером 10 сделок, у 4 нет следующего шага, поставил задачи на звонки, проверю в пятницу по CRM.`, [fb]), null);
// Короткие ничего не значат
assert.equal(copiedTrainerFeedback('был', ['был']), null);
// Нет комментариев тренера — проверять не с чем
assert.equal(copiedTrainerFeedback(fb, [null, undefined, '']), null);
// Совпало со вторым из нескольких комментариев
const fb2 = 'Тренер: 2 НДЗ, разобрали брони и несколько закрытых';
assert.equal(copiedTrainerFeedback('2 НДЗ, разобрали брони и несколько закрытых', ['другое занятие про скрипты и возражения', fb2]), fb2);
assert.equal(normalizeReport('Ёлка, «ок»!'), 'елка ок');
assert.ok(similarity('абвгд', 'абвгд') === 1 && similarity('абвгд', 'еёжзи') < REPORT_COPY_THRESHOLD);

// Окно замера: постановка 07.12, контроль 14.12 → с 07.12 по 13.12 (собрание: «15,2 % — за какой период?»)
assert.deepEqual(measureWindow('2026-12-07T08:00:00Z', '2026-12-14'), { from: '2026-12-07', to: '2026-12-13' });
// Короткое окно растягивается до 7 дней
assert.deepEqual(measureWindow('2026-12-10T08:00:00Z', '2026-12-14'), { from: '2026-12-07', to: '2026-12-13' });
// Постановка поздно вечером по МСК = следующий день по UTC не путает: 21:30 UTC 06.12 = 00:30 МСК 07.12
assert.deepEqual(measureWindow('2026-12-06T21:30:00Z', '2026-12-21'), { from: '2026-12-07', to: '2026-12-20' });

// Замеренная задача без отчёта: не переоткрываем, просим «Написать отчёт» со ссылкой
const c = measuredNoReportComment('https://monolitika.mlt-it.ru/tasker?task=278');
assert.match(c, /без отчёта/);
assert.match(c, /Написать отчёт/);
assert.match(c, /\[url=https:\/\/monolitika\.mlt-it\.ru\/tasker\?task=278\]/);
assert.doesNotMatch(c, /возвращена в работу/);

console.log('assert-tasker-report-copy: OK');
