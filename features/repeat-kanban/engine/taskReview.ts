// Приёмка задачи прямо из канбана (владелец 22.10: «чтобы из канбана можно было принимать задачи и
// сразу браковать сделки. 3 кнопки: принять задачу и закрыть сделку (и выбор стадии), принять задачу,
// отправить на доработку»). Задача проекта 118 в статусе 4 «ждёт контроля»:
//   accept — tasks.task.approve (задача завершена);
//   return — tasks.task.disapprove (обратно в работу) + новый срок, если задан;
//   сделка задачи уже закрыта (отказ или отгружена) — «Откатить и создать задачу» (23.10, ниже).
// Вебхук принадлежит админу портала (2098) — в истории задачи действие будет от него, поэтому
// решение и комментарий РОПа всегда пишутся комментарием задачи ОТ ИМЕНИ нажавшего (как первый
// комментарий при постановке, postToTaskChat). «Закрыть сделку» — тот же путь, что «Сразу в брак»
// (route.ts: markBrakNow + closeDealAsLost).
import { traceBx } from './bxTrace';
import { DealCreateError, read, taskWebhook, writeOnce } from './createDeal';
import { CHAT_FILES_ERROR, CHAT_FILES_WARNING, postTaskMessage, type ChatFile } from './taskChatMessage';
import { REPEAT_PROJECT_GROUP_ID } from './config';
import { callAsUser } from '@/lib/bitrix/userTokens';

/** Действие с задачей от имени нажавшего (его токен приложения), иначе вебхуком (09.11, userTokens.ts). */
async function taskAction(userId: string | null, method: string, params: Record<string, unknown>): Promise<void> {
  const r = await callAsUser(userId, method, params).catch(e => { traceBx(method, false, true); throw new TaskReviewError(e instanceof Error ? e.message : String(e)); });
  if (r !== undefined) traceBx(method, true, true);
  else await writeOnce(taskWebhook(), method, params);
}

export class TaskReviewError extends Error {}

/** «Перенести срок» открытой задачи (16.11, Коваленко: задача просрочена — «нет варианта перенести на сегодня, чтобы
 *  прозванивала ещё раз»). Только задачи проекта 118 этой сделки, не закрытые и не ждущие приёмки (там — окно приёмки).
 *  Срок — от имени РОПа (у исполнителя ALLOW_CHANGE_DEADLINE = N), причина — комментарием в чат задачи от него же. */
export async function rescheduleTask(input: { taskId: number; dealId: number; deadline: string; comment: string; authorId: string | null }): Promise<{ commented: boolean }> {
  // Срок в прошлом допустим — задача сразу просрочена (владелец 14.12: «Да пусть ставят на любое время. Хоть в прошлое»; до 14.12 — отказ, если раньше чем через 5 минут).
  if (!Number.isFinite(new Date(input.deadline).getTime())) throw new TaskReviewError('Не понял срок — выберите дату и время');
  const r = await read<{ task?: BxTask }>('tasks.task.get', { taskId: input.taskId, select: ['ID', 'STATUS', 'GROUP_ID', 'UF_CRM_TASK'] })
    .catch(e => { throw new TaskReviewError(`Битрикс не отдал задачу ${input.taskId}: ${e instanceof Error ? e.message : e}`); });
  const t = r?.task;
  if (!t?.id) { await rememberTaskStatus(input.taskId, 5, new Date().toISOString()); throw new TaskMissingError(`Задача ${input.taskId} удалена в Битриксе — поставьте новую`); }
  if (Number(t.groupId) !== REPEAT_PROJECT_GROUP_ID) throw new TaskReviewError('Задача не из проекта «Повторные продажи»');
  if (!(t.ufCrmTask ?? []).includes(`D_${input.dealId}`)) throw new TaskReviewError('Задача привязана к другой сделке — обновите доску');
  if (String(t.status) === '5') { await rememberTaskStatus(input.taskId, 5, new Date().toISOString()); throw new TaskReviewError('Задача уже закрыта — поставьте новую'); }
  if (String(t.status) === '4') throw new TaskReviewError('Задача ждёт приёмки — решите её в окне приёмки («На доработку» с новым сроком)');
  await taskAction(input.authorId, 'tasks.task.update', { taskId: input.taskId, fields: { DEADLINE: input.deadline } });
  await rememberTaskStatus(input.taskId, Number(t.status), null, input.deadline);
  const when = new Date(input.deadline).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });
  const text = `Срок перенесён на ${when} (канбан повторных, Монолитика).${input.comment.trim() ? `\n${input.comment.trim()}` : ''}`;
  return { commented: (await note(input.taskId, input.authorId, text)).commented };
}

interface BxTask { id?: string; status?: string; responsibleId?: string | null; /** Задачу удалили в Битриксе (checkTask с allowDone). */ deleted?: boolean; groupId?: string; ufCrmTask?: string[] | null; title?: string; closedBy?: string | null; closedDate?: string | null; deadline?: string | null }

// Состояние задачи по Битриксу, которое мы и так узнаём при приёмке (09.11: копия задач sa.bitrix_task_current
// стоит с 08.10 после смерти сервера 62 — доска показывала «ждёт контроля» у задачи, закрытой в Битриксе).
// Запоминаем в Redis на 30 дней; tasks.ts накладывает поверх копии. Лишних запросов в Битрикс нет.
const STATE_TTL = 30 * 86_400;
// deadline (09.11, жалоба Леонида: в «Просрочены» висели задачи, которым срок перенесли в Битриксе после
// 08.10): undefined — срок не узнавали, прежний не трогаем; null — срока нет.
export interface KnownTaskState { status: number; closedAt: string | null; at: string; deadline?: string | null }
export async function rememberTaskStatus(taskId: number, status: number, closedAt: string | null, deadline?: string | null): Promise<void> {
  const { redisReady } = await import('@/lib/cache/redis');
  const r = await redisReady().catch(() => null);
  if (!r) return;
  const key = `repeat:task-status:${taskId}`;
  let dl = deadline;
  if (dl === undefined) {
    const prev = await r.get(key).catch(() => null);
    if (prev) try { dl = (JSON.parse(prev) as KnownTaskState).deadline; } catch { /* битая запись */ }
  }
  const v: KnownTaskState = { status, closedAt, at: new Date().toISOString(), ...(dl !== undefined ? { deadline: dl ? new Date(dl).toISOString() : null } : {}) };
  await r.set(key, JSON.stringify(v), 'EX', STATE_TTL).catch(() => {});
}
export async function knownTaskStatuses(taskIds: number[]): Promise<Map<number, KnownTaskState>> {
  if (!taskIds.length) return new Map();
  const { redisReady } = await import('@/lib/cache/redis');
  const r = await redisReady().catch(() => null);
  if (!r) return new Map();
  const vals = await r.mget(...taskIds.map(id => `repeat:task-status:${id}`)).catch(() => [] as (string | null)[]);
  const out = new Map<number, KnownTaskState>();
  vals.forEach((v, i) => { if (v) try { out.set(taskIds[i], JSON.parse(v)); } catch { /* битая запись */ } });
  return out;
}

/** Кто и когда закрыл — для понятной ошибки («закрыла Светлана Небога 09.11 12:00»). */
async function closedText(t: BxTask): Promise<string> {
  const when = t.closedDate ? new Date(t.closedDate).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' }) : null;
  let who: string | null = null;
  if (t.closedBy) {
    const { analyticsDb } = await import('@/lib/db/clients');
    who = (await analyticsDb().query<{ n: string }>(`SELECT manager_name AS n FROM sa.org_resolved_hierarchy WHERE manager_bitrix_user_id = $1 LIMIT 1`, [String(t.closedBy)])
      .catch(() => ({ rows: [] as { n: string }[] }))).rows[0]?.n ?? `#${t.closedBy}`;
  }
  return [who && `закрыл(а) ${who}`, when].filter(Boolean).join(' ');
}

/** Задача — этого проекта, привязана к этой сделке и ждёт контроля. allowDone — для отката: задачу уже
 *  закрыли в Битриксе руками, это не мешает поставить новую (возвращает status '5'). */
/** Задачи больше нет в Битриксе (удалили). */
export class TaskMissingError extends TaskReviewError {}

export async function checkTask(taskId: number, dealId: number, opts: {
  allowDone?: boolean;
  /** Замена задачи (смена менеджера, откат, удалённая): старая закроется любой (closeReplacedTask), статус не важен. 17.12:
   *  «Сменить менеджера» у ПРОСРОЧЕННОЙ задачи (статус 2/3) падала тут «Задача уже не ждёт приёмки (её вернули в работу)» —
   *  до любой записи в Битрикс, поэтому ни сделка, ни задача не менялись (Билтэкс СПб). */
  anyStatus?: boolean;
} = {}): Promise<BxTask> {
  const r = await read<{ task?: BxTask }>('tasks.task.get', { taskId, select: ['ID', 'STATUS', 'GROUP_ID', 'UF_CRM_TASK', 'TITLE', 'CLOSED_BY', 'CLOSED_DATE', 'DEADLINE', 'RESPONSIBLE_ID'] })
    .catch(e => { throw new TaskReviewError(`Битрикс не отдал задачу ${taskId}: ${e instanceof Error ? e.message : e}`); });
  const t = r?.task;
  if (!t?.id) {
    // Задачу удалили в Битриксе (13.11, Коваленко: РОП удалил задачи, «чтобы менеджеры не видели перепалку» —
    // приёмка падала «не найдена», ни принять, ни поставить новую другому менеджеру). Для решений, где задача
    // всё равно закрывается (allowDone), удалённая = закрытая: доска узнаёт об этом, решение по заказчику идёт дальше.
    if (opts.allowDone) {
      await rememberTaskStatus(taskId, 5, new Date().toISOString());
      return { id: String(taskId), status: '5', deleted: true } as BxTask;
    }
    throw new TaskMissingError(`Задача ${taskId} удалена в Битриксе`);
  }
  if (Number(t.groupId) !== REPEAT_PROJECT_GROUP_ID) throw new TaskReviewError('Задача не из проекта «Повторные продажи»');
  if (!(t.ufCrmTask ?? []).includes(`D_${dealId}`)) throw new TaskReviewError('Задача привязана к другой сделке — обновите доску');
  await rememberTaskStatus(taskId, Number(t.status), t.closedDate ?? null, t.deadline ?? null);
  if (String(t.status) === '5' && (opts.allowDone || opts.anyStatus)) return t;
  if (opts.anyStatus) return t;
  if (String(t.status) === '5') {
    const ct = await closedText(t);
    throw new TaskReviewError(`Задача уже закрыта в Битриксе${ct ? ` — ${ct}` : ''}. Доска об этом не знала: копия задач Битрикса не обновляется с 08.10 (после переезда сервера). Карточка обновится сама.`);
  }
  if (String(t.status) !== '4') throw new TaskReviewError('Задача уже не ждёт приёмки (её вернули в работу) — обновите доску');
  return t;
}

/** Системная строка приёмки/возврата (+ комментарий РОПа) и файлы — в чат задачи (taskChatMessage.ts: файлы прямо в
 *  IM-чат, commentitem их в задачах с чатом теряет). commented — ушёл текст; warnings — что с файлами пошло не так. */
const note = async (taskId: number, authorId: string | null, text: string, files: ChatFile[] = [], authorName?: string | null): Promise<{ commented: boolean; warnings: string[] }> => {
  if (!authorId) return { commented: false, warnings: files.length ? ['Аккаунт не привязан к Битриксу — файлы в задачу не ушли'] : [] };
  const r = await postTaskMessage({ taskId, authorId, authorLabel: authorName || 'РОП', text, files }).catch(e => {
    console.warn(`[repeat-kanban] комментарий приёмки в задачу ${taskId} не ушёл:`, e instanceof Error ? e.message : e);
    return null;
  });
  if (!r) return { commented: false, warnings: files.length ? [CHAT_FILES_WARNING] : [] };
  return { commented: r.text === 'posted', warnings: r.warnings };
};

const wrap = async <T,>(fn: () => Promise<T>) => {
  try { return await fn(); } catch (e) {
    if (e instanceof DealCreateError) throw new TaskReviewError(e.message);
    throw e;
  }
};

/** Принять задачу. Комментарий РОПа (если есть) — в задачу от его имени. */
export async function acceptTask(input: { taskId: number; dealId: number; comment: string | null; authorId: string | null; closing?: string | null; files?: ChatFile[]; authorName?: string | null }): Promise<{ commented: boolean; warnings?: string[] }> {
  // Уже закрыта (09.11, Леонид: первое нажатие прошло, доска не узнала — копия задач стоит с 08.10 —
  // и повторная приёмка падала «задача уже закрыта»). Цель «принять» достигнута: approve пропускаем,
  // остальное (закрыть сделку, брак, отложить) делаем как обычно. Комментарий второй раз не пишем.
  const t = await checkTask(input.taskId, input.dealId, { allowDone: true });
  if (String(t.status) === '5') return { commented: false };
  await wrap(() => taskAction(input.authorId, 'tasks.task.approve', { taskId: input.taskId }));
  await rememberTaskStatus(input.taskId, 5, new Date().toISOString());
  const parts = ['Задача принята в канбане повторных (Монолитика)'];
  if (input.closing) parts.push(`сделка закрыта: ${input.closing}`);
  const text = `${parts.join('; ')}${input.comment?.trim() ? `.\n${input.comment.trim()}` : ''}`;
  return note(input.taskId, input.authorId, text, input.files, input.authorName);
}

/** На доработку: комментарий обязателен (что доделать); новый срок — если старый прошёл или РОП задал. */
/** Возврат на доработку. Срок в прошлом допустим (ТЗ 03.12, п. 6, Осипов: «можно ставить сразу просрочку») — задача
 *  сразу становится просроченной. Битрикс такой DEADLINE не принял — ставим «сейчас + 1 минута» (тоже почти сразу просрочка). */
// Комментарий необязателен (собрание 07.12, Осипов: «при возвращении задачи в работу не надо обязательно писать
// комментарий», как в больших с 23.11): пустой — в чат уходит только системная строка.
export async function returnTask(input: { taskId: number; dealId: number; comment: string; authorId: string | null; deadline: string | null; files?: ChatFile[]; authorName?: string | null }): Promise<{ commented: boolean; deadline: string | null; warnings?: string[] }> {
  const comment = input.comment.trim();
  await checkTask(input.taskId, input.dealId);
  await wrap(() => taskAction(input.authorId, 'tasks.task.disapprove', { taskId: input.taskId }));
  let deadline = input.deadline;
  if (deadline) {
    const set = (d: string) => wrap(() => taskAction(input.authorId, 'tasks.task.update', { taskId: input.taskId, fields: { DEADLINE: d } }));
    const ok = await set(deadline).then(() => true).catch(e => { console.warn(`[repeat-kanban] новый срок задачи ${input.taskId}:`, e instanceof Error ? e.message : e); return false; });
    if (!ok && new Date(deadline).getTime() < Date.now()) {
      const soon = new Date(Date.now() + 60_000).toISOString();
      deadline = await set(soon).then(() => soon).catch(() => null);
    } else if (!ok) deadline = null;
  }
  await rememberTaskStatus(input.taskId, 3, null, deadline ?? undefined); // доска сразу видит «в работе» и новый срок
  const late = !!deadline && new Date(deadline).getTime() <= Date.now() + 60_000;
  const n = await note(input.taskId, input.authorId, `Возвращено на доработку из канбана повторных (Монолитика)${late ? ' — срок уже вышел, задача просрочена' : ''}${comment ? `:\n${comment}` : ''}`, input.files, input.authorName);
  return { deadline, ...n };
}

/** Сообщение в чат задачи без смены статуса (ТЗ 03.12, п. 1 — аналог action `comment` больших). От имени нажавшего.
 *  Отмеченные «@» не-участники — сначала наблюдателями (Битрикс уведомляет об упоминании только участников); добавлять
 *  может РОП задачи, остальным — предупреждение. */
/** Задачу (проект, доступ) проверяет вызывающий — repeatTaskForViewer (engine/taskWindow.ts): checkTask здесь не годится,
 *  он пускает только «ждёт контроля», а писать надо и в задачу в работе. */
export async function commentTask(input: { taskId: number; authorId: string | null; text: string; files?: ChatFile[]; authorName?: string | null;
  addAuditors?: string[]; current: { responsibleId: string | null; createdById: string | null; auditors: string[]; accomplices: string[] }; canManage: boolean;
}): Promise<{ posted: boolean; warnings: string[] }> {
  if (!input.authorId) throw new TaskReviewError('Аккаунт не привязан к Битриксу — писать в задачу нельзя');
  const text = input.text.trim().slice(0, 6000);
  if (!text && !input.files?.length) throw new TaskReviewError('Пустое сообщение');
  const warnings: string[] = [];
  const cur = new Set([input.current.responsibleId, input.current.createdById, ...input.current.auditors, ...input.current.accomplices].filter(Boolean) as string[]);
  const add = [...new Set(input.addAuditors ?? [])].filter(id => /^\d{1,10}$/.test(id) && !cur.has(id) && text.includes(`[USER=${id}]`)).slice(0, 10);
  if (add.length) {
    if (input.canManage) {
      await wrap(() => taskAction(input.authorId, 'tasks.task.update', { taskId: input.taskId, fields: { AUDITORS: [...input.current.auditors, ...add] } }))
        .catch(e => warnings.push(`Наблюдателем не добавили: ${e instanceof Error ? e.message : e}`));
    } else warnings.push('Отмеченный не участник задачи — Битрикс может не прислать ему уведомление. Добавить наблюдателем может РОП задачи.');
  }
  // Текст — от нажавшего; файлы — прямо в IM-чат задачи (taskChatMessage.ts). Пустой текст + файлы — только файлы с
  // подписью «Файл «имя» от …», без отдельного сообщения «Файлы» (17.12, Коваленко: в чат приходило слово вместо файла).
  const r = await postTaskMessage({ taskId: input.taskId, authorId: input.authorId, authorLabel: input.authorName || 'Сотрудник', text, files: input.files ?? [] });
  if (r.text === 'failed') {
    const why = r.textError ? `: ${r.textError instanceof Error ? r.textError.message : r.textError}` : ' — попробуйте ещё раз';
    throw new TaskReviewError(`Битрикс не принял сообщение${why}`);
  }
  if (r.files === 'failed' && !text) throw new TaskReviewError(CHAT_FILES_ERROR);
  warnings.push(...r.warnings);
  return { posted: true, warnings };
}

/** Наблюдатели открытой задачи (ТЗ 03.12, п. 10 — как ParticipantsField больших): tasks.task.update AUDITORS от имени РОПа. */
export async function setTaskAuditors(input: { taskId: number; authorId: string | null; auditors: string[] }): Promise<void> {
  const list = [...new Set(input.auditors.filter(id => /^\d{1,10}$/.test(id)))].slice(0, 30);
  await wrap(() => taskAction(input.authorId, 'tasks.task.update', { taskId: input.taskId, fields: { AUDITORS: list } }));
}

// ── «Откатить и создать задачу» (владелец 23.10, два живых случая). Задача ждёт приёмки, а её сделка
// уже закрыта: 245809 — в отказе (вернули задачу, сделка осталась в отказе), 247490 — отгружена
// (вернули — менеджер «дорабатывает» в закрытой успешной сделке). Вернуть такую задачу нельзя:
// ставим новую тем же путём, что «Поставить задачу» (createRepeatTask: последняя повторная в отказе —
// откатываем её на первую стадию, отгружена — новая сделка), старую принимаем со ссылкой на новую.

export type TaskDealState = 'open' | 'lost' | 'won';

/** Стадия сделки задачи по Битриксу (а не по копии sa — она отстаёт). */
export async function taskDealState(dealId: number): Promise<TaskDealState> {
  const d = await read<{ STAGE_SEMANTIC_ID?: string }>('crm.deal.get', { id: dealId })
    .catch(e => { throw new TaskReviewError(`Битрикс не отдал сделку #${dealId}: ${e instanceof Error ? e.message : e}`); });
  return d?.STAGE_SEMANTIC_ID === 'F' ? 'lost' : d?.STAGE_SEMANTIC_ID === 'S' ? 'won' : 'open';
}

/** Старая задача после отката: принять, в чат — куда ушла работа. Не роняет действие — новая уже стоит. */
export async function closeReplacedTask(input: { taskId: number; authorId: string | null; newTaskId: number; newDealId: number; reopened: boolean; reason?: string }): Promise<boolean> {
  try {
    // approve работает только у «ждёт контроля» (4). Смену менеджера (08.12) делают и из задачи «в работе» /
    // просроченной — её сначала завершаем (с контролем постановщика уйдёт в 4), потом принимаем; как при браке.
    const cur = await read<{ task?: { status?: string } }>('tasks.task.get', { taskId: input.taskId, select: ['ID', 'STATUS'] }).catch(() => null);
    const status = String(cur?.task?.status ?? '4');
    if (status !== '5') {
      if (status !== '4') await taskAction(input.authorId, 'tasks.task.complete', { taskId: input.taskId });
      await taskAction(input.authorId, 'tasks.task.approve', { taskId: input.taskId })
        .catch(e => { if (status === '4') throw e; /* без контроля постановщика complete уже закрыл задачу */ });
    }
    await rememberTaskStatus(input.taskId, 5, new Date().toISOString());
  } catch (e) {
    console.warn(`[repeat-kanban] старая задача ${input.taskId} при откате не закрылась:`, e instanceof Error ? e.message : e);
    return false;
  }
  await note(input.taskId, input.authorId, `Закрыта в канбане повторных (Монолитика): ${input.reason ?? 'сделка уже была закрыта'}, вместо этой задачи поставлена новая #${input.newTaskId} в ${input.reopened ? 'сделке' : 'новой сделке'} #${input.newDealId}.`);
  return true;
}

// ── Фоновое обновление статусов (владелец 09.11: «включи», «батчами и максимально вежливо — не дай бог
// Битрикс затроит»). Пока синк задач Битрикса стоит (копия sa.bitrix_task_current — с 08.10), раз в 30 минут
// в рабочее время спрашиваем Битрикс только про НЕЗАКРЫТЫЕ задачи проекта: из копии и поставленные из
// Монолитики. Пачки по 25 (tasks.task.list), пауза 3 с между пачками, ошибка — пропускаем прогон.
// Выключить — убрать repeatTaskStatus из BACKGROUND_JOBS_ALLOW (secrets.env) и перезапустить; удалить
// целиком — когда синк задач восстановят.
const REFRESH_BATCH = 25;
const REFRESH_PAUSE_MS = 3000;

export async function refreshOpenTaskStatuses(): Promise<{ asked: number; got: number; closed: number; deleted: number }> {
  const { analyticsDb, systemDb } = await import('@/lib/db/clients');
  const copy = await analyticsDb().query<{ id: string }>(
    `SELECT task_id::text AS id FROM sa.bitrix_task_current WHERE group_id = $1 AND NOT is_deleted AND coalesce(status, 0) <> 5`,
    [REPEAT_PROJECT_GROUP_ID],
  );
  const ours = await systemDb().query<{ id: string }>(
    `SELECT DISTINCT task_id::text AS id FROM repeat_kanban_events WHERE task_id IS NOT NULL AND ts > now() - interval '60 days'
     UNION SELECT issued_task_id::text FROM repeat_task_queue WHERE issued_task_id IS NOT NULL AND issued_at > now() - interval '60 days'`,
  ).catch(() => ({ rows: [] as { id: string }[] }));
  const all = [...new Set([...copy.rows, ...ours.rows].map(x => Number(x.id)).filter(n => n > 0))];
  const known = await knownTaskStatuses(all);
  const ids = all.filter(id => known.get(id)?.status !== 5); // закрытые уже не спрашиваем
  let got = 0, closed = 0, deleted = 0;
  for (let i = 0; i < ids.length; i += REFRESH_BATCH) {
    if (i) await new Promise(r => setTimeout(r, REFRESH_PAUSE_MS));
    const chunk = ids.slice(i, i + REFRESH_BATCH);
    const r = await read<{ tasks?: { id: string; status: string; closedDate?: string | null; deadline?: string | null }[] }>(
      'tasks.task.list', { filter: { ID: chunk }, select: ['ID', 'STATUS', 'CLOSED_DATE', 'DEADLINE'] });
    for (const t of r?.tasks ?? []) {
      got++;
      if (Number(t.status) === 5) closed++;
      await rememberTaskStatus(Number(t.id), Number(t.status), t.closedDate ?? null, t.deadline ?? null);
    }
    // Спросили по ID, а Битрикс не вернул — задачу удалили (13.11, задача 172189: копия из Roan удаления не видит,
    // is_deleted всегда false, — карточка вечно висела в «Ждут приёмки»). Вебхук — админский, «нет доступа» исключено.
    // Только при нормальном ответе (массив tasks), иначе сбой Битрикса закрыл бы всю пачку.
    if (Array.isArray(r?.tasks)) {
      const back = new Set(r!.tasks!.map(t => Number(t.id)));
      for (const id of chunk) if (!back.has(id)) { deleted++; await rememberTaskStatus(id, 5, new Date().toISOString()); }
    }
  }
  if (deleted) console.log(`[repeat-kanban] задачи удалены в Битриксе — считаем закрытыми: ${deleted}`);
  // Тем же прогоном (раз в 30 мин): брак снимается, если сделку открыли у другого менеджера (brakReassign.ts, 13.11).
  await import('./brakReassign').then(m => m.liftBrakOnReassign()).catch(e => console.warn('[repeat-kanban] автоснятие брака:', e instanceof Error ? e.message : e));
  return { asked: ids.length, got, closed, deleted };
}

// ── Брак закрывает и задачи (09.11, Леонид: РОП отправил Бурова «Сразу в брак», сделка 244055 уже была в
// отказе, а задача 173401 так и висела «ждёт контроля» — пришлось принимать руками в Битриксе). Задачу
// ставили в Битриксе руками после 08.10 — доска о ней не знала (копия задач стоит), поэтому открытые
// задачи проекта 118 ищем в самом Битриксе: один tasks.task.list по повторным сделкам заказчика (с
// учётом склейки). Ждёт контроля → принять; в работе / ждёт / отложена → завершить (с контролем
// постановщика после завершения она встанет в «ждёт контроля» — тогда ещё и принять). Комментарий —
// от имени РОПа. Не роняет брак: заказчик уже в браке, задачи — сопутствующее.
export interface BrakTasksResult { closed: number[]; failed: number[] }
export async function closeTasksOnBrak(input: { clientKey: string; authorId: string | null; reason: string | null; comment: string | null }): Promise<BrakTasksResult> {
  const out: BrakTasksResult = { closed: [], failed: [] };
  try {
    const { analyticsDb } = await import('@/lib/db/clients');
    const { CLIENT_KEY_SQL } = await import('@/features/customers/engine/clientKey');
    const { memberKeysOf } = await import('@/features/customers/engine/merge');
    const members = await memberKeysOf(input.clientKey);
    const deals = (await analyticsDb().query<{ id: string }>(
      `SELECT deal_id::text AS id FROM (
         SELECT d.deal_id, d.created_at, (${CLIENT_KEY_SQL}) AS client_key FROM sa.deals d
          WHERE d.funnel_id IN (2,3) AND (d.contact_id = ANY($2::bigint[]) OR d.company_id = ANY($2::bigint[]))
       ) t WHERE client_key = ANY($1::text[]) ORDER BY created_at DESC LIMIT 50`,
      [members, members.map(k => Number(k.slice(1)))],
    )).rows.map(x => `D_${x.id}`);
    if (!deals.length) return out;
    const r = await read<{ tasks?: { id: string; status: string; deadline?: string | null }[] }>('tasks.task.list', {
      filter: { GROUP_ID: REPEAT_PROJECT_GROUP_ID, UF_CRM_TASK: deals, '!STATUS': 5 }, select: ['ID', 'STATUS', 'DEADLINE'],
    });
    for (const t of r?.tasks ?? []) {
      const taskId = Number(t.id);
      try {
        if (String(t.status) !== '4') await taskAction(input.authorId, 'tasks.task.complete', { taskId });
        await taskAction(input.authorId, 'tasks.task.approve', { taskId })
          .catch(() => { /* без контроля постановщика complete уже закрыл задачу — approve не нужен */ });
        await rememberTaskStatus(taskId, 5, new Date().toISOString(), t.deadline ?? null);
        const text = `Заказчик отправлен в брак из канбана повторных (Монолитика)${input.reason ? `: ${input.reason}` : ''} — задача закрыта${input.comment?.trim() ? `.\n${input.comment.trim()}` : ''}`;
        await note(taskId, input.authorId, text);
        out.closed.push(taskId);
      } catch (e) {
        console.warn(`[repeat-kanban] задача ${taskId} при браке не закрылась:`, e instanceof Error ? e.message : e);
        out.failed.push(taskId);
      }
    }
  } catch (e) {
    console.warn('[repeat-kanban] задачи при браке не нашлись:', e instanceof Error ? e.message : e);
  }
  return out;
}

// ── Задачи проекта, которых доска не знает (10.11, Ирина Борисова: задача 173624 сдана, а в «Ждут приёмки»
// её нет). Её поставили в Битриксе руками 30.10 — после того как копия задач застыла (08.10), и не из
// Монолитики, так что ни копии, ни нашего журнала. Поэтому сверка ещё и забирает из Битрикса задачи
// группы 118, изменённые с прошлого прогона (первый раз — с 08.10, дальше — только свежие правки:
// обычно одна страница). Хранится в Redis-хеше repeat:bx-tasks; tasks.ts достраивает из него карточки.
export interface BxTaskInfo {
  id: number; dealId: number; status: number; title: string; createdBy: string | null; responsibleId: string | null;
  createdAt: string; deadline: string | null; closedAt: string | null; changedAt: string | null;
}
const BX_TASKS_KEY = 'repeat:bx-tasks';
const BX_SINCE_KEY = 'repeat:bx-tasks:since';
const BX_SINCE_START = '2026-10-08T00:00:00+03:00'; // копия задач стоит с 08.10
const PAGE = 50;

export async function knownBxTasks(dealIds: number[]): Promise<BxTaskInfo[]> {
  if (!dealIds.length) return [];
  const { redisReady } = await import('@/lib/cache/redis');
  const r = await redisReady().catch(() => null);
  if (!r) return [];
  const all = await r.hgetall(BX_TASKS_KEY).catch(() => ({} as Record<string, string>));
  const want = new Set(dealIds);
  const out: BxTaskInfo[] = [];
  for (const v of Object.values(all ?? {})) {
    try { const t = JSON.parse(v) as BxTaskInfo; if (want.has(t.dealId)) out.push(t); } catch { /* битая запись */ }
  }
  return out;
}

export async function syncChangedProjectTasks(): Promise<{ pages: number; got: number }> {
  const { redisReady } = await import('@/lib/cache/redis');
  const r = await redisReady().catch(() => null);
  if (!r) return { pages: 0, got: 0 };
  const startedAt = new Date();
  const sinceRaw = (await r.get(BX_SINCE_KEY).catch(() => null)) ?? BX_SINCE_START;
  const since = new Date(new Date(sinceRaw).getTime() - 5 * 60_000).toISOString(); // нахлёст 5 мин
  let pages = 0, got = 0;
  for (let start = 0; ; start += PAGE) {
    if (pages) await new Promise(res => setTimeout(res, REFRESH_PAUSE_MS));
    const page = await read<{ tasks?: { id: string; status: string; title?: string; createdBy?: string; responsibleId?: string; createdDate?: string; deadline?: string | null; closedDate?: string | null; changedDate?: string | null; ufCrmTask?: string[] | null }[] }>(
      'tasks.task.list', {
        filter: { GROUP_ID: REPEAT_PROJECT_GROUP_ID, '>CHANGED_DATE': since },
        select: ['ID', 'STATUS', 'TITLE', 'CREATED_BY', 'RESPONSIBLE_ID', 'CREATED_DATE', 'DEADLINE', 'CLOSED_DATE', 'CHANGED_DATE', 'UF_CRM_TASK'],
        order: { ID: 'asc' }, start,
      });
    pages++;
    const tasks = page?.tasks ?? [];
    for (const t of tasks) {
      got++;
      await rememberTaskStatus(Number(t.id), Number(t.status), t.closedDate ?? null, t.deadline ?? null);
      const dealId = Number((t.ufCrmTask ?? []).find(x => x.startsWith('D_'))?.slice(2));
      if (!dealId) continue;
      const info: BxTaskInfo = {
        id: Number(t.id), dealId, status: Number(t.status), title: t.title ?? '', createdBy: t.createdBy ?? null, responsibleId: t.responsibleId ?? null,
        createdAt: t.createdDate ? new Date(t.createdDate).toISOString() : new Date().toISOString(),
        deadline: t.deadline ? new Date(t.deadline).toISOString() : null, closedAt: t.closedDate ? new Date(t.closedDate).toISOString() : null,
        changedAt: t.changedDate ? new Date(t.changedDate).toISOString() : null,
      };
      await r.hset(BX_TASKS_KEY, String(info.id), JSON.stringify(info)).catch(() => {});
    }
    if (tasks.length < PAGE || pages >= 60) break; // 60 страниц = 3000 задач — предохранитель
  }
  await r.expire(BX_TASKS_KEY, 60 * 86_400).catch(() => {});
  await r.set(BX_SINCE_KEY, startedAt.toISOString()).catch(() => {});
  return { pages, got };
}
