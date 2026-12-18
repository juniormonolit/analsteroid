// Общая библиотека шаблонов: хранение и права (миграция 335; контракт — library.ts).
// Права: свои шаблоны и личные теги видит и правит только автор; публичные видят все, правят автор и модератор
// (action.templates.moderate); системные (owner NULL) и общие теги — только модератор; базовые теги ЧЛ/ЮЛ не меняет никто.
// Перенос «Мои шаблоны вопросов» больших (users.ui_prefs.bigDealsTemplates) — лениво, при первом чтении библиотеки
// человеком (migrateBigTemplates); JSON остаётся резервом, отметка — ui_prefs.templatesMigrated.
import type { PoolClient } from 'pg';
import type { SessionUser } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';
import { systemDb } from '@/lib/db/clients';
import { DEFAULT_TEMPLATES, LEGACY_DEFAULT_IDS, TEMPLATES_REV, upgradeTemplates, type BigQuestionTemplate } from '@/features/big-deals-kanban/engine/templateDefaults';
import { cleanTemplates } from '@/features/big-deals-kanban/engine/templates';
import {
  BODY_MAX, MAX_OWN_TAGS, MAX_OWN_TEMPLATES, NAME_MAX, TAG_MAX, baseTagByName,
  type LibTag, type LibTemplate, type LibraryResponse, type TemplateKind,
} from './library';

export class TemplateLibError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

export const canModerateTemplates = (s: SessionUser) => hasPerm(s, 'action.templates.moderate');

/** Таблиц ещё нет (миграция 335 не накачена) — библиотека пустая, ошибка только при записи. */
const missing = (e: unknown) => e instanceof Error && /relation .*(template_tags|template_tag_links|kanban_reply_templates).* does not exist|column .*(kind|legacy_key).* does not exist/i.test(e.message);
const NOT_READY = 'Шаблоны ещё не включены на сервере (миграция 335)';

type TagRow = { id: string; owner_user_id: string | null; name: string; system_key: string | null };
type TplRow = { id: string; owner_user_id: string | null; owner_name: string | null; name: string; body: string; kind: string; is_public: boolean; sort: number; author_tags: string[]; my_tags: string[] };

function tagOf(r: TagRow, me: string, mod: boolean): LibTag {
  const kind = r.system_key ? 'base' : r.owner_user_id ? 'own' : 'common';
  return {
    id: Number(r.id), name: r.name, kind, systemKey: r.system_key === 'chl' || r.system_key === 'ul' ? r.system_key : null,
    canEdit: kind === 'own' ? r.owner_user_id === me : kind === 'common' ? mod : false,
  };
}

async function visibleTags(session: SessionUser): Promise<LibTag[]> {
  const mod = canModerateTemplates(session);
  const r = await systemDb().query<TagRow>(
    `SELECT id::text, owner_user_id::text, name, system_key FROM template_tags
      WHERE owner_user_id IS NULL OR owner_user_id = $1::uuid
      ORDER BY (system_key IS NULL), (owner_user_id IS NOT NULL), sort, lower(name), id`, [session.id]);
  return r.rows.map(x => tagOf(x, session.id, mod));
}

export async function loadLibrary(session: SessionUser): Promise<LibraryResponse> {
  const mod = canModerateTemplates(session);
  try {
    await migrateBigTemplates(session).catch(e => { if (!missing(e)) console.warn('[templates] перенос шаблонов больших:', e instanceof Error ? e.message : e); });
    const [tags, r] = await Promise.all([
      visibleTags(session),
      systemDb().query<TplRow>(
        `SELECT t.id::text, t.owner_user_id::text, t.owner_name, t.name, t.body, t.kind, t.is_public, t.sort,
                COALESCE(array_agg(l.tag_id::text) FILTER (WHERE l.tag_id IS NOT NULL AND l.user_id IS NULL), '{}') AS author_tags,
                COALESCE(array_agg(l.tag_id::text) FILTER (WHERE l.user_id = $1::uuid), '{}') AS my_tags
           FROM kanban_reply_templates t LEFT JOIN template_tag_links l ON l.template_id = t.id
          WHERE t.owner_user_id = $1::uuid OR t.is_public
          GROUP BY t.id
          ORDER BY (t.owner_user_id = $1::uuid) DESC NULLS LAST, t.sort, t.id`, [session.id]),
    ]);
    const vis = new Set(tags.map(t => t.id));
    const templates: LibTemplate[] = r.rows.map(x => {
      const mine = x.owner_user_id === session.id;
      const author = x.author_tags.map(Number).filter(id => vis.has(id));
      const my = x.my_tags.map(Number).filter(id => vis.has(id));
      return {
        id: Number(x.id), name: x.name, body: x.body, kind: x.kind === 'questions' ? 'questions' : 'text', isPublic: x.is_public, sort: x.sort,
        owner: mine ? 'вы' : x.owner_name ?? 'Монолитика', mine, system: x.owner_user_id === null, canEdit: mine || (x.is_public && mod),
        tagIds: [...new Set([...author, ...my])], myTagIds: my,
      };
    });
    return { templates, tags, canModerate: mod };
  } catch (e) {
    if (missing(e)) return { templates: [], tags: [], canModerate: mod };
    throw e;
  }
}

// ── шаблоны ──────────────────────────────────────────────────────────────────

export function cleanTemplate(raw: Record<string, unknown>): { name: string; body: string; kind: TemplateKind; isPublic: boolean; tagIds: number[] } {
  const name = typeof raw.name === 'string' ? raw.name.trim().replace(/\s+/g, ' ').slice(0, NAME_MAX) : '';
  const kind: TemplateKind = raw.kind === 'questions' ? 'questions' : 'text';
  let body = typeof raw.body === 'string' ? raw.body.replace(/\r/g, '').trim().slice(0, BODY_MAX) : '';
  if (kind === 'questions') body = body.split('\n').map(s => s.replace(/^\s*\d{1,2}[.)]\s*/, '').trim()).filter(Boolean).join('\n');
  if (name.length < 2) throw new TemplateLibError('Назовите шаблон');
  if (body.length < 3) throw new TemplateLibError(kind === 'questions' ? 'Добавьте хотя бы один вопрос' : 'Напишите текст шаблона');
  const tagIds = Array.isArray(raw.tagIds) ? [...new Set(raw.tagIds.map(Number).filter(n => Number.isInteger(n) && n > 0))].slice(0, 20) : [];
  return { name, body, kind, isPublic: raw.isPublic === true, tagIds };
}

/** Теги, которые смотрящий может поставить: автор своего шаблона — любые видимые; на чужом (модератор) или своей
 *  личной пометкой — базовые и общие, плюс свои личные только для личной пометки. */
async function allowedTagIds(session: SessionUser, opts: { authorOfOther: boolean }): Promise<Set<number>> {
  const tags = await visibleTags(session);
  return new Set(tags.filter(t => !(opts.authorOfOther && t.kind === 'own')).map(t => t.id));
}

async function setLinks(db: PoolClient, templateId: number, userId: string | null, tagIds: number[]): Promise<void> {
  await db.query(`DELETE FROM template_tag_links WHERE template_id = $1 AND user_id IS NOT DISTINCT FROM $2::uuid`, [templateId, userId]);
  if (tagIds.length) {
    await db.query(`INSERT INTO template_tag_links (template_id, tag_id, user_id) SELECT $1, unnest($2::bigint[]), $3::uuid ON CONFLICT DO NOTHING`,
      [templateId, tagIds, userId]);
  }
}

async function tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await systemDb().connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** Создать (id нет) или изменить шаблон вместе с тегами автора. */
export async function saveTemplate(session: SessionUser, raw: Record<string, unknown>): Promise<number> {
  const t = cleanTemplate(raw);
  const id = Number(raw.id);
  const mod = canModerateTemplates(session);
  try {
    return await tx(async c => {
      if (Number.isInteger(id) && id > 0) {
        const cur = (await c.query<{ owner_user_id: string | null; is_public: boolean }>('SELECT owner_user_id::text, is_public FROM kanban_reply_templates WHERE id = $1 FOR UPDATE', [id])).rows[0];
        if (!cur) throw new TemplateLibError('Шаблон не найден', 404);
        const mine = cur.owner_user_id === session.id;
        if (!mine && !(cur.is_public && mod)) throw new TemplateLibError('Чужой шаблон правит только автор или модератор', 403);
        const allowed = await allowedTagIds(session, { authorOfOther: !mine });
        // Системный (owner NULL) остаётся публичным: снять галочку значит спрятать его от всех — для этого есть «Удалить».
        await c.query(`UPDATE kanban_reply_templates SET name = $2, body = $3, kind = $4, is_public = $5, updated_at = now(), updated_by = $6 WHERE id = $1`,
          [id, t.name, t.body, t.kind, cur.owner_user_id === null ? true : t.isPublic, session.login]);
        await setLinks(c, id, null, t.tagIds.filter(x => allowed.has(x)));
        return id;
      }
      const n = Number((await c.query<{ n: string }>('SELECT count(*)::text AS n FROM kanban_reply_templates WHERE owner_user_id = $1::uuid', [session.id])).rows[0]?.n ?? 0);
      if (n >= MAX_OWN_TEMPLATES) throw new TemplateLibError(`Не больше ${MAX_OWN_TEMPLATES} своих шаблонов`);
      const r = await c.query<{ id: string }>(
        `INSERT INTO kanban_reply_templates (owner_user_id, owner_name, name, body, kind, is_public, sort, updated_by)
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8) RETURNING id::text`,
        [session.id, session.displayName ?? session.login, t.name, t.body, t.kind, t.isPublic, (n + 1) * 10, session.login]);
      const newId = Number(r.rows[0].id);
      const allowed = await allowedTagIds(session, { authorOfOther: false });
      await setLinks(c, newId, null, t.tagIds.filter(x => allowed.has(x)));
      return newId;
    });
  } catch (e) {
    if (missing(e)) throw new TemplateLibError(NOT_READY, 503);
    throw e;
  }
}

export async function deleteTemplate(session: SessionUser, id: number): Promise<void> {
  try {
    const cur = (await systemDb().query<{ owner_user_id: string | null; is_public: boolean }>('SELECT owner_user_id::text, is_public FROM kanban_reply_templates WHERE id = $1', [id])).rows[0];
    if (!cur) return;
    if (cur.owner_user_id !== session.id && !(cur.is_public && canModerateTemplates(session))) throw new TemplateLibError('Удалить чужой шаблон может только модератор', 403);
    await systemDb().query('DELETE FROM kanban_reply_templates WHERE id = $1', [id]);
  } catch (e) {
    if (missing(e)) throw new TemplateLibError(NOT_READY, 503);
    throw e;
  }
}

/** Личная раскладка чужого публичного шаблона по тегам (автор и модератор правят теги через saveTemplate). */
export async function setMyTemplateTags(session: SessionUser, templateId: number, rawTagIds: unknown): Promise<void> {
  const tagIds = Array.isArray(rawTagIds) ? [...new Set(rawTagIds.map(Number).filter(n => Number.isInteger(n) && n > 0))].slice(0, 20) : [];
  try {
    const cur = (await systemDb().query<{ owner_user_id: string | null; is_public: boolean }>('SELECT owner_user_id::text, is_public FROM kanban_reply_templates WHERE id = $1', [templateId])).rows[0];
    if (!cur || !(cur.is_public || cur.owner_user_id === session.id)) throw new TemplateLibError('Шаблон не найден', 404);
    const allowed = await allowedTagIds(session, { authorOfOther: false });
    await tx(c => setLinks(c, templateId, session.id, tagIds.filter(x => allowed.has(x))));
  } catch (e) {
    if (missing(e)) throw new TemplateLibError(NOT_READY, 503);
    throw e;
  }
}

// ── теги ─────────────────────────────────────────────────────────────────────

export function cleanTagName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ').slice(0, TAG_MAX) : '';
  if (name.length < 1) throw new TemplateLibError('Назовите тег');
  return name;
}

/** Создать / переименовать тег. common — общий для всех (только модератор). Базовые ЧЛ/ЮЛ не трогаются. */
export async function saveTag(session: SessionUser, raw: Record<string, unknown>): Promise<number> {
  const name = cleanTagName(raw.name);
  const id = Number(raw.id);
  const mod = canModerateTemplates(session);
  const db = systemDb();
  try {
    if (Number.isInteger(id) && id > 0) {
      const cur = (await db.query<TagRow>('SELECT id::text, owner_user_id::text, name, system_key FROM template_tags WHERE id = $1', [id])).rows[0];
      if (!cur) throw new TemplateLibError('Тег не найден', 404);
      if (!tagOf(cur, session.id, mod).canEdit) throw new TemplateLibError(cur.system_key ? 'Базовые теги ЧЛ и ЮЛ не переименовываются' : 'Этот тег правит только его владелец или модератор', 403);
      await db.query('UPDATE template_tags SET name = $2, updated_at = now(), updated_by = $3 WHERE id = $1', [id, name, session.login]);
      return id;
    }
    const common = raw.common === true;
    if (common && !mod) throw new TemplateLibError('Общие теги для всех заводит модератор шаблонов', 403);
    if (!common) {
      const n = Number((await db.query<{ n: string }>('SELECT count(*)::text AS n FROM template_tags WHERE owner_user_id = $1::uuid', [session.id])).rows[0]?.n ?? 0);
      if (n >= MAX_OWN_TAGS) throw new TemplateLibError(`Не больше ${MAX_OWN_TAGS} своих тегов`);
    }
    const r = await db.query<{ id: string }>(
      `INSERT INTO template_tags (owner_user_id, name, sort, updated_by) VALUES ($1::uuid, $2, 100, $3) RETURNING id::text`,
      [common ? null : session.id, name, session.login]);
    return Number(r.rows[0].id);
  } catch (e) {
    if ((e as { code?: string })?.code === '23505') throw new TemplateLibError(`Тег «${name}» уже есть`);
    if (missing(e)) throw new TemplateLibError(NOT_READY, 503);
    throw e;
  }
}

/** Удалить тег (шаблоны остаются, теряют только этот тег). */
export async function deleteTag(session: SessionUser, id: number): Promise<void> {
  const db = systemDb();
  try {
    const cur = (await db.query<TagRow>('SELECT id::text, owner_user_id::text, name, system_key FROM template_tags WHERE id = $1', [id])).rows[0];
    if (!cur) return;
    if (!tagOf(cur, session.id, canModerateTemplates(session)).canEdit) throw new TemplateLibError(cur.system_key ? 'Базовые теги ЧЛ и ЮЛ не удаляются' : 'Этот тег удаляет только его владелец или модератор', 403);
    await db.query('DELETE FROM template_tags WHERE id = $1', [id]);
  } catch (e) {
    if (missing(e)) throw new TemplateLibError(NOT_READY, 503);
    throw e;
  }
}

// ── перенос «Мои шаблоны вопросов» больших ───────────────────────────────────

/** Что переносить из сохранённого набора больших: то же, что окно больших показывало (догон ревизий, прежний стартовый
 *  набор → нынешний), минус шаблоны, совпадающие со стартовым набором (он теперь общий, миграция 335). Чистая — тест. */
export function bigTemplatesToMigrate(saved: unknown, rev: number): BigQuestionTemplate[] {
  if (saved === null || saved === undefined) return [];
  let list: BigQuestionTemplate[];
  try { list = cleanTemplates(saved); } catch { return []; }
  if (!list.length || list.every(t => LEGACY_DEFAULT_IDS.has(t.id))) return [];
  if (rev < TEMPLATES_REV) list = upgradeTemplates(list, rev);
  const same = (a: BigQuestionTemplate, b: BigQuestionTemplate) => a.name === b.name && a.questions.join('\n') === b.questions.join('\n');
  return list.filter(t => !DEFAULT_TEMPLATES.some(d => same(d, t)));
}

async function migrateBigTemplates(session: SessionUser): Promise<void> {
  const db = systemDb();
  const r = await db.query<{ t: unknown; rev: unknown; done: unknown }>(
    `SELECT ui_prefs->'bigDealsTemplates' AS t, ui_prefs->'bigDealsTemplatesRev' AS rev, ui_prefs->'templatesMigrated' AS done FROM users WHERE id = $1`, [session.id]);
  const row = r.rows[0];
  if (!row || row.done === true) return;
  const list = bigTemplatesToMigrate(row.t, typeof row.rev === 'number' ? row.rev : 1);
  await tx(async c => {
    if (list.length) {
      const tags = (await c.query<{ id: string; system_key: string }>(`SELECT id::text, system_key FROM template_tags WHERE system_key IS NOT NULL`)).rows;
      const tagId = new Map(tags.map(x => [x.system_key, Number(x.id)]));
      for (const [i, t] of list.entries()) {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO kanban_reply_templates (owner_user_id, owner_name, name, body, kind, is_public, sort, legacy_key, updated_by)
           VALUES ($1::uuid, $2, $3, $4, 'questions', false, $5, $6, 'перенос из больших')
           ON CONFLICT (owner_user_id, legacy_key) WHERE legacy_key IS NOT NULL DO NOTHING RETURNING id::text`,
          [session.id, session.displayName ?? session.login, t.name.slice(0, NAME_MAX), t.questions.join('\n').slice(0, BODY_MAX), 5 + i, `big:${t.id}`]);
        const base = baseTagByName(t.name);
        const tid = base ? tagId.get(base) : undefined;
        if (ins.rows[0] && tid) await c.query(`INSERT INTO template_tag_links (template_id, tag_id, user_id) VALUES ($1, $2, NULL) ON CONFLICT DO NOTHING`, [Number(ins.rows[0].id), tid]);
      }
    }
    await c.query(`UPDATE users SET ui_prefs = jsonb_set(COALESCE(ui_prefs, '{}'::jsonb), '{templatesMigrated}', 'true'::jsonb) WHERE id = $1`, [session.id]);
  });
}
