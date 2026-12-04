// Шаблоны ответов логистов — хранение (system: logist_reply_templates, миграция 314) + проверка прав перед записью.
// Права — engine/templates/access.ts поверх logistScope (engine/org/scope.ts). Каждая запись сначала читает
// шаблон и проверяет canEditTemplate — не доверяем id из запроса.
import { systemDb } from '@/lib/db/clients';
import {
  canEditTemplate, canManagePersonal, canManageShared, canUseTemplates, groupIdsDenied, sharedVisibleTo,
  type TemplateScopeCtx,
} from './access';
import { TemplateError } from './validate';
import {
  MAX_PERSONAL_TEMPLATES, MAX_SHARED_TEMPLATES,
  type LogistTemplate, type TemplateInput, type TemplateKind, type TemplateProject, type TemplateScope,
} from './types';

interface Row {
  id: number; scope: TemplateScope; kind: TemplateKind; name: string; body: string; group_ids: number[] | null;
  owner_bitrix_id: string | null; sort_order: number; active: boolean; updated_at: Date;
}

const COLS = 'id, scope, kind, name, body, group_ids, owner_bitrix_id, sort_order, active, updated_at';

function toTemplate(r: Row): LogistTemplate {
  return {
    id: Number(r.id), scope: r.scope, kind: r.kind, name: r.name, body: r.body,
    groupIds: (r.group_ids ?? []).map(Number), ownerBitrixId: r.owner_bitrix_id,
    sortOrder: Number(r.sort_order), active: r.active, updatedAt: new Date(r.updated_at).toISOString(),
  };
}

function forbidden(msg = 'Нет прав на шаблоны'): TemplateError { return new TemplateError(msg, 403); }

export interface ListOptions {
  /** true — экран управления: общие, которые смотрящий может вести, вместе с неактивными; личные — тоже с неактивными. */
  manage?: boolean;
  /** Окно ответа по конкретной задаче: общие — только подходящие её проекту. */
  groupId?: number | null;
  kind?: TemplateKind;
}

/** Общие (видимые смотрящему) + его личные. Порядок: общие, потом личные; внутри — sort_order, id. */
export async function listTemplates(s: TemplateScopeCtx, o: ListOptions = {}): Promise<LogistTemplate[]> {
  if (!canUseTemplates(s)) throw forbidden();
  const r = await systemDb().query<Row>(
    `SELECT ${COLS} FROM logist_reply_templates
      WHERE (scope = 'shared' OR (scope = 'personal' AND owner_bitrix_id = $1))
        AND ($2::text IS NULL OR kind = $2)
      ORDER BY CASE scope WHEN 'shared' THEN 0 ELSE 1 END, sort_order, id`,
    [s.me, o.kind ?? null]);
  return r.rows.map(toTemplate)
    .filter(t => {
      if (o.manage) return t.scope === 'personal' || canEditTemplate(s, t) || (t.active && sharedVisibleTo(t, s));
      if (!t.active) return false;
      return t.scope === 'personal' || sharedVisibleTo(t, s, o.groupId);
    })
    .map(t => ({ ...t, canEdit: canEditTemplate(s, t) }));
}

async function getRow(id: number): Promise<LogistTemplate | null> {
  const r = await systemDb().query<Row>(`SELECT ${COLS} FROM logist_reply_templates WHERE id = $1`, [id]);
  return r.rows[0] ? toTemplate(r.rows[0]) : null;
}

/** Шаблон, который смотрящий вправе видеть (для рендера по id). Чужие личные — как несуществующие. */
export async function getVisibleTemplate(s: TemplateScopeCtx, id: number): Promise<LogistTemplate> {
  if (!canUseTemplates(s)) throw forbidden();
  const t = await getRow(id);
  if (!t || (t.scope === 'personal' && t.ownerBitrixId !== s.me)) throw new TemplateError('Шаблон не найден', 404);
  if (t.scope === 'shared' && !t.active && !canEditTemplate(s, t)) throw new TemplateError('Шаблон не найден', 404);
  return t;
}

export async function createTemplate(s: TemplateScopeCtx, input: TemplateInput, actorId: string): Promise<LogistTemplate> {
  if (input.scope === 'shared' && !canManageShared(s)) throw forbidden('Общие шаблоны ведёт руководитель логистов');
  if (input.scope === 'personal' && !canManagePersonal(s)) throw forbidden('Личные шаблоны — только для логистов с привязкой к Битриксу');
  const denied = groupIdsDenied(s, input.scope, input.groupIds);
  if (denied) throw forbidden(denied);
  const owner = input.scope === 'personal' ? s.me : null;
  const db = systemDb();
  const cnt = await db.query<{ n: number; mx: number | null }>(
    `SELECT count(*)::int AS n, max(sort_order) AS mx FROM logist_reply_templates
      WHERE scope = $1 AND owner_bitrix_id IS NOT DISTINCT FROM $2`, [input.scope, owner]);
  const limit = input.scope === 'personal' ? MAX_PERSONAL_TEMPLATES : MAX_SHARED_TEMPLATES;
  if ((cnt.rows[0]?.n ?? 0) >= limit) throw new TemplateError(`Не больше ${limit} шаблонов`);
  const r = await db.query<Row>(
    `INSERT INTO logist_reply_templates (scope, kind, name, body, group_ids, owner_bitrix_id, sort_order, active, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5::int[], $6, $7, $8, $9, $9) RETURNING ${COLS}`,
    [input.scope, input.kind, input.name, input.body, input.groupIds, owner, (cnt.rows[0]?.mx ?? 0) + 10, input.active, actorId]);
  return toTemplate(r.rows[0]);
}

export async function updateTemplate(
  s: TemplateScopeCtx, id: number, patch: Partial<Omit<TemplateInput, 'scope'>>, actorId: string,
): Promise<LogistTemplate> {
  const cur = await getRow(id);
  if (!cur || (cur.scope === 'personal' && cur.ownerBitrixId !== s.me)) throw new TemplateError('Шаблон не найден', 404);
  if (!canEditTemplate(s, cur)) throw forbidden('Этот шаблон ведёт руководитель логистов');
  const groupIds = cur.scope === 'personal' ? [] : (patch.groupIds ?? cur.groupIds);
  if (patch.groupIds) {
    const denied = groupIdsDenied(s, cur.scope, groupIds);
    if (denied) throw forbidden(denied);
  }
  const r = await systemDb().query<Row>(
    `UPDATE logist_reply_templates SET kind = $2, name = $3, body = $4, group_ids = $5::int[], active = $6,
            updated_by = $7, updated_at = now()
      WHERE id = $1 RETURNING ${COLS}`,
    [id, patch.kind ?? cur.kind, patch.name ?? cur.name, patch.body ?? cur.body, groupIds,
      patch.active ?? cur.active, actorId]);
  return toTemplate(r.rows[0]);
}

export async function deleteTemplate(s: TemplateScopeCtx, id: number): Promise<void> {
  const cur = await getRow(id);
  if (!cur || (cur.scope === 'personal' && cur.ownerBitrixId !== s.me)) throw new TemplateError('Шаблон не найден', 404);
  if (!canEditTemplate(s, cur)) throw forbidden('Этот шаблон ведёт руководитель логистов');
  await systemDb().query('DELETE FROM logist_reply_templates WHERE id = $1', [id]);
}

/** Новый порядок шаблонов одного раздела. Все id должны быть доступны смотрящему на правку; остальные не трогаем. */
export async function reorderTemplates(s: TemplateScopeCtx, scope: TemplateScope, ids: number[], actorId: string): Promise<void> {
  if (scope === 'shared' && !canManageShared(s)) throw forbidden('Общие шаблоны ведёт руководитель логистов');
  if (scope === 'personal' && !canManagePersonal(s)) throw forbidden();
  const r = await systemDb().query<Row>(`SELECT ${COLS} FROM logist_reply_templates WHERE id = ANY($1::int[])`, [ids]);
  const byId = new Map(r.rows.map(x => [Number(x.id), toTemplate(x)]));
  for (const id of ids) {
    const t = byId.get(id);
    if (!t || t.scope !== scope || (t.scope === 'personal' && t.ownerBitrixId !== s.me)) throw new TemplateError('Шаблон не найден', 404);
    if (!canEditTemplate(s, t)) throw forbidden('В списке есть шаблон, который вы не ведёте');
  }
  // Позиции раздаём из уже занятых этими шаблонами слотов (по возрастанию): чужие шаблоны раздела (другие проекты)
  // сохраняют свои места, а переставленные встают в слоты друг друга.
  const slots = [...byId.values()].map(t => t.sortOrder).sort((a, b) => a - b);
  const uniq = slots.every((v, i) => i === 0 || v !== slots[i - 1]);
  const orders = uniq ? slots : ids.map((_, i) => (slots[0] ?? 0) + i);
  await systemDb().query(
    `UPDATE logist_reply_templates t SET sort_order = v.o, updated_by = $3, updated_at = now()
       FROM unnest($1::int[], $2::int[]) AS v(id, o) WHERE t.id = v.id`,
    [ids, orders, actorId]);
}

/** Проекты, которыми смотрящий может ограничить общий шаблон: all — все проекты снабжения, руководитель — свои.
 *  Названия — из очередей черновика (logist_queues: group_id ↔ проект), пока оргструктура v2 не даст свои. */
export async function listProjects(s: TemplateScopeCtx): Promise<TemplateProject[]> {
  if (!canManageShared(s)) return [];
  try {
    const r = await systemDb().query<{ group_id: number; name: string }>(
      'SELECT DISTINCT ON (group_id) group_id, name FROM logist_queues ORDER BY group_id, active DESC, id');
    return r.rows
      .map(x => ({ groupId: Number(x.group_id), name: x.name }))
      .filter(p => s.all || s.groupIds.has(p.groupId))
      .sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  } catch (e) {
    console.warn('[logist templates] проекты:', e instanceof Error ? e.message : e);
    return [...s.groupIds].map(g => ({ groupId: g, name: `Проект ${g}` }));
  }
}
