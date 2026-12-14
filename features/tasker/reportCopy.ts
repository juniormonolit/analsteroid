// Отчёт «Что сделано», скопированный у тренера (собрание 14.12: Новиков и Девришев вставляют в отчёт комментарий тренера
// слово в слово). Чистая функция — и сервер (закрытие задачи, patch.ts), и окно задачи (пометка для РОПа).
// Сходство — по символам после нормализации (регистр, ё/е, пунктуация, пробелы): 1 − расстояние Левенштейна / длина
// длинной строки. «Комментарий + пара слов от себя» тоже копия — пока добавлено меньше ~15 %.

/** С какого сходства отчёт считается копией комментария тренера. */
export const REPORT_COPY_THRESHOLD = 0.85;
/** Короткие комментарии («ок», «был») не сравниваем — совпадение там ничего не значит. */
const MIN_LEN = 20;

export function normalizeReport(s: string): string {
  return s.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Сходство 0…1 двух нормализованных строк. */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const n = a.length, m = b.length;
  if (!n || !m) return 0;
  // Длины слишком разные — сходство заведомо ниже порога, не считаем O(n·m).
  if (Math.min(n, m) / Math.max(n, m) < REPORT_COPY_THRESHOLD - 0.05) return Math.min(n, m) / Math.max(n, m);
  let prev = Array.from({ length: m + 1 }, (_, j) => j);
  let cur = new Array<number>(m + 1);
  for (let i = 1; i <= n; i++) {
    cur[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= m; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca === b.charCodeAt(j - 1) ? 0 : 1));
    }
    [prev, cur] = [cur, prev];
  }
  return 1 - prev[m] / Math.max(n, m);
}

/** Отчёт — копия одного из комментариев тренера? Возвращает этот комментарий (или null). */
export function copiedTrainerFeedback(note: string, feedbacks: (string | null | undefined)[]): string | null {
  const a = normalizeReport(note);
  if (a.length < MIN_LEN) return null;
  for (const f of feedbacks) {
    if (!f) continue;
    const b = normalizeReport(f);
    if (b.length < MIN_LEN) continue;
    if (similarity(a, b) >= REPORT_COPY_THRESHOLD) return f;
  }
  return null;
}

export const REPORT_COPY_MESSAGE =
  'Отчёт почти слово в слово повторяет комментарий тренера. Напишите своими словами, что вы сделали с менеджером после занятия.';
