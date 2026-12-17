// Окно задачи Задачника по сделке — то же, что у больших чеков (ТЗ 08.12 «единый канбан», этап 2): блок «Сделка»
// (DealSection, свежий crm.deal.get), вкладки «Звонки и ИИ» и «Клиент». Доступ — как к самой задаче (canTouchTask),
// заказчик — из сделки задачи, а не из запроса: по чужому id клиента звонки отсюда не прочитать.
import type { SessionUser } from '@/lib/auth/session';
import type { SessionScope } from '@/lib/org/sessionScope';
import type { ClientRef } from '@/features/client-module/engine/types';
import { fetchDealCard, fetchDealTaskList } from '@/features/big-deals-kanban/engine/taskDetails';
import type { BigDealCard } from '@/features/big-deals-kanban/engine/taskDetails';
import type { BigDealInfo, BigRelatedTask } from '@/features/big-deals-kanban/engine/types';
import { dealStageNames } from '@/features/big-deals-kanban/engine/enrich';
import { TaskerError } from './config';
import { getTaskRow, type TaskRow } from './repo';
import { canTouchTask } from './patch';
import { dealUrl, loadDealSnapshots } from './dealTasks';
import { loadDealsLive } from './board';

export interface TaskerDealWindow {
  /** Поля сделки для DealSection; null — Битрикс не отдал. */
  card: BigDealCard | null;
  info: BigDealInfo;
  contactId: number | null;
  companyId: number | null;
  /** Все задачи сделки (задача БЧ, повторки, запросы логисту, «есть дешевле»…) кроме самой задачи окна — вкладки над
   *  чатом, как в окне БЧ (17.12). null — Битрикс не отдал список. */
  related?: BigRelatedTask[] | null;
}

/** Задача по сделке, видимая смотрящему → строка и id сделки. */
export async function dealTaskForViewer(session: SessionUser, scope: SessionScope, taskId: number): Promise<{ row: TaskRow; dealId: number }> {
  const row = await getTaskRow(taskId);
  if (!row || !canTouchTask(session, scope, row)) throw new TaskerError('Задача не найдена', 'forbidden', 404);
  const dealId = Number(row.deal_id) || 0;
  if (row.kind !== 'deal' || !dealId) throw new TaskerError('У задачи нет сделки', 'bad_request', 404);
  return { row, dealId };
}

export async function loadDealWindow(session: SessionUser, scope: SessionScope, taskId: number): Promise<TaskerDealWindow> {
  const { row, dealId } = await dealTaskForViewer(session, scope, taskId);
  const [bx, snaps, live, names, related] = await Promise.all([
    fetchDealCard(dealId).catch(e => { console.warn('[tasker deal window] crm.deal.get:', e instanceof Error ? e.message : e); return null; }),
    loadDealSnapshots([dealId]).catch(() => new Map()),
    loadDealsLive([dealId]),
    // Цвет стадии для чипа в шапке (как у больших); справочник стадий кэшируется на час.
    dealStageNames().catch(() => null),
    fetchDealTaskList(dealId, Number(row.bitrix_task_id) || null).catch(e => { console.warn('[tasker deal window] задачи сделки:', e instanceof Error ? e.message : e); return null; }),
  ]);
  const s = snaps.get(dealId);
  const l = live?.get(dealId) ?? null;
  const contactId = bx?.contactId ?? l?.contactId ?? null;
  const companyId = bx?.companyId ?? l?.companyId ?? null;
  const info: BigDealInfo = {
    id: dealId,
    title: s?.title ?? `Сделка #${dealId}`,
    amount: bx?.card.amount ?? l?.amount ?? s?.amount ?? 0,
    stageId: s?.stageId ?? bx?.card.stageId ?? '',
    stageName: s?.stage ?? l?.stage ?? '—',
    stageColor: (bx?.card.stageId && names?.get(bx.card.stageId)?.color) || null,
    closed: l?.closed ?? (s?.soldAt ? 'won' : s?.lostAt ? 'lost' : null),
    assigned: s?.managerId ? { id: String(s.managerId), name: s.managerName ?? `#${s.managerId}` } : null,
    nextActivity: l?.nextActivity ?? null,
    stageAt: bx?.card.stageAt ?? s?.stageSince ?? null,
    contactId,
    companyId,
    url: s?.url ?? dealUrl(dealId),
  };
  return { card: bx?.card ?? null, info, contactId, companyId, related };
}

/** Заказчик сделки задачи (компания, иначе контакт); null — у сделки нет заказчика. */
export async function dealTaskClientRef(session: SessionUser, scope: SessionScope, taskId: number): Promise<ClientRef | null> {
  const { dealId } = await dealTaskForViewer(session, scope, taskId);
  const live = await loadDealsLive([dealId]);
  let l = live?.get(dealId) ?? null;
  if (!l?.companyId && !l?.contactId) {
    const bx = await fetchDealCard(dealId).catch(() => null);
    l = bx ? { ...(l ?? { amount: null, stage: null, closed: null, nextActivity: null }), contactId: bx.contactId, companyId: bx.companyId } : l;
  }
  return l?.companyId ? `k${l.companyId}` : l?.contactId ? `c${l.contactId}` : null;
}
