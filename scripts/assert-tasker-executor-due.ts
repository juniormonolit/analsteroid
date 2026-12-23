// Напоминание «Сегодня срок»: отмеченные «был» — отдельным сообщением про «Проведено» (жалоба тренера 23.12).
import assert from 'node:assert/strict';
import { heldMessage, splitDue } from '../features/tasker/engine/executorDueShared';

const start = new Date('2026-12-16T13:15:00Z');
const row = (id: string, name: string, ev: string | null) =>
  ({ id, manager_name: name, manager_bitrix_id: id, attended_event: ev, event_title: 'Профлист для кровли', event_start: start });
const r = splitDue([row('362', 'Вера Ляшенко', '56'), row('363', 'Оксана Кшукина', '56'), row('500', 'Иван Петров', null)]);
assert.deepEqual(r.open.map(x => x.id), ['500'], 'неотмеченный — обычное «Сегодня срок»');
assert.deepEqual(r.held.map(x => x.id), ['362', '363']);
assert.deepEqual(r.events, [{ id: '56', title: 'Профлист для кровли', date: '16.12', who: ['Вера Ляшенко', 'Оксана Кшукина'] }], 'одно занятие — одна строка');
const text = heldMessage(r.events, 'https://x.test');
assert.ok(text.includes('/tasker/trainings?event=56]«Профлист для кровли», 16.12[/URL] — Вера Ляшенко, Оксана Кшукина'), text);
assert.ok(text.includes('Проведено') && !text.includes('задачи не закрыты'));
console.log('tasker executor due: ok');
