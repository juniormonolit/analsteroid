// Закрытые задачи и история — из копии sa.bitrix_task_current (Roan, лаг ≤5 мин). Только то, чего нет в живом
// снимке (load.ts держит открытые + закрытые за 3 дня): при слиянии живая строка главнее.
// Только запросы (проекты снабжения): колонки «не запросов» — открытые задачи, их история не нужна.
// В копии нет наблюдателей/соисполнителей и чата — у таких строк видимость по исполнителю/постановщику/проекту,
// waitingManager = false (задача закрыта). Результаты — колонка results ([{ text, createdAt }]).
import { analyticsDb } from '@/lib/db/clients';
import { fetchDealGroups, fetchDeals, loadNames, personOf } from '@/features/big-deals-kanban/engine/enrich';
import type { BigDealInfo } from '@/features/big-deals-kanban/engine/types';
import type { LogistProjectRef, LogistResult } from './contract';
import { columnOf, cyclesOf, normStatus, parseTitle } from './mapper';
import { requestMetaOf } from './description';
import { logistPhones, logistSearchText } from './search';
import { dealUrl, fetchOutcomes, fetchStatusMoves, fetchUfKinds, taskUrl, type TaskCore } from './load';

const LIMIT = 2000;

interface Row {
  task_id: string; deal_id: string | null; title: string | null; status: number | null; group_id: number | null;
  responsible_id: string | null; created_by: string | null; created_at: Date; changed_at: Date | null;
  deadline_at: Date | null; closed_at: Date | null; results: { text?: string; createdAt?: string; createdBy?: string | number }[] | null;
  description: string | null;
}

export interface HistoryQuery {
  groupIds: number[];
  /** Закрыты в [closedFrom, closedTo). */
  closedFrom?: string; closedTo?: string;
  /** Постановщик (ЛК менеджера). */
  createdBy?: string;
  /** Сделка (вкладка сделки) — все статусы. */
  dealId?: number;
  /** Сделка продана/забракована в [outcomeFrom, outcomeTo) (вкладка «Сделки»). */
  outcomeFrom?: string; outcomeTo?: string;
  /** Только закрытые (по умолчанию да, кроме dealId). */
  closedOnly?: boolean;
  /** Плитки доски (17.12): закрыта, поставлена ИЛИ сделка получила исход в [from, to) — OR к остальным условиям периода. */
  touchedFrom?: string; touchedTo?: string;
}

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

export async function loadHistory(q: HistoryQuery, projects: Map<number, LogistProjectRef>): Promise<TaskCore[]> {
  if (!q.groupIds.length) return [];
  const where = ['NOT t.is_deleted', 't.group_id = ANY($1::int[])'];
  const params: unknown[] = [q.groupIds];
  const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
  if (q.closedOnly ?? q.dealId === undefined) where.push('t.status IN (5, 7)');
  if (q.closedFrom) where.push(`t.closed_at >= ${p(q.closedFrom)}::timestamptz`);
  if (q.closedTo) where.push(`t.closed_at < ${p(q.closedTo)}::timestamptz`);
  if (q.createdBy) where.push(`t.created_by::text = ${p(String(q.createdBy))}`);
  if (q.dealId) where.push(`t.deal_id = ${p(q.dealId)}`);
  if (q.touchedFrom && q.touchedTo) {
    const f = p(q.touchedFrom), to = p(q.touchedTo);
    where.push(`(t.closed_at >= ${f}::timestamptz AND t.closed_at < ${to}::timestamptz
      OR t.created_at >= ${f}::timestamptz AND t.created_at < ${to}::timestamptz
      OR EXISTS (SELECT 1 FROM sa.deals d WHERE d.deal_id = t.deal_id
                  AND coalesce(d.sold_at, d.lost_at) >= ${f}::timestamptz AND coalesce(d.sold_at, d.lost_at) < ${to}::timestamptz))`);
  }
  if (q.outcomeFrom || q.outcomeTo) {
    const c = ['d.deal_id = t.deal_id'];
    if (q.outcomeFrom) c.push(`coalesce(d.sold_at, d.lost_at) >= ${p(q.outcomeFrom)}::timestamptz`);
    if (q.outcomeTo) c.push(`coalesce(d.sold_at, d.lost_at) < ${p(q.outcomeTo)}::timestamptz`);
    where.push(`EXISTS (SELECT 1 FROM sa.deals d WHERE ${c.join(' AND ')})`);
  }
  const r = await analyticsDb().query<Row>(
    `SELECT t.task_id::text, t.deal_id::text, t.title, t.status, t.group_id, t.responsible_id::text, t.created_by::text,
            t.created_at, t.changed_at, t.deadline_at, t.closed_at, t.results, t.description
       FROM sa.bitrix_task_current t
      WHERE ${where.join(' AND ')}
      ORDER BY t.created_at DESC LIMIT ${LIMIT}`, params);
  return mapRows(r.rows, projects);
}

async function mapRows(rows: Row[], projects: Map<number, LogistProjectRef>): Promise<TaskCore[]> {
  if (!rows.length) return [];
  const dealIds = rows.map(x => Number(x.deal_id)).filter(x => x > 0);
  const ids = rows.map(x => Number(x.task_id));
  const minCreated = rows.reduce((m, x) => Math.min(m, new Date(x.created_at).getTime()), Date.now());
  const [deals, outcomes, moves, ufKinds, dealGroups] = await Promise.all([
    // Сделки из Битрикса — только для небольших выборок (вкладка сделки, ЛК): на доске периода хватает sa.deals.
    dealIds.length <= 200 ? fetchDeals(dealIds).catch(() => new Map<number, BigDealInfo>()) : Promise.resolve(new Map<number, BigDealInfo>()),
    fetchOutcomes(dealIds),
    fetchStatusMoves(ids, new Date(minCreated - 86400_000).toISOString()),
    loadNames(rows.flatMap(x => [x.responsible_id, x.created_by]).filter((v): v is string => !!v)),
    fetchUfKinds(ids),
    // Поиск «по всем параметрам» (17.12): товары и товарные группы сделок; БД не ответила — ищем без них.
    fetchDealGroups(dealIds).catch(() => null),
  ]).then(([d, o, m, , k, g]) => [d, o, m, k, g] as const);
  return rows.map(x => {
    const id = Number(x.task_id);
    const groupId = Number(x.group_id) || 0;
    const status = normStatus(x.status);
    const dealId = Number(x.deal_id) || null;
    const d = dealId ? deals.get(dealId) : undefined;
    const o = dealId ? outcomes?.get(dealId) : undefined;
    const results: LogistResult[] = (Array.isArray(x.results) ? x.results : [])
      .filter(v => v?.text?.trim())
      .map(v => ({ text: String(v.text).trim(), at: iso(v.createdAt ?? null), authorId: v.createdBy != null ? String(v.createdBy) : null }))
      .sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')));
    const proj = projects.get(groupId);
    const deadlineAt = iso(x.deadline_at);
    const meta = requestMetaOf(x.description);
    return {
      id, url: taskUrl(groupId, id),
      section: 'request' as const, requestKind: ufKinds.get(id) ?? meta.kind, goodsSum: meta.goodsSum,
      project: { id: groupId, name: proj?.name ?? `Проект ${groupId}`, region: proj?.region ?? null },
      title: parseTitle(x.title),
      deal: dealId ? {
        id: dealId, url: dealUrl(dealId), title: d?.title ?? null, amount: d ? d.amount : null, soldAmount: o?.amount ?? null, stageName: d?.stageName ?? null,
        outcome: o?.outcome ?? null, outcomeAt: o?.at ?? null,
      } : null,
      client: d?.title || null,
      manager: personOf(x.created_by), logist: personOf(x.responsible_id),
      auditors: [], accomplices: [],
      bxStatus: status, column: columnOf(status), taskControl: true,
      deadlineAt, overdue: false,
      createdAt: iso(x.created_at)!, changedAt: iso(x.changed_at), closedAt: iso(x.closed_at), activityAt: iso(x.changed_at),
      cycles: cyclesOf(moves ? moves.get(id) ?? [] : null),
      waitingManager: false,
      result: results.at(-1) ?? null,
      source: 'history' as const,
      search: logistSearchText({ description: x.description, result: results.at(-1)?.text, products: dealId ? dealGroups?.get(dealId)?.products : [], groups: dealId ? dealGroups?.get(dealId)?.all : [] }) || undefined,
      phones: logistPhones([x.title, x.description]),
    } satisfies TaskCore;
  });
}

/** Слить живые и исторические строки: живая главнее (копия отстаёт). */
export function mergeLive(live: TaskCore[], hist: TaskCore[]): TaskCore[] {
  const seen = new Set(live.map(t => t.id));
  return [...live, ...hist.filter(t => !seen.has(t.id))];
}
