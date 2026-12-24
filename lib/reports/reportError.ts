// Тексты ошибок отчёта (#14617): сервер и клиент говорят по-русски, что случилось, вместо
// пустого «Ошибка:». Без зависимостей — годится и роуту, и браузеру.

const BUSY = 'База не успела посчитать отчёт. Повторите через минуту или сузьте период и фильтры.';
const FAILED = 'Отчёт не посчитался из-за сбоя на сервере. Нажмите «Повторить»; если не поможет — напишите разработчикам.';

/** Текст для ответа 500: по ошибке расчёта. Подробности (SQL, значения) — только в логе сервера. */
export function reportFailureText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return /timeout|timed out|too many clients|too many connections|Connection terminated/i.test(msg) ? BUSY : FAILED;
}

/** Текст для неудачного ответа в браузере: `error` из JSON, иначе по коду (тело пустое или HTML прокси). */
export function reportResponseError(status: number, body: string): string {
  try {
    const { error } = JSON.parse(body) as { error?: unknown };
    if (typeof error === 'string' && error.trim()) return error;
  } catch { /* не JSON */ }
  if (status === 401) return 'Сессия закончилась — обновите страницу и войдите снова.';
  if (status === 502 || status === 503 || status === 504) return 'Сервер не ответил вовремя (перезапуск или слишком долгий расчёт). Нажмите «Повторить».';
  return `${FAILED} (код ${status})`;
}
