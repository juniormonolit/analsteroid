// Действия над задачей-запросом логисту (POST /v2/task/{id}/action). Образец — big-deals-kanban/engine/actions.ts.
//
// Перед записью задача ПЕРЕЧИТЫВАЕТСЯ из Битрикса и проверяется той же видимостью (loadVisibleTask → canSeeTask), что у
// доски и карточки. Статус уже сменили в Битриксе (ответили/приняли/закрыли там) — не ошибка: ok + noop с объяснением.
//
// От чьего имени:
//  • Ответ-результат (answer) — ТОЛЬКО токеном нажавшего (spec v2: вебхуком автором станет админ, исказится KPI логиста
//    и панель снабжения). Нет токена — ошибка no_token «откройте Монолитику из Битрикса», ничего не пишем.
//    Порядок (проверено пробой 04.12 на тестовой 184564): im.message.add в чат задачи → id сообщения →
//    tasks.task.result.addfromchatmessage (REST v3) → tasks.task.complete (контроль постановщика → «ждёт контроля»).
//    Нет чата (задача старого вида) или пометка не вышла — tasks.task.result.add (v3) тем же токеном.
//    addfromchatmessage НЕ идемпотентен: сетевой сбой (UserCallUnsure) — стоп и «обновите карточку», без повторов.
//  • Взять / вернуть / принять / переназначить — токен нажавшего, отказ — вебхук (как в больших) + предупреждение
//    и подпись нажавшего в чате.
//  • Цена конкурента (менеджер, 23.12) — tasks.task.update DESCRIPTION: в свежем описании меняются только ячейки этой колонки.
//  • Сообщение / вопрос менеджеру — как в больших: task.commentitem.add с AUTHOR_ID нажавшего (вебхук), файлы —
//    im.disk.file.commit в чат задачи с подписью. Вопрос статус не меняет.
// В логи — только id задачи, тип действия и методы; тексты и заголовки не пишем (ПДн клиентов).
import { postToTaskChat, taskWebhook, writeOnce, DealCreateError } from '@/features/repeat-kanban/engine/createDeal';
import { read } from '@/features/repeat-kanban/engine/createDeal';
import type { LogistActionResponse, LogistActionType, LogistErrorCode, LogistTaskAction } from './contract';
export { noopReason };
import { noopReason } from './mapper';
import { parseTaskDescription, productRows, setCompetitorPrices, type CompetitorEdit } from './description';
import { refreshLiveTask } from './load';
import { loadVisibleTask, TaskReadError } from './details';
import { withCan, type Viewer } from './board';
import { hasUserToken, UserCallUnsure, v1AsUser, v3AsUser } from './rest';

export class LogistActionError extends Error {
  constructor(message: string, public status = 400, public code: LogistErrorCode = 'invalid') { super(message); }
}

export const NO_TOKEN_MESSAGE = 'Ответ-результат пишется только от вашего имени, а Битрикс сейчас не дал вашего входа. '
  + 'Откройте Монолитику из Битрикса (левое меню портала) и повторите — ответ не отправлен.';
export const VIA_WEBHOOK_WARNING = 'Выполнено от имени служебной учётки Битрикса (вашего входа нет или Битрикс не дал прав) — '
  + 'в истории задачи будет админ, ваше имя указано в чате задачи.';
const UNSURE_MESSAGE = 'Битрикс не ответил вовремя — действие могло пройти. Обновите карточку и проверьте, прежде чем повторять.';

export interface ActionActor extends Viewer { name: string; login: string }
export interface ActionFile { diskId: number; name: string }

const TYPES = new Set<LogistActionType>(['take', 'message', 'answer', 'ask', 'return', 'accept', 'reassign', 'competitor']);
export const isActionType = (x: unknown): x is LogistActionType => typeof x === 'string' && TYPES.has(x as LogistActionType);

/** Цены из запроса: целый номер строки, цена > 0 с копейками или null. Мусор — ошибка, а не молчаливый пропуск. */
function cleanEdits(v: unknown): CompetitorEdit[] {
  const list = Array.isArray(v) ? v.slice(0, 200) : [];
  if (!list.length) throw new LogistActionError('Впишите хотя бы одну цену');
  return list.map((x: Partial<CompetitorEdit> | null) => {
    const price = x?.price ?? null;
    if (!x || !Number.isInteger(x.index) || x.index! < 0 || typeof x.name !== 'string') throw new LogistActionError('Некорректная строка товара');
    if (price !== null && !(typeof price === 'number' && price > 0 && price < 1e9)) throw new LogistActionError('Цена конкурента — число больше нуля');
    return { index: x.index!, name: x.name, price: price === null ? null : Math.round(price * 100) / 100 };
  });
}

function humanBx(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/ACCESS_DENIED|access denied|недостаточно прав/i.test(m)) return 'Битрикс не дал прав на это действие с задачей';
  if (/not found|не найден/i.test(m)) return 'Задача не найдена в Битриксе — возможно, удалена';
  if (/timeout|aborted|fetch failed/i.test(m)) return 'Битрикс не ответил вовремя — проверьте задачу в Битриксе и повторите';
  return m.replace(/^Битрикс\s+/, 'Битрикс: ').slice(0, 300);
}

class Runner {
  warnings: string[] = [];
  viaWebhook = false;
  methods: string[] = [];
  constructor(private taskId: number, private actor: ActionActor, private chatId: number | null, private files: ActionFile[]) {}

  /** Изменение задачи: токен нажавшего, отказ — вебхук. */
  async userOrWebhook(method: string, params: Record<string, unknown>): Promise<void> {
    this.methods.push(method);
    const r = await v1AsUser<unknown>(this.actor.scope.me, method, params).catch(e => {
      if (e instanceof UserCallUnsure) throw new LogistActionError(UNSURE_MESSAGE, 504, 'unsure');
      throw e;
    });
    if (r.ok) return;
    this.viaWebhook = true;
    this.methods.push(`${method}(вебхук)`);
    try { await writeOnce(taskWebhook(), method, params); } catch (e) {
      if (e instanceof DealCreateError && /timeout|aborted|fetch failed/i.test(e.message)) throw new LogistActionError(UNSURE_MESSAGE, 504, 'unsure');
      throw new LogistActionError(humanBx(e), 502, 'bitrix');
    }
  }

  /** Сообщение в чат от имени нажавшего (как в больших). must — не ушло → ошибка, иначе предупреждение. */
  async comment(text: string, must: boolean): Promise<void> {
    const me = this.actor.scope.me;
    if (text.trim() || !this.files.length) {
      const body = me ? text : `[b]${this.actor.name}[/b] (из Монолитики):\n${text}`;
      this.methods.push('task.commentitem.add');
      const ok = await (me ? postToTaskChat(this.taskId, me, body) : writeOnce<number>(taskWebhook(), 'task.commentitem.add', { TASKID: this.taskId, FIELDS: { POST_MESSAGE: body } }).then(x => Number(x) > 0))
        .catch(e => { if (must) throw new LogistActionError(`Сообщение не ушло: ${humanBx(e)}`, 502, 'bitrix'); return false; });
      if (!ok) { if (must) throw new LogistActionError('Битрикс не принял сообщение', 502, 'bitrix'); this.warnings.push('Сообщение в чат задачи не ушло'); }
    }
    await this.attachFiles(must && !text.trim());
  }

  /** Файлы — в IM-чат задачи (вебхук, с подписью, от кого: commentitem файлы в чат новых задач не доносит). */
  async attachFiles(must: boolean): Promise<void> {
    if (!this.files.length) return;
    if (!this.chatId) {
      if (must) throw new LogistActionError('У задачи нет чата — файл можно приложить только в Битриксе', 409, 'invalid');
      this.warnings.push('У задачи нет чата — файлы не приложены, приложите их в Битриксе');
      return;
    }
    const me = this.actor.scope.me;
    const names = this.files.map(f => f.name.replace(/[«»\n]/g, ''));
    const from = me ? `[USER=${me}]${this.actor.name}[/USER]` : this.actor.name;
    const caption = `${names.length > 1 ? 'Файлы' : 'Файл'} ${names.map(n => `«${n}»`).join(', ')} от ${from} (из Монолитики)`;
    this.methods.push('im.disk.file.commit');
    const ok = await writeOnce<unknown>(taskWebhook(), 'im.disk.file.commit', { CHAT_ID: this.chatId, DISK_ID: this.files.map(f => f.diskId), MESSAGE: caption })
      .then(r => !!r).catch(e => { console.warn(`[logist-v2] im.disk.file.commit task=${this.taskId}:`, humanBx(e)); return false; });
    if (!ok) {
      if (must) throw new LogistActionError('Битрикс не принял файл в чат задачи — отправьте его в Битриксе', 502, 'bitrix');
      this.warnings.push('Текст ушёл, а файлы Битрикс в чат задачи не принял — отправьте их в Битриксе');
    }
  }

  /** Ответ-результат строго токеном нажавшего. */
  async answer(text: string): Promise<void> {
    const me = this.actor.scope.me;
    if (!me || !(await hasUserToken(me))) throw new LogistActionError(NO_TOKEN_MESSAGE, 409, 'no_token');
    const unsure = (e: unknown): never => {
      if (e instanceof UserCallUnsure) throw new LogistActionError(UNSURE_MESSAGE, 504, 'unsure');
      throw e;
    };
    let marked = false;
    if (this.chatId) {
      this.methods.push('im.message.add');
      const msg = await v1AsUser<number>(me, 'im.message.add', { DIALOG_ID: `chat${this.chatId}`, MESSAGE: text }).catch(unsure);
      if (msg.ok && Number(msg.result) > 0) {
        this.methods.push('tasks.task.result.addfromchatmessage');
        const r = await v3AsUser<unknown>(me, 'tasks.task.result.addfromchatmessage', { fields: { messageId: Number(msg.result) } }).catch(unsure);
        if (r.ok) marked = true;
        else this.warnings.push('Сообщение ушло, но пометить его результатом Битрикс не дал — результат записан отдельной записью.');
      } else if (!msg.ok && msg.reason === 'no_token') throw new LogistActionError(NO_TOKEN_MESSAGE, 409, 'no_token');
    }
    if (!marked) {
      this.methods.push('tasks.task.result.add');
      const r = await v3AsUser<unknown>(me, 'tasks.task.result.add', { fields: { taskId: this.taskId, text } }).catch(unsure);
      if (!r.ok) {
        if (r.reason === 'no_token') throw new LogistActionError(NO_TOKEN_MESSAGE, 409, 'no_token');
        throw new LogistActionError(`Битрикс не принял ответ-результат: ${r.error ?? r.reason} ${r.description ?? ''}`.trim(), 502, 'bitrix');
      }
    }
    await this.attachFiles(false);
    this.methods.push('tasks.task.complete');
    const c = await v1AsUser<unknown>(me, 'tasks.task.complete', { taskId: this.taskId }).catch(unsure);
    if (!c.ok) {
      const why = c.reason === 'bitrix' ? `${c.error} ${c.description}`.trim() : c.reason;
      throw new LogistActionError(`Ответ записан результатом, но Битрикс не завершил задачу (${why}). Завершите её в Битриксе.`, 502, 'bitrix');
    }
  }
}

export interface ActionOutcome extends LogistActionResponse { methods: string[]; viaWebhook: boolean }

/** Выполнить действие. Видимость и права — здесь (роут даёт только actor и файлы). */
export async function runAction(taskId: number, action: LogistTaskAction, actor: ActionActor, files: ActionFile[] = []): Promise<ActionOutcome> {
  if (!Number.isInteger(taskId) || taskId <= 0) throw new LogistActionError('Некорректная задача');
  if (!action || !isActionType(action.type)) throw new LogistActionError('Неизвестное действие');
  let loaded: Awaited<ReturnType<typeof loadVisibleTask>>;
  try { loaded = await loadVisibleTask(taskId, actor); } catch (e) {
    if (e instanceof TaskReadError) throw new LogistActionError(e.message, e.status, e.code);
    throw e;
  }
  const { raw, core } = loaded;
  const me = actor.scope.me;
  const done = async (noop?: string, run?: Runner): Promise<ActionOutcome> => {
    const fresh = noop ? core : await refreshLiveTask(taskId).catch(() => null);
    const warnings = [...(run?.warnings ?? []), ...(run?.viaWebhook ? [VIA_WEBHOOK_WARNING] : [])];
    return {
      ok: true, task: fresh ? withCan(fresh, actor.scope) : null,
      ...(noop ? { noop } : {}), ...(warnings.length ? { warnings } : {}),
      methods: run?.methods ?? [], viaWebhook: run?.viaWebhook ?? false,
    };
  };
  const noop = noopReason(action.type, { bxStatus: core.bxStatus, logistId: core.logist?.id ?? null }, me);
  if (noop) return done(noop);
  const can = withCan(core, actor.scope).can; // та же функция прав, что у доски (у не-запросов — без «взять»/«переназначить»)
  const deny = (m: string) => { throw new LogistActionError(m, 403, 'forbidden'); };
  const text = 'text' in action ? String(action.text ?? '').trim().slice(0, 6000) : '';
  const run = new Runner(taskId, actor, Number(raw.chatId) || null, files);
  const who = ` · ${actor.name}`;

  switch (action.type) {
    case 'take': {
      if (!can.take) deny('Взять задачу может логист её проекта или руководитель логистов');
      await run.userOrWebhook('tasks.task.update', { taskId, fields: { RESPONSIBLE_ID: me } });
      if (core.bxStatus === 1 || core.bxStatus === 2) await run.userOrWebhook('tasks.task.start', { taskId }).catch(e => { run.warnings.push(`Задача взята, но не переведена «в работу»: ${e instanceof Error ? e.message : e}`); });
      if (run.viaWebhook) await run.comment(`Взял(а) запрос в работу из Монолитики${who}.`, false);
      break;
    }
    case 'message': {
      if (!can.message) deny('Писать в эту задачу нельзя');
      if (!text && !files.length) throw new LogistActionError('Пустое сообщение');
      await run.comment(text, true);
      break;
    }
    case 'ask': {
      if (!can.ask) deny('Задать вопрос менеджеру может исполнитель задачи');
      if (!text) throw new LogistActionError('Напишите вопрос');
      await run.comment(text, true);
      break;
    }
    case 'answer': {
      if (!can.answer) deny('Ответить результатом может исполнитель задачи — сначала возьмите её');
      if (!text) throw new LogistActionError('Напишите ответ');
      await run.answer(text);
      break;
    }
    case 'return': {
      if (!can.return) deny('Вернуть на доработку может постановщик задачи');
      await run.userOrWebhook('tasks.task.disapprove', { taskId });
      if (text || files.length || run.viaWebhook) await run.comment(`${run.viaWebhook ? `Возвращено на доработку из Монолитики${who}.\n\n` : ''}${text}`, false);
      break;
    }
    case 'accept': {
      if (!can.accept) deny('Принять ответ может постановщик задачи');
      await run.userOrWebhook('tasks.task.approve', { taskId });
      if (text || run.viaWebhook) await run.comment(`${run.viaWebhook ? `Ответ принят из Монолитики${who}.\n\n` : ''}${text}`, false);
      break;
    }
    case 'reassign': {
      if (!can.reassign) deny('Переназначать может руководитель логистов');
      const rid = String(action.logistId ?? '');
      if (!/^\d{1,10}$/.test(rid)) throw new LogistActionError('Выберите логиста');
      if (rid === core.logist?.id) return done('Задача уже на этом логисте');
      const u = await read<{ ID: string; ACTIVE?: boolean | string; NAME?: string; LAST_NAME?: string }[]>('user.get', { ID: rid }).catch(() => null);
      const user = u?.[0];
      if (!user || !(user.ACTIVE === true || user.ACTIVE === 'Y')) throw new LogistActionError('Логист не найден среди действующих сотрудников');
      await run.userOrWebhook('tasks.task.update', { taskId, fields: { RESPONSIBLE_ID: rid } });
      const name = [user.NAME, user.LAST_NAME].filter(Boolean).join(' ') || 'Логист';
      await run.comment(`[USER=${rid}]${name}[/USER], запрос переназначен на вас из Монолитики${who}.${text ? `\n${text}` : ''}`, false);
      break;
    }
    case 'competitor': {
      if (!can.competitor) deny('Цену конкурента вписывает менеджер, поставивший запрос');
      const desc = String(raw.description ?? '');
      const rows = productRows(parseTaskDescription(desc)).filter(r => r.kind === 'product');
      const edits = cleanEdits(action.prices).filter(e => rows[e.index]?.name !== e.name || (rows[e.index].competitorPrice ?? null) !== e.price);
      if (!edits.length) return done('Цены конкурента уже такие');
      const next = setCompetitorPrices(desc, edits);
      if (!next) throw new LogistActionError('Таблица товаров в задаче изменилась — обновите карточку и впишите цену ещё раз', 409, 'invalid');
      await run.userOrWebhook('tasks.task.update', { taskId, fields: { DESCRIPTION: next } });
      const lines = edits.map(e => `• ${e.name} — ${e.price == null ? 'цены нет' : `${e.price.toLocaleString('ru-RU')} ₽`}`);
      await run.comment(`${run.viaWebhook ? `Изменено из Монолитики${who}.\n` : ''}Цена конкурента за единицу:\n${lines.join('\n')}`, false);
      break;
    }
  }
  return done(undefined, run);
}
