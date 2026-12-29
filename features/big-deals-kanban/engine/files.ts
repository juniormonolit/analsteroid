// Файлы в переписке задачи канбана больших чеков (собрание 30.11, ТЗ п.5: «иногда не открываются — недостаточно прав»,
// «вложения подписывать настоящим именем, а не „Файл 1“»).
//
// Что сверено 30.11 на задаче 181327 (чат 1233530): im.dialog.messages.get вебхуку отдаёт FILE_ID сообщений, но список
// files — пустой, disk.file.get по файлу чата — ACCESS_DENIED: пользователь вебхука (владелец портала-разработчик)
// не участник чата задачи, а права на файлы чата Битрикс даёт только участникам. Поэтому:
//  • открываем через сервер приложения ОТ ИМЕНИ СМОТРЯЩЕГО — его OAuth-токен приложения Битрикса (lib/bitrix/userTokens),
//    если он участник чата, Битрикс отдаёт файл; дальше — вебхуком (файлы, которые грузила сама Монолитика);
//  • с 29.12 — токеном того, кто файл прислал, и участников задачи (Будковский: «почему файлы не открываются из
//    монолитики?»): переписку смотрящий в окне уже видит, а Битрикс файл отдаёт только участникам чата. Только чтение;
//  • никто не может — уводим в Битрикс (/disk/showFile/), там решают права браузерной сессии смотрящего;
//  • имена — тем же путём (кэш в Redis на 30 дней: имя файла Диска не меняется), плюс из подписи «Файл «имя» от …»,
//    которую Монолитика ставит к своим вложениям.
// Только файлы, реально лежащие в чате видимой смотрящему задачи (роут сверяет FILE_ID с сообщениями чата).
import { createHmac, timingSafeEqual } from 'crypto';
import { callAsUser } from '@/lib/bitrix/userTokens';
import { redisReady } from '@/lib/cache/redis';
import { read, taskWebhook } from '@/features/repeat-kanban/engine/createDeal';
import type { BigChatMessage } from './taskDetails';

interface DiskFile { ID?: string | number; NAME?: string; DOWNLOAD_URL?: string; SIZE?: string | number }

const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T | null> =>
  Promise.race([p.catch(() => null), new Promise<null>(r => setTimeout(() => r(null), ms))]);

/** disk.file.get: от имени смотрящего (если есть токен), потом вебхуком, потом — owners (автор сообщения, участники задачи;
 *  право смотрящего на чат проверяет вызывающий). null — доступа нет ни у кого. */
export async function diskFile(fileId: string, viewerId: string | null, timeoutMs = 8000, owners: (string | null | undefined)[] = []): Promise<DiskFile | null> {
  if (!/^\d{1,12}$/.test(fileId)) return null;
  const asUser = viewerId ? await withTimeout(callAsUser<DiskFile>(viewerId, 'disk.file.get', { id: Number(fileId) }), timeoutMs) : null;
  if (asUser?.DOWNLOAD_URL) return asUser;
  const viaHook = await withTimeout(read<DiskFile>('disk.file.get', { id: Number(fileId) }), timeoutMs);
  if (viaHook?.DOWNLOAD_URL) return viaHook;
  const others = [...new Set(owners)].filter((x): x is string => !!x && /^\d+$/.test(x) && x !== '0' && x !== viewerId).slice(0, 4);
  for (const id of others) {
    const f = await withTimeout(callAsUser<DiskFile>(id, 'disk.file.get', { id: Number(fileId) }), timeoutMs);
    if (f?.DOWNLOAD_URL) return f;
  }
  return null;
}

const NAME_KEY = (id: string) => `big-deals:fname:${id}`;

/** Подпись Монолитики к своим вложениям: «Файл «скриншот.png» от …» / «Файлы «a.pdf», «b.png» от …». */
export function namesFromCaption(text: string): string[] {
  const m = /^Файл(?:ы)?\s+((?:«[^»]{1,200}»(?:,\s*)?)+)\s+от\b/.exec(text.trim());
  return m ? [...m[1].matchAll(/«([^»]{1,200})»/g)].map(x => x[1]) : [];
}

/** Дописывает настоящие имена файлам ленты (на месте; «файл» — имя неизвестно). Не дольше ~3 с на карточку. */
export async function fillFileNames(chat: BigChatMessage[] | null, viewerId: string | null): Promise<void> {
  if (!chat?.length) return;
  const unknown: { msg: BigChatMessage; i: number }[] = [];
  for (const msg of chat) {
    if (!msg.files?.length) continue;
    const fromCaption = namesFromCaption(msg.text);
    msg.files.forEach((f, i) => {
      if (f.name !== 'файл') return;
      if (fromCaption.length === msg.files!.length) f.name = fromCaption[i];
      else if (f.id) unknown.push({ msg, i });
    });
  }
  if (!unknown.length) return;
  const redis = await redisReady().catch(() => null);
  const ids = [...new Set(unknown.map(u => u.msg.files![u.i].id!))].slice(-24);
  const names = new Map<string, string>();
  if (redis) {
    const hit = await redis.mget(...ids.map(NAME_KEY)).catch(() => [] as (string | null)[]);
    ids.forEach((id, k) => { if (hit[k]) names.set(id, hit[k]!); });
  }
  await withTimeout(Promise.all(ids.filter(id => !names.has(id)).map(async id => {
    const f = await diskFile(id, viewerId, 2500, [unknown.find(u => u.msg.files![u.i].id === id)?.msg.authorId]);
    if (!f?.NAME) return;
    names.set(id, String(f.NAME));
    await redis?.set(NAME_KEY(id), String(f.NAME), 'EX', 30 * 86_400).catch(() => {});
  })), 3000);
  for (const u of unknown) {
    const f = u.msg.files![u.i];
    const n = f.id ? names.get(f.id) : undefined;
    if (n) f.name = n;
  }
}

/** Ответ-файл: тело с Битрикса потоком, имя — в Content-Disposition (inline: картинки и PDF открываются во вкладке). */
export async function streamDiskFile(downloadUrl: string, name: string): Promise<Response | null> {
  const r = await fetch(downloadUrl, { cache: 'no-store', redirect: 'follow', signal: AbortSignal.timeout(60_000) }).catch(() => null);
  if (!r?.ok || !r.body) return null;
  const type = r.headers.get('content-type') ?? 'application/octet-stream';
  // Битрикс на просроченный/чужой токен отвечает 200 с JSON-ошибкой — не отдаём её как файл.
  if (/application\/json/i.test(type) && !/\.json$/i.test(name)) return null;
  const ascii = name.replace(/[^\x20-\x7e]+/g, '_').replace(/["\\]/g, '_');
  const headers = new Headers({
    'Content-Type': type,
    'Content-Disposition': `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  const len = r.headers.get('content-length');
  if (len) headers.set('Content-Length', len);
  // HTML/SVG из чата не исполняем в нашем домене — только скачивание.
  if (/text\/html|image\/svg|xml/i.test(type)) headers.set('Content-Disposition', headers.get('Content-Disposition')!.replace(/^inline/, 'attachment'));
  return new Response(r.body, { status: 200, headers });
}

// ── Ссылка на своё вложение (роут upload/{diskId}) — подписанная: id файлов Диска идут подряд, без подписи любой
// сотрудник с доступом к канбану перебрал бы чужие скриншоты. Ключ — секрет вебхука (только на сервере).
const sig = (diskId: number) => createHmac('sha256', `big-deals-upload:${taskWebhook()}`).update(String(diskId)).digest('hex').slice(0, 24);

export function uploadLink(diskId: number): string {
  const origin = (process.env.APP_BASE_URL || 'https://monolitika.mlt-it.ru').replace(/\/$/, '');
  return `${origin}/api/big-deals-kanban/upload/${diskId}?s=${sig(diskId)}`;
}

export function uploadSigOk(diskId: number, s: string | null): boolean {
  if (!s || !/^[0-9a-f]{24}$/.test(s)) return false;
  return timingSafeEqual(Buffer.from(s), Buffer.from(sig(diskId)));
}
