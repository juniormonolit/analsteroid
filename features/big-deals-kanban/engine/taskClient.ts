// Заказчик задачи больших чеков — для вкладки «Звонки» и расшифровки по кнопке. Директор по продажам Осипов
// (19.11, скриншот «Звонки видят только РОПы»): звонки по задаче должен видеть каждый, кто видит саму задачу,
// а не только владельцы права action.ai_call_analysis (оно — для ИИ-анализа карточки клиента). Поэтому
// заказчика берём НЕ из запроса, а из сделки задачи: по чужому id клиента звонки отсюда не прочитать.
import type { SessionUser as Session } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';
import { bx } from '@/lib/bitrix/notify';
import type { ClientRef } from '@/features/client-module/engine/types';
import { bigActor } from './actor';
import { BigActionError, fetchBigTask, taskPeople } from './actions';
import { BIG_DEALS_GROUP_IDS } from './config';
import { canManageTask, canSeeTask } from './visibility';
import { dealFunnelStages, dealIsClosed, freshDeal } from './dealStage';
import type { BigDealStageOptions } from './types';
import { crmReadWebhook } from './rest';

async function visibleTask(session: Session, taskId: number) {
  if (!hasPerm(session, 'section.repeat_kanban')) throw new BigActionError('Нет доступа к канбану', 403);
  if (!Number.isInteger(taskId) || taskId <= 0) throw new BigActionError('Некорректная задача', 400);
  const t = await fetchBigTask(taskId);
  if (!t) throw new BigActionError('Задача не найдена в Битриксе', 404);
  if (!BIG_DEALS_GROUP_IDS.includes(Number(t.groupId))) throw new BigActionError('Задача не из проектов больших сделок', 403);
  const [people, actor] = await Promise.all([taskPeople(t), bigActor(session)]);
  if (!canSeeTask(people, actor)) throw new BigActionError('Задача не в вашей зоне', 403);
  const dealId = Number((t.ufCrmTask ?? []).map(String).find(x => /^D_\d+$/.test(x))?.slice(2)) || 0;
  return { people, actor, dealId };
}

/** Задача видна сессии (те же проверки, что у звонков) → id её сделки; 0 — сделки нет. */
export async function visibleTaskDealId(session: Session, taskId: number): Promise<number> {
  return (await visibleTask(session, taskId)).dealId;
}

/** Выбор стадии сделки в окне задачи (Попов 07.12): стадии воронки, текущая и можно ли менять ЭТОМУ пользователю.
 *  Те же проверки, что у действия deal_stage (actions.ts), — чтобы не предлагать выбор, который сервер отклонит.
 *  null — у задачи нет сделки. */
export async function taskDealStageOptions(session: Session, taskId: number): Promise<BigDealStageOptions | null> {
  const { people, actor, dealId } = await visibleTask(session, taskId);
  if (!dealId) return null;
  const deal = await freshDeal(dealId);
  if (!deal) return null;
  const owner = deal.ASSIGNED_BY_ID ? String(deal.ASSIGNED_BY_ID) : null;
  const allowed = canManageTask({ ...people, dealAssignedId: owner ?? people.dealAssignedId }, actor) || (!!actor.userId && actor.userId === owner);
  const stages = await dealFunnelStages(Number(deal.CATEGORY_ID));
  const reason = !allowed ? 'Стадию сделки отсюда меняет ответственный по сделке или РОП'
    : dealIsClosed(deal) ? 'Сделка закрыта — стадию меняют в Битриксе'
    : !actor.userId ? 'Аккаунт не привязан к Битриксу — стадию меняют в Битриксе'
    : null;
  return { dealId, current: String(deal.STAGE_ID ?? ''), stages, canChange: !reason, reason };
}

/** Задача видна сессии → заказчик её сделки (компания, иначе контакт); null — у сделки нет заказчика. */
export async function taskClientRef(session: Session, taskId: number): Promise<ClientRef | null> {
  const dealId = await visibleTaskDealId(session, taskId);
  if (!dealId) return null;
  const r = await (bx(crmReadWebhook(), 'crm.deal.get', { id: dealId }) as Promise<{ result?: { COMPANY_ID?: string | null; CONTACT_ID?: string | null } }>)
    .catch(() => { throw new BigActionError('Битрикс не отдал сделку', 502); });
  const company = Number(r.result?.COMPANY_ID) || 0;
  const contact = Number(r.result?.CONTACT_ID) || 0;
  return company ? `k${company}` : contact ? `c${contact}` : null;
}
