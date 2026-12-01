// Опросы собраний — чистые функции без БД (клиент и сервер): проверка шаблона, подстановки в тексте вопроса,
// выбор респондентов, кнопки сообщения бота.
import type { PollOption, PollQuestion, PollScore, PollTemplateInput } from './types';

export const RESPONDENTS_RANGE = [1, 10] as const;
export const DELAY_RANGE = [0, 240] as const;
export const MAX_QUESTIONS = 12;
export const MAX_OPTIONS = 6;
/** Битрикс показывает подпись кнопки целиком, но длинная ломает клавиатуру на телефоне. */
export const MAX_LABEL = 40;
const SCORES: readonly PollScore[] = ['positive', 'neutral', 'negative'];

export class PollTemplateError extends Error {}

const clampInt = (v: unknown, lo: number, hi: number, def: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
};

/** Проверка и нормализация шаблона из формы. Бросает PollTemplateError с понятным текстом. Дописывает id вопросов/вариантов. */
export function normalizeTemplate(raw: unknown): PollTemplateInput {
  const b = (raw ?? {}) as Record<string, unknown>;
  const title = String(b.title ?? '').trim().slice(0, 120);
  if (!title) throw new PollTemplateError('Нужно название шаблона');
  const respondents = clampInt(b.respondents, RESPONDENTS_RANGE[0], RESPONDENTS_RANGE[1], 3);
  const delayMin = clampInt(b.delayMin, DELAY_RANGE[0], DELAY_RANGE[1], 15);
  const qs = Array.isArray(b.questions) ? b.questions : [];
  if (!qs.length) throw new PollTemplateError('Добавьте хотя бы один вопрос');
  if (qs.length > MAX_QUESTIONS) throw new PollTemplateError(`Не больше ${MAX_QUESTIONS} вопросов`);
  const usedQ = new Set<string>();
  const questions: PollQuestion[] = qs.map((q0, i) => {
    const q = (q0 ?? {}) as Record<string, unknown>;
    const text = String(q.text ?? '').trim().slice(0, 500);
    if (!text) throw new PollTemplateError(`Вопрос ${i + 1}: пустой текст`);
    const type = q.type === 'text' ? 'text' : 'buttons';
    const weight = Math.min(10, Math.max(0.1, Number(q.weight) || 1));
    let id = typeof q.id === 'string' && /^[a-z0-9_-]{1,20}$/i.test(q.id) && !usedQ.has(q.id) ? q.id : '';
    if (!id) { let k = i + 1; while (usedQ.has(`q${k}`)) k++; id = `q${k}`; }
    usedQ.add(id);
    let options: PollOption[] = [];
    if (type === 'buttons') {
      const os = Array.isArray(q.options) ? q.options : [];
      if (os.length < 2) throw new PollTemplateError(`Вопрос ${i + 1}: нужно минимум 2 варианта ответа`);
      if (os.length > MAX_OPTIONS) throw new PollTemplateError(`Вопрос ${i + 1}: не больше ${MAX_OPTIONS} вариантов`);
      const usedO = new Set<string>();
      options = os.map((o0, j) => {
        const o = (o0 ?? {}) as Record<string, unknown>;
        const label = String(o.label ?? '').trim().slice(0, MAX_LABEL);
        if (!label) throw new PollTemplateError(`Вопрос ${i + 1}, вариант ${j + 1}: пустая подпись`);
        const score = SCORES.includes(o.score as PollScore) ? (o.score as PollScore) : 'neutral';
        let oid = typeof o.id === 'string' && /^[a-z0-9_-]{1,20}$/i.test(o.id) && !usedO.has(o.id) ? o.id : '';
        if (!oid) { let k = j + 1; while (usedO.has(`o${k}`)) k++; oid = `o${k}`; }
        usedO.add(oid);
        return { id: oid, label, score, stop: !!o.stop, redFlag: !!o.redFlag };
      });
    }
    return { id, text, type, weight, options };
  });
  if (!questions.some(q => q.type === 'buttons')) throw new PollTemplateError('Нужен хотя бы один вопрос с кнопками — по ним считается рейтинг');
  return { title, respondents, delayMin, questions, active: b.active === undefined ? true : !!b.active };
}

/** Подстановки {собрание}, {время}, {организатор}. */
export function renderQuestion(text: string, ctx: { meeting: string; time: string; organizer: string }): string {
  return text
    .replace(/\{собрание\}/gi, ctx.meeting)
    .replace(/\{время\}/gi, ctx.time)
    .replace(/\{организатор\}/gi, ctx.organizer);
}

/** Детерминированный ГПСЧ (mulberry32) — для тестов и воспроизводимого выбора. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Кого спросить: n случайных из кандидатов без исключённых (организатор, РОПы, директора, тренер); если известен список
 * менеджеров-продавцов — только они. Приоритет — кого давно не спрашивали (никогда — первыми), внутри равных — случайно.
 * «Давно» — по дню последнего опроса: несколько человек, спрошенных в один день, равны между собой.
 */
export function pickRespondents(opts: {
  candidates: string[];
  exclude: Iterable<string>;
  /** Если задан — кандидат обязан в нём быть (участники-менеджеры). */
  onlyFrom?: Set<string> | null;
  /** bitrix id → когда спрашивали последний раз (ISO / YYYY-MM-DD). */
  lastAsked: Map<string, string>;
  n: number;
  random?: () => number;
}): string[] {
  const ex = new Set(opts.exclude);
  const rnd = opts.random ?? Math.random;
  const pool = [...new Set(opts.candidates)].filter(id => !ex.has(id) && (!opts.onlyFrom || opts.onlyFrom.has(id)));
  const keyed = pool.map(id => ({ id, last: (opts.lastAsked.get(id) ?? '').slice(0, 10), r: rnd() }));
  keyed.sort((a, b) => (a.last === b.last ? a.r - b.r : a.last < b.last ? -1 : 1));
  return keyed.slice(0, Math.max(0, opts.n)).map(x => x.id);
}

/**
 * Куда двигаться после ответа на вопрос qIndex: стоп-ответ или последний вопрос — опрос окончен
 * (status stopped / done), иначе — следующий вопрос.
 */
export function nextStep(questionsCount: number, qIndex: number, option?: { stop: boolean } | null):
  { finished: boolean; status: 'active' | 'done' | 'stopped'; next: number } {
  if (option?.stop) return { finished: true, status: 'stopped', next: qIndex };
  if (qIndex + 1 >= questionsCount) return { finished: true, status: 'done', next: qIndex };
  return { finished: false, status: 'active', next: qIndex + 1 };
}

export const POLL_COMMAND = 'meeting_poll';

/** COMMAND_PARAMS кнопки: «респондент:вопрос:вариант» или «респондент:вопрос:skip». */
export const pollParams = (respondentId: number, qIndex: number, option: string) => `${respondentId}:${qIndex}:${option}`;

export function parsePollParams(raw: string): { respondentId: number; qIndex: number; option: string } | null {
  const m = /^(\d+):(\d+):([a-z0-9_-]{1,20})$/i.exec(raw.trim());
  return m ? { respondentId: Number(m[1]), qIndex: Number(m[2]), option: m[3] } : null;
}

/** Рабочее окно опросов по МСК: будни, 09:00–19:00. */
export const WORK_FROM_HOUR = 9;
export const WORK_TO_HOUR = 19;
export const REMIND_AFTER_MS = 2 * 3600_000;

export function mskParts(ms: number): { date: string; hour: number; dow: number } {
  const d = new Date(ms + 3 * 3600_000);
  return { date: d.toISOString().slice(0, 10), hour: d.getUTCHours(), dow: ((d.getUTCDay() + 6) % 7) + 1 };
}

export const isWorkTime = (ms: number) => {
  const p = mskParts(ms);
  return p.dow <= 5 && p.hour >= WORK_FROM_HOUR && p.hour < WORK_TO_HOUR;
};

/** Когда спрашивать: начало вхождения + длительность + задержка шаблона. */
export const pollDueAt = (occStartIso: string, durationMin: number, delayMin: number) =>
  Date.parse(occStartIso) + (durationMin + delayMin) * 60_000;
