// Попытки сдачи теста (миграции 319, 322) — чистые правила без БД, их проверяет npm run test:tasker.
// Файл без server-only: UI берёт отсюда же подписи для «до сдачи».

/** Свои попытки на тест: 1–5 или UNTIL_PASSED. Пересдачи тренера (retakes_allowed) — сверх этого. */
export const MAX_ATTEMPTS = 5;

/** max_attempts = 0 — «до сдачи» (322, просьба РОПа Осипова 08.12): пока ни одна попытка не сдана, можно начать
 *  ещё одну; после сдачи — стоп. Риск «перебора ответов» (после отправки видны номера ошибок) владелец принимает
 *  осознанно; по умолчанию у теста по-прежнему 1 попытка. */
export const UNTIL_PASSED = 0;
export const isUntilPassed = (maxAttempts: number | null | undefined) => maxAttempts === UNTIL_PASSED;

/** Можно ли начать ещё одну попытку (без открытой). Свои попытки кончаются на первой сданной; пересдачи тренера
 *  (сверх своих) доступны и после сдачи — он разрешил их явно. «До сдачи» — без счёта, пока не сдан. */
export function mayStartAnother(used: number, maxAttempts: number, retakes: number, anyPassed: boolean): boolean {
  if (isUntilPassed(maxAttempts)) return !anyPassed;
  if (used >= maxAttempts + retakes) return false;
  return !anyPassed || used >= maxAttempts;
}

/** Всего попыток назначения: свои + пересдачи тренера; 0 — без лимита («до сдачи»). */
export const limitOf = (maxAttempts: number, retakes: number) => isUntilPassed(maxAttempts) ? 0 : maxAttempts + retakes;

/** Пункты выбора попыток (редактор теста, окно назначения). */
export const ATTEMPT_CHOICES: { value: number; label: string }[] = [
  ...[1, 2, 3, 4, 5].map(n => ({ value: n, label: String(n) })),
  { value: UNTIL_PASSED, label: 'До сдачи (без ограничений)' },
];

/** «попыток 2 из 3» / «попытка 4 · пересдача до сдачи» — для строк результатов и ЛК (limit 0 = до сдачи). */
export function attemptsUsedText(used: number, limit: number): string {
  return limit === 0 ? `${used ? `попыток ${used} · ` : ''}пересдача до сдачи` : `попыток ${used} из ${limit}`;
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
