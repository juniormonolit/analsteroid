// Открытие формы «Ответить на запрос» (MONOLITIKA_BUTTON.md, п. 3): задача → сделка через crm.activity.list
// (дело задачи, OWNER_TYPE_ID 2) → форма оплаты / цена конкурентов / комментарий из DESCRIPTION дела → товары
// (таблица описания задачи, иначе crm.deal.productrows.get) → регион ответственного (сервис ответов). Только чтение.
import { read } from '@/features/repeat-kanban/engine/createDeal';
import { TaskReadError, loadVisibleTask } from '../tasks/details';
import { LogistActionError } from '../tasks/actions';
import { dealUrl } from '../tasks/load';
import { hasUserToken } from '../tasks/rest';
import type { Viewer } from '../tasks/board';
import type { BxProductRow } from '../bitrix/format';
import { answerFlags, sendBlockedReason } from './config';
import type { AnswerDealRow, AnswerOpenResponse, AnswerSourceItem } from './contract';
import { itemsFromDescription, parseActivityDescription } from './parse';
import { normRegion, userRegion } from './service';
import { lastAnswerAt } from './lock';

/** Отвечать на запрос — логист / руководитель снабжения (как «Поставщики и закупки»). */
export function canAnswer(v: Viewer): boolean {
  return v.viewer.isLogist || v.viewer.isLogistLead;
}

interface BxActivity { ID: string; OWNER_ID?: string; OWNER_TYPE_ID?: string; DESCRIPTION?: string | null }

/** Дело задачи в CRM: { dealId, description } или null (задача не привязана к сделке). */
export async function taskActivity(taskId: number): Promise<{ dealId: number; description: string } | null> {
  const list = await read<BxActivity[]>('crm.activity.list', {
    filter: { PROVIDER_ID: 'CRM_TASKS_TASK', PROVIDER_TYPE_ID: 'TASKS_TASK', ASSOCIATED_ENTITY_ID: taskId },
    select: ['ID', 'OWNER_ID', 'OWNER_TYPE_ID', 'DESCRIPTION'],
  });
  const a = (list ?? []).find(x => String(x.OWNER_TYPE_ID) === '2' && Number(x.OWNER_ID) > 0);
  return a ? { dealId: Number(a.OWNER_ID), description: String(a.DESCRIPTION ?? '') } : null;
}

export async function readDealProductRows(dealId: number): Promise<BxProductRow[]> {
  return (await read<BxProductRow[]>('crm.deal.productrows.get', { id: dealId })) ?? [];
}

const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
export const dealRowView = (r: BxProductRow): AnswerDealRow => ({
  productId: Number(r.PRODUCT_ID) > 0 ? Number(r.PRODUCT_ID) : null,
  name: String(r.PRODUCT_NAME ?? '').trim(), quantity: num(r.QUANTITY), measure: r.MEASURE_NAME ?? null, price: num(r.PRICE),
});

export async function openAnswer(taskId: number, v: Viewer, senderName: string): Promise<AnswerOpenResponse> {
  if (!canAnswer(v)) throw new TaskReadError('Отвечать на запрос могут только логисты', 403, 'forbidden');
  const { raw, core } = await loadVisibleTask(taskId, v, ['DESCRIPTION']);
  if (core.section !== 'request') throw new TaskReadError('«Ответить на запрос» — только у запросов на товар', 403, 'forbidden');

  const act = await taskActivity(taskId).catch(e => { throw new TaskReadError(`Битрикс не отдал дело задачи: ${e instanceof Error ? e.message : e}`, 502); });
  // По инструкции сделка — из дела задачи; без него форму не показываем: ответ без сделки не отправляется.
  if (!act) throw new LogistActionError('Задача не привязана к сделке (нет дела в CRM) — ответ без сделки не отправляется', 409, 'invalid');
  const info = parseActivityDescription(act.description);

  const responsibleId = raw.responsible?.id ?? raw.responsibleId ?? core.logist?.id ?? null;
  const [rowsRes, svcRegion, asUser, last] = await Promise.all([
    readDealProductRows(act.dealId).then(r => ({ ok: true as const, rows: r })).catch(e => {
      console.warn(`[logist-answer] товары сделки ${act.dealId}:`, e instanceof Error ? e.message : e);
      return { ok: false as const, rows: [] as BxProductRow[] };
    }),
    answerFlags().apiUrl ? userRegion(responsibleId) : Promise.resolve(null),
    hasUserToken(v.viewer.bitrixId),
    lastAnswerAt(taskId),
  ]);

  let items: AnswerSourceItem[] = itemsFromDescription(raw.description);
  let itemsSource: AnswerOpenResponse['itemsSource'] = items.length ? 'description' : 'none';
  if (!items.length && rowsRes.rows.length) {
    items = rowsRes.rows.map(r => {
      const x = dealRowView(r);
      return { name: x.name, qty: x.quantity || null, unit: x.measure, price: x.price || null, productId: x.productId };
    }).filter(x => x.name);
    itemsSource = items.length ? 'deal' : 'none';
  }

  const projectRegion = normRegion(core.project.region);
  const f = answerFlags();
  const blocked = sendBlockedReason(f, taskId, act.dealId);
  return {
    taskId,
    dealId: act.dealId,
    dealUrl: dealUrl(act.dealId),
    taskStatus: String(raw.status ?? core.bxStatus),
    taskCreatedAt: raw.createdDate ?? core.createdAt ?? null,
    responsible: raw.responsible?.id ? { id: String(raw.responsible.id), name: raw.responsible.name } : core.logist ? { id: core.logist.id, name: core.logist.name } : null,
    creator: raw.creator?.id ? { id: String(raw.creator.id), name: raw.creator.name } : core.manager ? { id: core.manager.id, name: core.manager.name } : null,
    sender: { id: v.viewer.bitrixId, name: senderName },
    region: svcRegion ?? projectRegion,
    regionSource: svcRegion ? 'service' : projectRegion ? 'project' : null,
    paymentForm: info.paymentForm,
    competitorPrice: info.competitorPrice,
    comment: info.comment,
    items,
    itemsSource,
    dealRows: rowsRes.ok ? rowsRes.rows.map(dealRowView) : null,
    asUser,
    sendEnabled: !blocked,
    sendBlockedReason: blocked,
    dryRun: f.dryRun,
    lastAnsweredAt: last,
    repeatWindowSec: f.repeatSec,
  };
}
