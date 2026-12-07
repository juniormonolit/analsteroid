// Попытки сдачи теста (миграция 319, правка РОПа 07.12) — чистые правила без БД, их проверяет npm run test:tasker.

/** Свои попытки на тест: 1–5. «Без ограничений» нет — после отправки менеджер видит номера ошибок,
 *  бесконечные попытки превращают тест в перебор ответов. Пересдачи тренера (retakes_allowed) — сверх этого. */
export const MAX_ATTEMPTS = 5;

/** Можно ли начать ещё одну попытку (без открытой). Свои попытки кончаются на первой сданной; пересдачи тренера
 *  (сверх своих) доступны и после сдачи — он разрешил их явно. */
export function mayStartAnother(used: number, maxAttempts: number, retakes: number, anyPassed: boolean): boolean {
  if (used >= maxAttempts + retakes) return false;
  return !anyPassed || used >= maxAttempts;
}

/** Засчитанная попытка — лучшая: сданная выше несданной, затем больший балл, затем более ранняя. */
export function bestOf<T extends { passed: boolean | null; score_percent: string | number | null }>(done: T[]): T | null {
  let best: T | null = null;
  for (const x of done) {
    if (!best) { best = x; continue; }
    const k = (y: T) => [y.passed ? 1 : 0, Number(y.score_percent ?? 0)];
    const [p1, s1] = k(x), [p2, s2] = k(best);
    if (p1 > p2 || (p1 === p2 && s1 > s2)) best = x;
  }
  return best;
}
