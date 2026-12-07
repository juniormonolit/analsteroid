// Смена стадии сделки из окна задачи больших чеков (Попов 07.12: «добавь возможность менять стадии сделки из карточки»).
//
// От чьего имени — ТОЛЬКО токеном нажавшего (crm.deal.update через callAsUserDetailed), БЕЗ фолбэка на вебхук.
// Почему не как у действий с задачей: там вебхук подставляется, когда Битрикс отказал пользователю, — для задачи
// проектов больших сделок это наш же процесс (РОП и так управляет задачей). Сделка — запись CRM со своими правами
// Битрикса (чужая сделка, чужой отдел); вебхук админа их бы обошёл. Поэтому: нет токена — честный текст «откройте
// Монолитику из Битрикса», Битрикс не дал прав — так и говорим. В истории сделки Битрикса виден сам сотрудник.
//
// Финальные стадии (выиграна / проиграна) отсюда не даём: у «проиграна» обязательна причина отказа, у «выиграна» —
// проверки и роботы воронки (оплата, отгрузка), а итог сделки в sa.deals запускает заморозку продавца (триггер 16.11).
// Закрывают сделку в Битриксе. Закрытую сделку отсюда тоже не двигаем (не «переоткрываем» случайно).
import { bx } from '@/lib/bitrix/notify';
import { crmReadWebhook } from './rest';

export interface DealFunnelStage {
  id: string;
  name: string;
  color: string | null;
  /** won / lost — финальная, отсюда не выбирается. */
  semantic: 'won' | 'lost' | null;
}

interface BxStatus { STATUS_ID: string; NAME: string; SORT?: string | number; SEMANTICS?: string | null; EXTRA?: { COLOR?: string; SEMANTICS?: string } }

const memo = new Map<number, { at: number; stages: DealFunnelStage[] }>();
const TTL = 3600_000;

function semanticOf(s: BxStatus): DealFunnelStage['semantic'] {
  const v = String(s.SEMANTICS ?? s.EXTRA?.SEMANTICS ?? '').toLowerCase();
  if (v === 's' || v === 'success') return 'won';
  if (v === 'f' || v === 'failure' || v === 'apology') return 'lost';
  // Старые порталы без SEMANTICS: системные коды финальных стадий.
  if (/(^|:)WON$/.test(s.STATUS_ID)) return 'won';
  if (/(^|:)(LOSE|APOLOGY)$/.test(s.STATUS_ID)) return 'lost';
  return null;
}

/** Стадии воронки сделки по порядку (crm.status.list DEAL_STAGE / DEAL_STAGE_<воронка>). Кэш 1 ч. */
export async function dealFunnelStages(categoryId: number | null | undefined): Promise<DealFunnelStage[]> {
  const cat = Number(categoryId) || 0;
  const hit = memo.get(cat);
  if (hit && Date.now() - hit.at < TTL) return hit.stages;
  const body = await bx(crmReadWebhook(), 'crm.status.list', {
    order: { SORT: 'ASC' }, filter: { ENTITY_ID: cat ? `DEAL_STAGE_${cat}` : 'DEAL_STAGE' },
  }) as { result?: BxStatus[] };
  const stages = (body.result ?? [])
    .slice().sort((a, b) => Number(a.SORT ?? 0) - Number(b.SORT ?? 0))
    .map(s => {
      const c = s.EXTRA?.COLOR;
      return { id: s.STATUS_ID, name: s.NAME, color: c && /^#[0-9a-f]{3,8}$/i.test(c) ? c : null, semantic: semanticOf(s) };
    });
  memo.set(cat, { at: Date.now(), stages });
  return stages;
}

export interface BxDealStageRow { ID: string; STAGE_ID?: string; CATEGORY_ID?: string | number; ASSIGNED_BY_ID?: string | number; STAGE_SEMANTIC_ID?: string; CLOSED?: string }

/** Свежая сделка (стадия, воронка, ответственный) — права и проверки считаем по Битриксу, не по снимку доски. */
export async function freshDeal(dealId: number): Promise<BxDealStageRow | null> {
  const body = await bx(crmReadWebhook(), 'crm.deal.get', { id: dealId }) as { result?: BxDealStageRow };
  return body.result?.ID ? body.result : null;
}

export const dealIsClosed = (d: BxDealStageRow) => d.STAGE_SEMANTIC_ID === 'S' || d.STAGE_SEMANTIC_ID === 'F' || d.CLOSED === 'Y';

/** Почему нельзя выбрать стадию (null — можно). */
export function stageBlockReason(target: DealFunnelStage | undefined, currentId: string | undefined): string | null {
  if (!target) return 'Такой стадии нет в воронке этой сделки';
  if (target.semantic) return 'Закрыть сделку (выиграна / проиграна) можно только в Битриксе: там обязательные поля и причина отказа';
  if (target.id === currentId) return 'Сделка уже в этой стадии';
  return null;
}
