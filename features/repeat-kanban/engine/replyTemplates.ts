// Шаблоны ответов РОПа в окне задачи канбана повторных (ТЗ 03.12, п. 4; миграция 315 kanban_reply_templates).
// Каждый видит свои + публичные (с пометкой автора); публичные правит автор и модератор
// (action.repeat_kanban.templates_moderate). Вставка — уже с подставленными значениями (renderPlaceholders), текст можно
// поправить перед отправкой. До миграции таблицы нет — список пустой, ошибка только при сохранении.
import type { SessionUser } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';
import { systemDb } from '@/lib/db/clients';

export class ReplyTemplateError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export interface ReplyTemplate {
  id: number; name: string; body: string; isPublic: boolean;
  /** Автор: «вы» / имя / «Монолитика» (системный). */
  owner: string | null; mine: boolean; canEdit: boolean; sort: number;
}

const MAX_OWN = 40;
const missing = (e: unknown) => e instanceof Error && /relation .*kanban_reply_templates.* does not exist/i.test(e.message);

export const canModerate = (s: SessionUser) => hasPerm(s, 'action.repeat_kanban.templates_moderate');

type Row = { id: string; owner_user_id: string | null; owner_name: string | null; name: string; body: string; is_public: boolean; sort: number };

export async function listReplyTemplates(session: SessionUser, scope = 'repeat'): Promise<ReplyTemplate[]> {
  const mod = canModerate(session);
  try {
    const r = await systemDb().query<Row>(
      `SELECT id::text, owner_user_id::text, owner_name, name, body, is_public, sort FROM kanban_reply_templates
        WHERE $2 = ANY(scope) AND (owner_user_id = $1::uuid OR is_public)
        ORDER BY (owner_user_id = $1::uuid) DESC NULLS LAST, sort, id`, [session.id, scope]);
    return r.rows.map(x => {
      const mine = x.owner_user_id === session.id;
      return { id: Number(x.id), name: x.name, body: x.body, isPublic: x.is_public, sort: x.sort,
        owner: mine ? 'вы' : x.owner_name ?? 'Монолитика', mine, canEdit: mine || (x.is_public && mod) };
    });
  } catch (e) {
    if (missing(e)) return [];
    throw e;
  }
}

function clean(raw: Record<string, unknown>): { name: string; body: string; isPublic: boolean } {
  const name = typeof raw.name === 'string' ? raw.name.trim().replace(/\s+/g, ' ').slice(0, 60) : '';
  const body = typeof raw.body === 'string' ? raw.body.trim().slice(0, 3000) : '';
  if (name.length < 2) throw new ReplyTemplateError('Назовите шаблон');
  if (body.length < 3) throw new ReplyTemplateError('Напишите текст шаблона');
  return { name, body, isPublic: raw.isPublic === true };
}

/** Создать (id нет) или изменить шаблон. Чужой публичный — только модератор; чужой личный — никто. */
export async function saveReplyTemplate(session: SessionUser, raw: Record<string, unknown>): Promise<number> {
  const t = clean(raw);
  const db = systemDb();
  const id = Number(raw.id);
  try {
    if (Number.isInteger(id) && id > 0) {
      const cur = (await db.query<{ owner_user_id: string | null; is_public: boolean }>('SELECT owner_user_id::text, is_public FROM kanban_reply_templates WHERE id = $1', [id])).rows[0];
      if (!cur) throw new ReplyTemplateError('Шаблон не найден', 404);
      const mine = cur.owner_user_id === session.id;
      if (!mine && !(cur.is_public && canModerate(session))) throw new ReplyTemplateError('Чужой шаблон правит только автор или модератор', 403);
      await db.query(`UPDATE kanban_reply_templates SET name = $2, body = $3, is_public = $4, updated_at = now(), updated_by = $5 WHERE id = $1`,
        [id, t.name, t.body, t.isPublic, session.login]);
      return id;
    }
    const n = Number((await db.query<{ n: string }>('SELECT count(*)::text AS n FROM kanban_reply_templates WHERE owner_user_id = $1::uuid', [session.id])).rows[0]?.n ?? 0);
    if (n >= MAX_OWN) throw new ReplyTemplateError(`Не больше ${MAX_OWN} своих шаблонов`);
    const r = await db.query<{ id: string }>(
      `INSERT INTO kanban_reply_templates (owner_user_id, owner_name, name, body, is_public, sort, updated_by)
       VALUES ($1::uuid, $2, $3, $4, $5, $6, $7) RETURNING id::text`,
      [session.id, session.displayName ?? session.login, t.name, t.body, t.isPublic, (n + 1) * 10, session.login]);
    return Number(r.rows[0].id);
  } catch (e) {
    if (missing(e)) throw new ReplyTemplateError('Шаблоны ещё не включены на сервере (миграция 315)', 503);
    throw e;
  }
}

export async function deleteReplyTemplate(session: SessionUser, id: number): Promise<void> {
  const db = systemDb();
  try {
    const cur = (await db.query<{ owner_user_id: string | null; is_public: boolean }>('SELECT owner_user_id::text, is_public FROM kanban_reply_templates WHERE id = $1', [id])).rows[0];
    if (!cur) return;
    if (cur.owner_user_id !== session.id && !(cur.is_public && canModerate(session))) throw new ReplyTemplateError('Удалить чужой шаблон может только модератор', 403);
    await db.query('DELETE FROM kanban_reply_templates WHERE id = $1', [id]);
  } catch (e) {
    if (missing(e)) throw new ReplyTemplateError('Шаблоны ещё не включены на сервере (миграция 315)', 503);
    throw e;
  }
}
