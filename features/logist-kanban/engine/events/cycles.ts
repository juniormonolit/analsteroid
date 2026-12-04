// Циклы запроса, время ответа и SLA по журналу переходов — чистые функции.
//
// Методика Пульта снабжения (lib/supplyPanel/calc.ts buildTask): цикл 1 — от создания задачи до первого ответа;
// ответ — переход в 4 (ждёт контроля) или сразу в 5 (завершена); возобновление (4/5 → открыта) — новый цикл от
// момента возобновления; «взял» — первое «выполняется» (3) в цикле; ответ без «выполняется» — skip_take.
// Отличие от Пульта: смотрим на «стал», а «было» — только для отсева пустых строк. Журнал собирается из
// нескольких источников с лагом, «было» у строки из вебхука — наше прошлое наблюдение, а не правда Битрикса;
// «стал» надёжен всегда. Поэтому: цикл не отвечен → 4/5 = ответ; отвечен → 5 = принято, открытый = возобновление.
import { DONE_STATUSES, OPEN_STATUSES, OPEN_UNKNOWN, type JournalRow, type SlaInfo, type TaskCycle } from './contract';
import { addWorkHours, workHoursBetween, workHoursLeft, type When } from './worktime';

/** SLA цикла по умолчанию — 3 рабочих часа (решение владельца 19.11), «горит» — за 1 час до дедлайна. */
export const DEFAULT_SLA_HOURS = 3;
export const DEFAULT_SLA_HOT_HOURS = 1;

const isOpen = (s: number) => s === OPEN_UNKNOWN || OPEN_STATUSES.has(s);
const r3 = (x: number) => Math.round(x * 1000) / 1000;

interface Cur {
  n: number; start: string; take: string | null; answer: string | null; accept: string | null;
  reopen: string | null; reopenBy: number | null; answeredBy: number | null;
}
const newCur = (n: number, start: string): Cur =>
  ({ n, start, take: null, answer: null, accept: null, reopen: null, reopenBy: null, answeredBy: null });

/**
 * Циклы задачи. createdAt — создание задачи (старт цикла 1); нет — момент первой строки журнала.
 * Строки — журнал одной задачи в любом порядке.
 */
export function buildTaskCycles(rows: readonly JournalRow[], createdAt: string | null): TaskCycle[] {
  const sorted = [...rows].sort((a, b) => a.at.localeCompare(b.at));
  const start = createdAt ?? sorted[0]?.at;
  if (!start) return [];
  const cycles: Cur[] = [];
  let cur = newCur(1, start);
  const firstResp = sorted.find(r => r.responsibleFrom !== null || r.responsibleTo !== null);
  let resp: number | null = firstResp ? firstResp.responsibleFrom ?? firstResp.responsibleTo : null;
  for (const r of sorted) {
    if (r.responsibleTo !== null) resp = r.responsibleTo;
    const s = r.statusTo;
    if (s === null || (r.statusFrom !== null && r.statusFrom === s)) continue;
    if (cur.answer === null) {
      if (s === 3 && cur.take === null) cur.take = r.at;
      else if (DONE_STATUSES.has(s)) {
        cur.answer = r.at; cur.answeredBy = resp;
        if (s === 5) cur.accept = r.at;
      }
    } else if (s === 5 && cur.accept === null) {
      cur.accept = r.at;
    } else if (isOpen(s)) {
      cur.reopen = r.at; cur.reopenBy = r.changedBy;
      cycles.push(cur);
      cur = newCur(cur.n + 1, r.at);
      if (s === 3) cur.take = r.at;
    }
  }
  cycles.push(cur);
  return cycles.map(c => {
    const skipTake = c.answer !== null ? c.take === null : null;
    return {
      n: c.n, start: c.start, take: c.take, answer: c.answer, accept: c.accept, reopen: c.reopen, reopenBy: c.reopenBy,
      answeredBy: c.answeredBy, skipTake,
      takeH: c.take && c.answer ? r3(workHoursBetween(c.start, c.take)) : null,
      execH: c.take && c.answer ? r3(workHoursBetween(c.take, c.answer)) : null,
      answerH: c.answer ? r3(workHoursBetween(c.start, c.answer)) : null,
      cycleH: c.accept ? r3(workHoursBetween(c.start, c.accept)) : null,
    };
  });
}

/** Время ответа текущего (последнего) цикла в рабочих часах; цикл не отвечен — часы «пока ждут» на now. */
export function answerHours(cycles: readonly TaskCycle[], now: When): { hours: number; answered: boolean } | null {
  const last = cycles[cycles.length - 1];
  if (!last) return null;
  if (last.answerH !== null) return { hours: last.answerH, answered: true };
  return { hours: r3(workHoursBetween(last.start, now)), answered: false };
}

/**
 * SLA текущего цикла: идёт, только пока задача открыта и цикл не отвечен (мяч у логиста).
 * «Вопрос менеджеру» (сообщение в чат без смены статуса) SLA не трогает — решение владельца 04.12.
 */
export function slaState(
  cycles: readonly TaskCycle[], currentStatus: number | null, now: When,
  o: { hours?: number | null; hotHours?: number | null } = {},
): SlaInfo {
  const hours = o.hours ?? DEFAULT_SLA_HOURS;
  const hot = o.hotHours ?? DEFAULT_SLA_HOT_HOURS;
  const last = cycles[cycles.length - 1];
  if (!last || last.answer !== null || currentStatus === null || !isOpen(currentStatus)) {
    return { state: 'none', hours, cycleStart: last && last.answer === null ? last.start : null, deadline: null, leftHours: null };
  }
  const deadline = addWorkHours(last.start, hours);
  const leftHours = workHoursLeft(deadline, now);
  const state = new Date(now).getTime() > deadline.getTime() ? 'overdue' : leftHours <= hot ? 'hot' : 'ok';
  return { state, hours, cycleStart: last.start, deadline: deadline.toISOString(), leftHours };
}
