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
import type { AnswerDealRow, AnswerOpenResponse, AnswerSourceItem, AnswerSuggestion } from './contract';
import { normalizeUnit, normGoods, pickNomenclature, sameGoods } from './match';
import { itemsFromDescription, parseActivityDescription } from './parse';
import { getCategories, getUnits, normRegion, searchNomenclature, userRegion } from './service';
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

type RawPeople = { responsible?: { id: string; name: string }; responsibleId?: string };

/** Имя сотрудника из Битрикса («Имя Фамилия»). null — не прочиталось. */
async function bitrixName(id: string): Promise<string | null> {
  const r = await read<{ NAME?: string; LAST_NAME?: string }[]>('user.get', { ID: id }).catch(() => null);
  const u = r?.[0];
  const name = [u?.NAME, u?.LAST_NAME].map(x => String(x ?? '').trim()).filter(Boolean).join(' ');
  return name || null;
}

/**
 * Кем подписан ответ (текст «Логист: …», база ответов, автор комментариев). Правка владельца 17.12: под админ-учёткой без
 * Bitrix-пользователя ушло «Логист: Admin».
 *  • вошедший привязан к Битриксу — его ФИО из Битрикса (не логин/отображаемое имя Монолитики);
 *  • не привязан (админ-учётка) — ответственный логист задачи: имя в тексте и базе — его, комментарии — вебхуком с его
 *    AUTHOR_ID, но НЕ его токеном (действовать чужим входом нельзя); форма предупреждает заранее;
 *  • нет и ответственного — отправка заблокирована с причиной.
 */
export async function resolveSender(v: Viewer, raw: RawPeople, fallbackName: string): Promise<AnswerOpenResponse['sender']> {
  const me = v.viewer.bitrixId;
  const resp = raw.responsible?.id ? { id: String(raw.responsible.id), name: raw.responsible.name } : null;
  if (me) {
    const name = resp?.id === me ? resp.name : await bitrixName(me);
    return { id: me, name: name || fallbackName, source: 'bitrix', note: null };
  }
  if (resp?.name) {
    return {
      id: resp.id, name: resp.name, source: 'responsible',
      note: `Ваша учётка не привязана к Битриксу — ответ будет подписан ответственным логистом задачи: ${resp.name} (комментарии — от служебной учётки с его подписью).`,
    };
  }
  return { id: null, name: fallbackName, source: 'none', note: 'Ваша учётка не привязана к Битриксу, а у задачи нет ответственного — подписать ответ некем. Откройте Монолитику из Битрикса.' };
}

/** Подбор номенклатуры и единицы по каждой позиции (поиск по справочнику сервиса ответов, до 15 позиций параллельно).
 *  Сервис недоступен — позиции без подсказок, форма откроется как раньше. */
export async function suggestItems(items: AnswerSourceItem[], dealRows: BxProductRow[]): Promise<AnswerSourceItem[]> {
  if (!answerFlags().apiUrl || !items.length) return items;
  const units = await getUnits().catch(() => [] as string[]);
  const picks = await Promise.all(items.slice(0, 15).map(async it => {
    // ID товара: свой у позиции из сделки; у позиции из описания — у строки сделки с тем же/похожим названием.
    // Только строка с ТЕМ ЖЕ названием: похожая («ПБ 82 15 8» для «ПБ 42 15 8») дала бы чужой ID — задача 188861.
    const row = it.productId ? null : dealRows.find(r => sameGoods(it.name, String(r.PRODUCT_NAME ?? '')));
    const productId = it.productId ?? (Number(row?.PRODUCT_ID) > 0 ? Number(row!.PRODUCT_ID) : null);
    const queries = [it.name, ...(row?.PRODUCT_NAME && normGoods(row.PRODUCT_NAME) !== normGoods(it.name) ? [String(row.PRODUCT_NAME)] : [])];
    const found = (await Promise.all(queries.map(q => searchNomenclature(q, 20).catch(() => [])))).flat();
    return pickNomenclature(it.name, found, productId);
  }));
  const chosen = items.map((_, i) => picks[i] ?? null);
  const cats = await getCategories(chosen.filter(x => x?.pick).map(x => ({ name: x!.pick!.name, bitrixId: x!.pick!.bitrix_id }))).catch(() => []);
  let ci = 0;
  return items.map((it, i) => {
    const x = chosen[i] ?? null;
    const pick = x?.pick ?? null;
    const cat = pick ? cats[ci++] ?? null : null;
    const suggestion: AnswerSuggestion | null = pick ? {
      nomenclature: pick, category: cat?.category ?? pick.category, calculator: cat?.calculator ?? null, by: x!.by ?? 'name',
    } : null;
    const candidates = pick ? [] : x?.alternatives ?? [];
    const unitSuggested = normalizeUnit(it.unit, units) ?? normalizeUnit(suggestion?.nomenclature.measure, units);
    return { ...it, suggestion, candidates, unitSuggested };
  });
}

export async function openAnswer(taskId: number, v: Viewer, senderName: string): Promise<AnswerOpenResponse> {
  if (!canAnswer(v)) throw new TaskReadError('Отвечать на запрос могут только логисты', 403, 'forbidden');
  const { raw, core } = await loadVisibleTask(taskId, v, ['DESCRIPTION']);
  if (core.section !== 'request') throw new TaskReadError('«Ответить на запрос» — только у запросов на товар', 403, 'forbidden');

  const act = await taskActivity(taskId).catch(e => { throw new TaskReadError(`Битрикс не отдал дело задачи: ${e instanceof Error ? e.message : e}`, 502); });
  // По инструкции сделка — из дела задачи; без него форму не показываем: ответ без сделки не отправляется.
  if (!act) throw new LogistActionError('Задача не привязана к сделке (нет дела в CRM) — ответ без сделки не отправляется', 409, 'invalid');
  const info = parseActivityDescription(act.description);

  const responsibleId = raw.responsible?.id ?? raw.responsibleId ?? core.logist?.id ?? null;
  const sender = await resolveSender(v, raw, senderName);
  const [rowsRes, svcRegion, asUser, last] = await Promise.all([
    readDealProductRows(act.dealId).then(r => ({ ok: true as const, rows: r })).catch(e => {
      console.warn(`[logist-answer] товары сделки ${act.dealId}:`, e instanceof Error ? e.message : e);
      return { ok: false as const, rows: [] as BxProductRow[] };
    }),
    answerFlags().apiUrl ? userRegion(responsibleId) : Promise.resolve(null),
    sender.source === 'bitrix' ? hasUserToken(sender.id) : Promise.resolve(false),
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

  items = await suggestItems(items, rowsRes.rows);

  const projectRegion = normRegion(core.project.region);
  const f = answerFlags();
  const blocked = sendBlockedReason(f, taskId, act.dealId) ?? (sender.source === 'none' ? sender.note : null);
  return {
    taskId,
    dealId: act.dealId,
    dealUrl: dealUrl(act.dealId),
    taskStatus: String(raw.status ?? core.bxStatus),
    taskCreatedAt: raw.createdDate ?? core.createdAt ?? null,
    responsible: raw.responsible?.id ? { id: String(raw.responsible.id), name: raw.responsible.name } : core.logist ? { id: core.logist.id, name: core.logist.name } : null,
    creator: raw.creator?.id ? { id: String(raw.creator.id), name: raw.creator.name } : core.manager ? { id: core.manager.id, name: core.manager.name } : null,
    sender,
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
