// Шаги отправки «Ответить на запрос» (MONOLITIKA_BUTTON.md, п. 5) — порядок, стоп на первой ошибке, честный отчёт.
// Без сети: живые вызовы приходят зависимостями (send.ts liveDeps / dryDeps), тесты — моками (__tests__/assert-answer.ts).
import type { BxProductRow, BxRowInput } from '../bitrix/format';
import { activityFields, logistiPayload, mergeDealRows, renamedReplacements, renameText, type DealForActivity, type LogistiCtx } from './build';
import type { DealRowsBackup } from './backup';
import type { AnswerSendBody, AnswerStep, AnswerStepKey } from './contract';

/** viaToken: false — писать только вебхуком (с AUTHOR_ID = id), токен сотрудника id не трогать: так подписываем ответ
 *  ответственным логистом, когда у вошедшего нет привязки к Битриксу (действовать его токеном нельзя). */
export interface Author { id: string | null; name: string; viaToken?: boolean }
export type Via = 'user' | 'webhook';

/** Ответ не дошёл до конца, но мог пройти (таймаут/сеть) — повтор задвоил бы запись. */
export class StepUnsure extends Error {}

export interface AnswerDeps {
  taskComment(taskId: number, text: string, as: Author): Promise<Via>;
  dealComment(dealId: number, text: string, as: Author): Promise<Via>;
  readDealRows(dealId: number): Promise<BxProductRow[]>;
  writeDealRows(dealId: number, rows: BxRowInput[], as: Author): Promise<Via>;
  /** Журнал «до» перед записью товаров; бросает — товары не пишем. Возвращает ссылку на запись. */
  backupDealRows(b: DealRowsBackup): Promise<string>;
  getDeal(dealId: number): Promise<DealForActivity>;
  addActivity(fields: Record<string, unknown>, as: Author): Promise<Via>;
  postLogisti(payload: unknown): Promise<void>;
}

export interface StepsInput {
  taskId: number;
  dealId: number;
  text: string;
  body: AnswerSendBody;
  author: Author;
  logisti: LogistiCtx;
  now?: Date;
}

const isUnsure = (e: unknown) => e instanceof StepUnsure;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

/** Шаги 1–5 по порядку. Стоп на первой ошибке; оставшиеся — not_run. */
export async function runAnswerSteps(i: StepsInput, deps: AnswerDeps): Promise<{ steps: AnswerStep[]; viaWebhook: boolean }> {
  const order: AnswerStepKey[] = ['task_comment', 'deal_comment', 'deal_rows', 'activity', 'logisti'];
  const steps: AnswerStep[] = order.map(key => ({ key, status: 'not_run', detail: null }));
  let viaWebhook = false;
  const via = (v: Via) => { if (v === 'webhook') viaWebhook = true; return v === 'webhook' ? 'вебхуком, с подписью логиста' : null; };

  const work: Record<AnswerStepKey, () => Promise<{ status: AnswerStep['status']; detail: string | null }>> = {
    task_comment: async () => ({ status: 'ok', detail: via(await deps.taskComment(i.taskId, i.text, i.author)) }),
    deal_comment: async () => ({ status: 'ok', detail: via(await deps.dealComment(i.dealId, i.text, i.author)) }),
    deal_rows: async () => {
      let existing: BxProductRow[];
      try { existing = await deps.readDealRows(i.dealId); }
      catch (e) { throw new Error(`не прочитались товары сделки — запись не делали, чтобы не стереть их: ${msg(e)}`); }
      const plan = mergeDealRows(existing, i.body.rows);
      // Сделка могла измениться после предпросмотра: замена на другое название без отметки логиста — не пишем.
      const renamed = renamedReplacements(plan.changes);
      if (renamed.length && !i.body.confirmReplace) throw new Error(`замена строк сделки на другие позиции не подтверждена — товары не тронуты: ${renamed.map(renameText).join('; ')}`);
      let ref: string;
      try { ref = await deps.backupDealRows({ taskId: i.taskId, dealId: i.dealId, author: { id: i.author.id, name: i.author.name }, before: existing, after: plan.rows }); }
      catch (e) { throw new Error(msg(e)); }
      via(await deps.writeDealRows(i.dealId, plan.rows, i.author));
      return { status: 'ok', detail: `строк ответа: ${i.body.rows.length}, оставлено как было: ${plan.kept}${plan.replaced ? `, заменено: ${plan.replaced}` : ''}; прежние строки сохранены (${ref})` };
    },
    activity: async () => {
      const deal = await deps.getDeal(i.dealId);
      const fields = activityFields(i.dealId, deal, i.text, i.now);
      if (!fields) return { status: 'skipped', detail: 'у сделки нет ни контакта, ни компании — дело не создано' };
      via(await deps.addActivity(fields, i.author));
      return { status: 'ok', detail: null };
    },
    logisti: async () => {
      await deps.postLogisti(logistiPayload(i.body, { ...i.logisti, now: i.now ?? i.logisti.now }));
      return { status: 'ok', detail: null };
    },
  };

  for (const s of steps) {
    try {
      const r = await work[s.key]();
      s.status = r.status; s.detail = r.detail;
    } catch (e) {
      s.status = isUnsure(e) ? 'unsure' : 'error';
      s.detail = isUnsure(e) ? `шаг мог пройти — проверьте, прежде чем повторять (${msg(e)})` : msg(e);
      break;
    }
  }
  return { steps, viaWebhook };
}

