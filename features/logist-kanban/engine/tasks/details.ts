// Карточка задачи-запроса: задача, описание, все результаты, чат задачи с файлами (как в больших: taskDetails.ts / files.ts).
// Читается по запросу (открыли карточку); видимость проверяет роут той же canSeeTask.
import { fetchChat } from '@/features/big-deals-kanban/engine/taskDetails';
import { fillFileNames } from '@/features/big-deals-kanban/engine/files';
import type { LogistChatMessage, LogistResult, LogistTaskDetails } from './contract';
import { buildCores, fetchRawTask, KIND_UF, projectMap, refreshLiveTask, type RawTask, type TaskCore } from './load';
import { v3Webhook } from './rest';
import { descriptionText, parseTaskDescription, productRows } from './description';
import { visible, withCan, type Viewer } from './board';
import { loadSectionProjects } from './sections';

export class TaskReadError extends Error {
  constructor(message: string, public status: number, public code: 'not_found' | 'forbidden' | 'bitrix' = 'bitrix') { super(message); }
}

export interface V3Result { id: number; text?: string; authorId?: number; createdAt?: string; messageId?: number | null }

/** Результаты задачи с id сообщений чата (REST v3, проверено 04.12). Не вышло — пусто, лента без пометок. */
export async function resultsV3(taskId: number): Promise<V3Result[]> {
  const r = await v3Webhook<{ items?: V3Result[] }>('tasks.task.result.list', { filter: [['taskId', '=', taskId]] })
    .catch(e => { console.warn(`[logist-v2] result.list task=${taskId}:`, e instanceof Error ? e.message : e); return null; });
  return r?.items ?? [];
}

/** Задача из проектов снабжения, видимая смотрящему: сырая из Битрикса + TaskCore. */
export async function loadVisibleTask(taskId: number, v: Viewer, extra: string[] = []): Promise<{ raw: RawTask & { description?: string }; core: TaskCore }> {
  const [raw, projects, sections] = await Promise.all([
    fetchRawTask(taskId, [...new Set([...extra, 'DESCRIPTION', 'DATE_START', ...KIND_UF])]).catch(e => { throw new TaskReadError(`Битрикс не отдал задачу: ${e instanceof Error ? e.message : e}`, 502); }),
    projectMap(),
    loadSectionProjects(),
  ]);
  if (!raw) throw new TaskReadError('Задача не найдена в Битриксе — возможно, удалена', 404, 'not_found');
  // Запросы (проекты снабжения) и задачи колонок «Свои / Дебиторка / Курьеры / Коррекция» (sections.ts).
  const [core] = await buildCores([raw], projects, sections);
  if (!core) throw new TaskReadError('Задача не из канбана логиста', 403, 'forbidden');
  if (!visible(core, v.scope)) throw new TaskReadError('Задача вам не видна', 403, 'forbidden');
  return { raw, core };
}

export async function buildDetails(taskId: number, v: Viewer): Promise<LogistTaskDetails> {
  const { raw, core } = await loadVisibleTask(taskId, v, ['DESCRIPTION']);
  void refreshLiveTask(taskId).catch(() => {}); // заодно освежить снимок доски
  const chatId = Number(raw.chatId) || null;
  const [chat, results] = await Promise.all([
    chatId ? fetchChat(chatId).catch(e => { console.warn(`[logist-v2] чат task=${taskId}:`, e instanceof Error ? e.message : e); return []; }) : Promise.resolve([]),
    resultsV3(taskId),
  ]);
  await fillFileNames(chat, v.scope.me).catch(() => {});
  const resultMsgs = new Set(results.map(r => Number(r.messageId)).filter(Boolean));
  const desc = String(raw.description ?? '');
  const fields = parseTaskDescription(desc);
  const out: LogistChatMessage[] = chat.map(m => ({
    id: m.id, authorId: m.authorId, author: m.author, at: m.at, text: m.text, bb: m.bb ?? m.text, system: m.system,
    isResult: resultMsgs.has(m.id),
    ...(m.edited ? { edited: true } : {}),
    ...(m.files?.length ? { files: m.files.filter(f => f.id).map(f => ({ id: f.id!, name: f.name, url: `/api/logist-kanban/v2/task/${taskId}/file/${f.id}` })) } : {}),
  }));
  const allResults: LogistResult[] = results
    .map(r => ({ text: String(r.text ?? '').trim(), at: r.createdAt ? new Date(r.createdAt).toISOString() : null, authorId: r.authorId ? String(r.authorId) : null }))
    .filter(r => r.text)
    .sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')));
  return {
    task: withCan({ ...core, result: allResults.at(-1) ?? core.result }, v.scope),
    description: descriptionText(desc).slice(0, 8000),
    fields,
    // Таблица товаров и «Поставщики и закупки» — только у запросов.
    products: core.section === 'request' ? productRows(fields) : [],
    results: allResults.length ? allResults : core.result ? [core.result] : [],
    chat: out,
    chatId,
  };
}
