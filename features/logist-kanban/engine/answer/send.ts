// Отправка «Ответить на запрос» (MONOLITIKA_BUTTON.md, п. 5) — строго по порядку, стоп на первой ошибке:
//   1) комментарий в задачу (task.commentitem.add; task.comment.add НЕ использовать — WRONG_ARGUMENTS)
//   2) комментарий в сделку (crm.timeline.comment.add, AUTHOR_ID — логист)
//   3) товары сделки: прочитать → строки ответа + нетронутые → crm.deal.productrows.set (чтение не вышло — НЕ пишем)
//   4) дело менеджеру «Связаться с клиентом» (crm.deal.get → crm.activity.add; нет контакта и компании — пропуск)
//   5) POST {сервис ответов}/api/logisti — цены в калькулятор, выгрузку и аналитику
// Ничего не откатывается (сервис коллег тоже не откатывает): отчёт честно говорит, какие шаги прошли.
// Автоповторов нет нигде: каждый шаг не идемпотентен (кроме productrows.set). Таймаут — «unsure»: могло пройти.
//
// Авторство: комментарии, товары и дело — токеном логиста (lib/bitrix/userTokens.ts, как правка сообщений
// editAsAuthor.ts). Нет токена — вебхуком: в задачу с подписью «[B]Имя[/B] (из Монолитики):» и AUTHOR_ID,
// в сделку — с AUTHOR_ID; форма заранее предупреждает (AnswerOpenResponse.asUser).
// Зависимости внедряются (AnswerDeps) — тесты гоняют порядок, стоп и dry-run на моках (__tests__/assert-answer.ts).
import { callAsUserDetailed, UserCallUnsure } from '@/lib/bitrix/userTokens';
import { read, taskWebhook } from '@/features/repeat-kanban/engine/createDeal';
import { bbSafe } from '../bitrix/format';
import { backupDealRows } from './backup';
import { mergeDealRows, renamedReplacements, renameText } from './build';
import { LogistActionError } from '../tasks/actions';
import { loadVisibleTask } from '../tasks/details';
import { hasUserToken } from '../tasks/rest';
import type { Viewer } from '../tasks/board';
import { validateSend, type DealForActivity } from './build';
import { answerFlags, sendBlockedReason } from './config';
import { ANSWER_STEP_LABEL, type AnswerSendBody, type AnswerSendResponse } from './contract';
import { StepUnsure, runAnswerSteps, type AnswerDeps, type Author, type Via } from './steps';
import { acquireAnswerLock, lastAnswerAt, markAnswered } from './lock';
import { canAnswer, dealRowView, readDealProductRows, resolveSender, taskActivity } from './open';
import { itemsFromDescription } from './parse';
import { AnswerServiceError, postLogisti } from './service';
import { answerText } from './text';

export { StepUnsure, runAnswerSteps, type AnswerDeps, type Author, type Via } from './steps';

// ── живые зависимости ───────────────────────────────────────────────────────

function crmWebhook(): string {
  const w = process.env.BITRIX_WEBHOOK_URL_2 || process.env.BITRIX_WEBHOOK_URL || '';
  if (!w) throw new Error('Не задан вебхук Битрикса');
  return w.replace(/\/+$/, '');
}

/** Запись вебхуком без автоповтора; сеть/таймаут — StepUnsure. */
async function webhookWrite<T>(base: string, method: string, params: Record<string, unknown>): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${base}/${method}.json`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params), signal: AbortSignal.timeout(30_000), cache: 'no-store',
    });
  } catch (e) {
    throw new StepUnsure(`Битрикс ${method}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const b = await res.json().catch(() => null) as { result?: T; error?: string; error_description?: string } | null;
  if (!res.ok || !b || b.error || b.result === undefined || b.result === null || (b.result as unknown) === false) {
    throw new Error(`Битрикс ${method}: ${b?.error ?? `HTTP ${res.status}`} ${b?.error_description ?? ''}`.trim());
  }
  return b.result;
}

/** От имени автора; нет токена / отказ Битрикса — вебхуком (fallback). Сеть при вызове от имени — StepUnsure (не дублируем вебхуком). */
async function asUserOr<T>(as: Author, method: string, params: Record<string, unknown>, webhook: () => Promise<T>): Promise<Via> {
  if (as.id && as.viaToken !== false) {
    const r = await callAsUserDetailed<T>(as.id, method, params).catch(e => {
      throw e instanceof UserCallUnsure ? new StepUnsure(e.message) : e;
    });
    if (r.ok) return 'user';
    if (r.reason === 'bitrix') console.warn(`[logist-answer] ${method} от имени ${as.id}: ${r.error} — вебхуком`);
  }
  await webhook();
  return 'webhook';
}

const signed = (as: Author, text: string) => `[B]${bbSafe(as.name)}[/B] (из Монолитики):\n${text}`;

export const liveDeps: AnswerDeps = {
  taskComment: (taskId, text, as) => asUserOr(as, 'task.commentitem.add', { TASKID: taskId, FIELDS: { POST_MESSAGE: text } },
    () => webhookWrite(taskWebhook(), 'task.commentitem.add', { TASKID: taskId, FIELDS: { POST_MESSAGE: signed(as, text), ...(as.id ? { AUTHOR_ID: Number(as.id) } : {}) } })),
  dealComment: (dealId, text, as) => {
    const fields = { ENTITY_ID: dealId, ENTITY_TYPE: 'deal', COMMENT: text, ...(as.id ? { AUTHOR_ID: Number(as.id) } : {}) };
    return asUserOr(as, 'crm.timeline.comment.add', { fields }, () => webhookWrite(crmWebhook(), 'crm.timeline.comment.add', { fields }));
  },
  readDealRows: readDealProductRows,
  backupDealRows,
  writeDealRows: (dealId, rows, as) => asUserOr(as, 'crm.deal.productrows.set', { id: dealId, rows },
    () => webhookWrite(crmWebhook(), 'crm.deal.productrows.set', { id: dealId, rows })),
  getDeal: async dealId => (await read<DealForActivity>('crm.deal.get', { id: dealId })) ?? {},
  addActivity: (fields, as) => asUserOr(as, 'crm.activity.add', { fields }, () => webhookWrite(crmWebhook(), 'crm.activity.add', { fields })),
  postLogisti: payload => postLogisti(payload).catch(e => { throw e instanceof AnswerServiceError && e.unsure ? new StepUnsure(e.message) : e; }),
};

/** Режим проверки: чтения настоящие, записи — только в журнал calls. */
export function dryDeps(calls: NonNullable<AnswerSendResponse['calls']>, hasToken: boolean): AnswerDeps {
  const rec = (target: 'bitrix' | 'answers' | 'db', method: string, params: unknown) => { calls.push({ target, method, params }); };
  const v: Via = hasToken ? 'user' : 'webhook';
  return {
    taskComment: async (taskId, text, as) => { rec('bitrix', 'task.commentitem.add', { TASKID: taskId, FIELDS: { POST_MESSAGE: hasToken ? text : signed(as, text) } }); return v; },
    dealComment: async (dealId, text, as) => { rec('bitrix', 'crm.timeline.comment.add', { fields: { ENTITY_ID: dealId, ENTITY_TYPE: 'deal', COMMENT: text, AUTHOR_ID: as.id ? Number(as.id) : undefined } }); return v; },
    readDealRows: readDealProductRows,
    backupDealRows: async b => { rec('db', 'logist_answer_rows_backup', { dealId: b.dealId, before: b.before.length, after: b.after.length }); return 'dry-run'; },
    writeDealRows: async (dealId, rows) => { rec('bitrix', 'crm.deal.productrows.set', { id: dealId, rows }); return v; },
    getDeal: liveDeps.getDeal,
    addActivity: async fields => { rec('bitrix', 'crm.activity.add', { fields }); return v; },
    postLogisti: async payload => { rec('answers', 'POST /api/logisti', payload); },
  };
}

// ── роут ────────────────────────────────────────────────────────────────────

export class AnswerRecent extends LogistActionError {
  constructor(public at: string) {
    super('По этой задаче уже отправлен ответ из Монолитики — отправить ещё раз?', 409, 'invalid');
  }
}

export async function sendAnswer(taskId: number, v: Viewer, senderName: string, body: AnswerSendBody, deps: AnswerDeps = liveDeps): Promise<AnswerSendResponse> {
  if (!canAnswer(v)) throw new LogistActionError('Отвечать на запрос могут только логисты', 403, 'forbidden');
  const bad = validateSend(body);
  if (bad) throw new LogistActionError(bad, 400, 'invalid');
  const f = answerFlags();
  if (!f.form) throw new LogistActionError('Форма «Ответить на запрос» выключена', 403, 'forbidden');

  // Задача и сделка — заново с сервера (клиенту не верим): видимость, раздел, дело задачи.
  const { raw, core } = await loadVisibleTask(taskId, v, ['DESCRIPTION']);
  if (core.section !== 'request') throw new LogistActionError('«Ответить на запрос» — только у запросов на товар', 403, 'forbidden');
  const act = await taskActivity(taskId);
  if (!act) throw new LogistActionError('Задача не привязана к сделке — ответ без сделки не отправляется', 409, 'invalid');
  const blocked = sendBlockedReason(f, taskId, act.dealId);
  if (blocked) throw new LogistActionError(blocked, 403, 'forbidden');

  const release = await acquireAnswerLock(taskId);
  if (!release) throw new LogistActionError('Ответ по этой задаче уже отправляется — дождитесь результата', 409, 'invalid');
  try {
    const last = await lastAnswerAt(taskId);
    if (last && !body.force) throw new AnswerRecent(last);

    const who = await resolveSender(v, raw, senderName);
    if (who.source === 'none') throw new LogistActionError(who.note ?? 'Некем подписать ответ', 403, 'forbidden');
    const author: Author = { id: who.id, name: who.name, viaToken: who.source === 'bitrix' };
    senderName = who.name;
    const text = (body.text?.trim() || answerText({
      rows: body.rows.map(r => ({ name: r.name, qty: r.qty, unit: r.unit, managerPrice: r.managerPrice, production: r.production })),
      logist: senderName, paymentForm: body.paymentForm, comment: body.comment,
    })).slice(0, 20_000);
    // До ПЕРВОЙ записи: товары сделки прочитались, и замены строк на другие названия логист подтвердил (задача 188861:
    // комментарии уже ушли, а на шаге товаров выяснилось бы, что заменять нельзя).
    const dealRowsNow = await readDealProductRows(act.dealId).catch(e => {
      throw new LogistActionError(`Товары сделки не прочитались — ничего не отправлено, повторите: ${e instanceof Error ? e.message : e}`, 502, 'invalid');
    });
    const renamed = renamedReplacements(mergeDealRows(dealRowsNow, body.rows).changes);
    if (renamed.length && !body.confirmReplace) {
      throw new LogistActionError(`Ответ заменит строки сделки другими позициями: ${renamed.map(renameText).join('; ')}. Отметьте «понимаю, заменить» или выберите точные позиции — ничего не отправлено.`, 409, 'invalid');
    }
    let taskProducts = itemsFromDescription(raw.description).map(x => x.name);
    if (!taskProducts.length) taskProducts = dealRowsNow.map(r => dealRowView(r).name).filter(Boolean);

    const calls: NonNullable<AnswerSendResponse['calls']> = [];
    const d = f.dryRun ? dryDeps(calls, author.viaToken !== false && await hasUserToken(author.id)) : deps;
    const r = await runAnswerSteps({
      taskId, dealId: act.dealId, text, body, author,
      logisti: {
        taskId, dealId: act.dealId, taskStatus: String(raw.status ?? core.bxStatus), taskCreatedAt: raw.createdDate ?? core.createdAt ?? null,
        responsible: raw.responsible?.id ? { id: String(raw.responsible.id), name: raw.responsible.name } : core.logist,
        creator: raw.creator?.id ? { id: String(raw.creator.id), name: raw.creator.name } : core.manager,
        senderName, taskProducts,
      },
    }, d);
    // Что-то могло записаться — дальше только явным «отправить ещё».
    if (!f.dryRun && r.steps.some(s => s.status === 'ok' || s.status === 'unsure')) await markAnswered(taskId, f.repeatSec);
    const ok = r.steps.every(s => s.status === 'ok' || s.status === 'skipped');
    return { ok, steps: r.steps, viaWebhook: r.viaWebhook, dryRun: f.dryRun, ...(f.dryRun ? { calls } : {}), text };
  } finally {
    await release();
  }
}

export { ANSWER_STEP_LABEL };
