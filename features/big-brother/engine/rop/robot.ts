// «Большой брат» → «День РОПа» (собрание 03.12, ТЗ tz/2026-12-03_big-brother.md, пп. 1–2) — чистые функции без БД:
// пакеты робота Битрикса среди задач «прямо в Битриксе» и чистка переходов статуса / исполнителя из событий Битрикса.
// Проверка: scripts/assert-rop-day-0312.ts.
import type { RopTask } from './types';

/** Пакет робота: задачи «прямо в Битриксе» от одного постановщика в одном сервисе, каждая не дальше ROBOT_GAP_MS
 *  от предыдущей, и таких подряд не меньше ROBOT_MIN. Робот больших чеков (BIG_DEALS_KANBAN_SPEC: «товары ≥ 150 тыс. ₽,
 *  выгрузка утром») ставит задачи от имени РОПа (постановщик = РОП) пачкой за секунды — 03.12 у Осипова 19 задач в 09:01.
 *  Руками в Битриксе задачу быстрее ~20 секунд не создать, поэтому три подряд с разрывом ≤ 20 с — не ручная работа. */
export const ROBOT_GAP_MS = 20_000;
export const ROBOT_MIN = 3;

export function splitRobotBatches(direct: RopTask[]): { manual: RopTask[]; auto: RopTask[] } {
  const by = new Map<string, RopTask[]>();
  for (const t of direct) {
    const k = `${t.creatorId}:${t.service}`;
    const l = by.get(k) ?? [];
    l.push(t);
    by.set(k, l);
  }
  const auto = new Set<RopTask>();
  for (const list of by.values()) {
    list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    let run: RopTask[] = [];
    const flush = () => { if (run.length >= ROBOT_MIN) for (const t of run) auto.add(t); run = []; };
    for (const t of list) {
      const prev = run[run.length - 1];
      if (prev && Date.parse(t.createdAt) - Date.parse(prev.createdAt) > ROBOT_GAP_MS) flush();
      run.push(t);
    }
    flush();
  }
  return { manual: direct.filter(t => !auto.has(t)), auto: direct.filter(t => auto.has(t)).map(t => ({ ...t, auto: true })) };
}

/** Переход задачи Битрикса, сделанный человеком (по событию ONTASKUPDATE из sa.bitrix_task_payload_raw). */
export interface BxTransition {
  /** Кто сделал: STATUS_CHANGED_BY (смена статуса) / CHANGED_BY (смена исполнителя). */
  actor: string;
  taskId: string;
  at: string;
  /** return — из «ждёт контроля» (4) обратно в работу (disapprove); renew — завершённую (5/7) снова открыл;
   *  reassign — сменил исполнителя на другого человека. */
  kind: 'return' | 'renew' | 'reassign';
  /** Новый исполнитель (reassign). */
  toId: string | null;
  groupId: number | null;
  dealId: string | null;
  title: string | null;
  responsibleId: string | null;
  responsibleName: string | null;
}

/** Окно, в котором переход Битрикса считается следом кнопки Монолитики по той же задаче (кнопка канбана → REST). */
export const MONO_ECHO_MS = 10 * 60_000;

/** Чистая часть loadBitrixTransitions: убрать следы Монолитики и повторы одного перехода (Битрикс шлёт событие дважды). */
export function dedupeTransitions(list: BxTransition[], monoAt: Map<string, number[]>): BxTransition[] {
  const last = new Map<string, number>();
  const out: BxTransition[] = [];
  for (const t of [...list].sort((a, b) => a.at.localeCompare(b.at))) {
    const at = Date.parse(t.at);
    if ((monoAt.get(t.taskId) ?? []).some(x => Math.abs(x - at) <= MONO_ECHO_MS)) continue;
    const key = `${t.actor}:${t.taskId}:${t.kind === 'reassign' ? 'reassign' : 'status'}`;
    const prev = last.get(key);
    if (prev != null && at - prev <= MONO_ECHO_MS) continue;
    last.set(key, at);
    out.push(t);
  }
  return out;
}
