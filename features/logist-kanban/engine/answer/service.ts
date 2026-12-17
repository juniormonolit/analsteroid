// Клиент сервиса ответов коллег (MONOLITIKA_BUTTON.md, п. 3.5, 4, 5.5) — ТОЛЬКО с нашего сервера: у методов нет
// авторизации, адрес (LOGIST_ANSWER_API_URL) в браузер не уходит, CORS на бою выключен. Справочники кэшируются
// в памяти процесса на 5 минут. POST /api/logisti — без автоповтора: защиты от дублей у сервиса нет.
import { answerFlags } from './config';
import type { AnswerCategory, AnswerMargins, AnswerNomenclature, AnswerProduction } from './contract';

export class AnswerServiceError extends Error {
  /** unsure — запрос ушёл, но ответа не дождались (мог пройти). */
  constructor(message: string, public unsure = false) { super(message); }
}

function base(): string {
  const u = answerFlags().apiUrl;
  if (!u) throw new AnswerServiceError('Не задан адрес сервиса ответов (LOGIST_ANSWER_API_URL)');
  return u;
}

async function call<T>(path: string, init: RequestInit = {}, timeoutMs = 20_000): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${base()}${path}`, { ...init, signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
  } catch (e) {
    // Путь без query: в нём бывает поисковая строка логиста.
    throw new AnswerServiceError(`Сервис ответов не ответил (${path.split('?')[0]}): ${e instanceof Error ? e.message : e}`, init.method === 'POST');
  }
  const j = await res.json().catch(() => null) as (T & { success?: boolean; error?: string; message?: string }) | null;
  // /api/logisti может ответить 200 без JSON — это успех; справочники без JSON — ошибка.
  if (res.ok && !j && init.method === 'POST') return null as T;
  if (!res.ok || !j || j.success === false) {
    throw new AnswerServiceError(`Сервис ответов ${path.split('?')[0]}: HTTP ${res.status}${j?.error || j?.message ? ` — ${String(j.error || j.message).slice(0, 200)}` : ''}`);
  }
  return j;
}

const memo = new Map<string, { at: number; v: unknown }>();
async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.v as T;
  const v = await fn();
  memo.set(key, { at: Date.now(), v });
  return v;
}
const TTL = 5 * 60_000;

export async function searchNomenclature(query: string, limit = 50): Promise<AnswerNomenclature[]> {
  const q = query.trim().slice(0, 120);
  if (q.length < 2) return [];
  const j = await call<{ data?: AnswerNomenclature[] }>(`/api/adminka/search?${new URLSearchParams({ query: q, limit: String(Math.min(50, limit)) })}`);
  return (j.data ?? []).map(x => ({
    bitrix_id: x.bitrix_id != null && String(x.bitrix_id).trim() ? String(x.bitrix_id) : null,
    name: String(x.name ?? ''), category: x.category ?? null, measure: x.measure ?? null,
  })).filter(x => x.name);
}

export const getProductions = () => cached('productions', TTL, async () =>
  ((await call<{ productions?: AnswerProduction[] }>('/api/getProductions')).productions ?? []).filter(p => p?.production));

export const getUnits = () => cached('units', TTL, async () =>
  ((await call<{ units?: string[] }>('/api/getUnits')).units ?? []).filter(Boolean));

export const getMargins = () => cached('margins', TTL, async () => {
  const d = (await call<{ data?: Partial<AnswerMargins> }>('/api/margins')).data ?? {};
  return {
    region: d.region ?? [], priceList: d.priceList ?? [], category: d.category ?? [], production: d.production ?? [], priceListIndex: d.priceListIndex ?? {},
  } satisfies AnswerMargins;
});

export async function getCategories(items: { name: string; bitrixId: string | null }[]): Promise<(AnswerCategory | null)[]> {
  if (!items.length) return [];
  const j = await call<{ data?: (AnswerCategory | null)[] }>('/api/getCategories', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: items.map(i => ({ name: i.name, bitrixId: i.bitrixId ?? '' })) }),
  });
  // GET-подобный по смыслу (ничего не пишет) — «unsure» к нему не относится.
  return items.map((_, i) => j.data?.[i] ?? null);
}

/** Регион ответственного: СПБ / МСК / КРД. Не вышло — null (форма даст выбрать). */
export async function userRegion(responsibleId: string | null): Promise<string | null> {
  if (!responsibleId || !/^\d+$/.test(responsibleId)) return null;
  try {
    const j = await call<{ data?: { region?: string | null } }>(`/api/user-department/${responsibleId}`, {}, 10_000);
    return normRegion(j.data?.region ?? null);
  } catch (e) {
    console.warn('[logist-answer] регион ответственного:', e instanceof Error ? e.message : e);
    return null;
  }
}

export function normRegion(r: string | null | undefined): string | null {
  const s = String(r ?? '').trim().toUpperCase();
  if (s === 'СПБ' || s === 'МСК' || s === 'КРД') return s;
  if (/ПЕТЕРБ|СПБ|ЛЕНИНГР/.test(s)) return 'СПБ';
  if (/МОСКВ|МСК/.test(s)) return 'МСК';
  if (/КРАСНОД|КРД/.test(s)) return 'КРД';
  return null;
}

/** POST /api/logisti. Таймаут — unsure (строки могли записаться; повтор задвоит). */
export async function postLogisti(payload: unknown): Promise<void> {
  await call<unknown>('/api/logisti', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }, 30_000);
}
