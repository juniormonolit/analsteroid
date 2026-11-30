// Событие Задачника — в календарь каждого участника отдельно, без приглашения (собрание 30.11, ТЗ п.5; миграция 306).
// Встреча Битрикса (is_meeting=Y + attendees) даёт участникам «Подтвердить участие / Отказаться», убрать кнопку нельзя.
// Проверено 30.11 на портале: calendar.event.add без is_meeting/attendees → IS_MEETING=false, MEETING_STATUS='H',
// в ATTENDEE_LIST только владелец — кнопок нет. Поэтому в режиме tasker_settings.calendar.mode='personal' сессия РОПа,
// задача со слотом, регулярное собрание и занятие тренера ставятся простым событием в календарь организатора И каждого
// участника; id копий — tasker_calendar_copies. Уведомление о новом событии Битрикс в этом режиме не шлёт — менеджеру
// пишет бот «Аналитик» (tasker_manager_notify), он и так приходил.
//
// Синк вызывается под блокировкой строки сущности (FOR UPDATE у вызывающего) — два синка одной сущности не идут параллельно.
// Переход со старой встречи: копий ещё нет, а у сущности есть calendar_event_id — это встреча с приглашениями; её удаляем
// (у участников она пропадает вместе с кнопкой «Отказаться») и ставим копии. Обратно (режим 'meeting') — dropCopies снимает
// копии участников, событие организатора вызывающий превращает во встречу как раньше.
// Таблицы 306 нет — бросаем PersonalUnavailable: вызывающий откатывается на встречу.
import { systemDb } from '@/lib/db/clients';
import { bx } from '@/lib/bitrix/notify';
import { taskWebhook, writeOnce } from '@/features/repeat-kanban/engine/createDeal';
import { findCreatedEvent, isNotFound, sectionFor } from './calendar';
import { loadSettings } from './config';

export type CalEntity = 'session' | 'task' | 'meeting' | 'training';

export class PersonalUnavailable extends Error {}

const missing = (e: unknown) => (e as { code?: string })?.code === '42P01';

/** Режим personal включён и таблица копий есть. */
export async function personalMode(): Promise<boolean> {
  const { calendarMode } = await loadSettings();
  if (calendarMode !== 'personal') return false;
  try {
    await systemDb().query(`SELECT 1 FROM tasker_calendar_copies LIMIT 1`);
    return true;
  } catch (e) {
    if (missing(e)) return false;
    throw e;
  }
}

async function dropEvent(id: number, owner: string): Promise<void> {
  try { await bx(taskWebhook(), 'calendar.event.delete', { id, type: 'user', ownerId: Number(owner) }); }
  catch (e) { if (!isNotFound(e)) throw e; }
}

interface CopyRow { owner_bitrix_id: string; event_id: string }

async function copiesOf(entity: CalEntity, id: number): Promise<CopyRow[]> {
  try {
    return (await systemDb().query<CopyRow>(
      `SELECT owner_bitrix_id, event_id FROM tasker_calendar_copies WHERE entity_type = $1 AND entity_id = $2`, [entity, id])).rows;
  } catch (e) {
    if (missing(e)) return [];
    throw e;
  }
}

/**
 * Привести копии к составу owners (организатор первым). owners = [] — снять все (отмена).
 * fields — поля события без type/ownerId/is_meeting/attendees (name, description, from, to, timezone_*, location, rrule).
 * Возвращает id события в календаре организатора (host) или null.
 */
export async function syncPersonalCalendar(p: {
  entity: CalEntity; entityId: number; host: string | null; owners: string[];
  fields: Record<string, unknown>; marker: string; slot: Date;
  legacy: { id: number; owner: string | null } | null;
}): Promise<number | null> {
  const rows = await copiesOf(p.entity, p.entityId);
  // Проверка, что таблица есть (copiesOf глотает 42P01 — здесь нужно знать точно).
  if (!rows.length) {
    try { await systemDb().query(`SELECT 1 FROM tasker_calendar_copies LIMIT 1`); }
    catch (e) { if (missing(e)) throw new PersonalUnavailable('нет таблицы tasker_calendar_copies (миграция 306)'); throw e; }
  }
  // Переход со встречи-приглашения: удалить её (вместе с ней у участников пропадает «Отказаться»).
  const known = new Set(rows.map(r => Number(r.event_id)));
  if (p.legacy?.id && !known.has(p.legacy.id)) await dropEvent(p.legacy.id, p.legacy.owner ?? p.host ?? '0');

  const want = [...new Set(p.owners.filter(o => /^\d+$/.test(o) && Number(o) > 0))];
  const wantSet = new Set(want);
  for (const r of rows) {
    if (wantSet.has(r.owner_bitrix_id)) continue;
    await dropEvent(Number(r.event_id), r.owner_bitrix_id);
    await systemDb().query(`DELETE FROM tasker_calendar_copies WHERE entity_type = $1 AND entity_id = $2 AND owner_bitrix_id = $3`,
      [p.entity, p.entityId, r.owner_bitrix_id]);
  }
  const have = new Map(rows.map(r => [r.owner_bitrix_id, Number(r.event_id)]));
  let hostId: number | null = null;
  for (const owner of want) {
    const body = { ...p.fields, type: 'user', ownerId: Number(owner), is_meeting: 'N', private_event: 'N' };
    let id = have.get(owner) ?? null;
    if (id) {
      try { await bx(taskWebhook(), 'calendar.event.update', { id, ...body }); }
      catch (e) { if (!isNotFound(e)) throw e; id = null; } // удалили руками — поставим заново
    }
    // Событие прошлой попытки (ответ на add потерялся) — ищем по маркеру только у организатора: у участников это
    // N лишних запросов на каждую постановку, а дубль у участника при потере ответа — редкость и снимется отменой.
    if (!id && owner === p.host) {
      id = await findCreatedEvent(owner, p.slot, p.marker);
      if (id) await bx(taskWebhook(), 'calendar.event.update', { id, ...body });
    }
    if (!id) {
      const res = Number(await writeOnce<number>(taskWebhook(), 'calendar.event.add', { ...body, section: await sectionFor(owner) }));
      if (!Number.isInteger(res) || res <= 0) throw new Error('Битрикс не вернул id события календаря');
      id = res;
    }
    await systemDb().query(
      `INSERT INTO tasker_calendar_copies (entity_type, entity_id, owner_bitrix_id, event_id, updated_at) VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (entity_type, entity_id, owner_bitrix_id) DO UPDATE SET event_id = EXCLUDED.event_id, updated_at = now()`,
      [p.entity, p.entityId, owner, id]);
    if (owner === p.host) hostId = id;
  }
  return hostId;
}

/** Режим 'meeting': снять копии участников (событие keepEventId — организатора — остаётся, его правит вызывающий). */
export async function dropCopies(entity: CalEntity, id: number, keepEventId: number | null): Promise<void> {
  const rows = await copiesOf(entity, id);
  for (const r of rows) {
    if (keepEventId == null || Number(r.event_id) !== keepEventId) await dropEvent(Number(r.event_id), r.owner_bitrix_id);
  }
  if (rows.length) await systemDb().query(`DELETE FROM tasker_calendar_copies WHERE entity_type = $1 AND entity_id = $2`, [entity, id]);
}
