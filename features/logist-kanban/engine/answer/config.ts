// Выключатели формы «Ответить на запрос». ПО УМОЛЧАНИЮ ВЫКЛЮЧЕНО. На проде env — из start.sh / secrets.env
// (не из .env.local), после правки — рестарт systemd-сервиса.
//
//   LOGIST_ANSWER_FORM=1            — кнопка открывает нашу форму (иначе — задачу в Битриксе, где кнопка коллег)
//   LOGIST_ANSWER_API_URL=<адрес>   — сервис ответов коллег (без завершающего /). Адрес НЕ писать в репозиторий, гид
//                                     и WORKLOG: у его методов нет авторизации. В dev — тестовый стенд (в .env.local).
//   LOGIST_ANSWER_ONLY_TASKS=1,2    — (необязательно) отправлять только по этим задачам
//   LOGIST_ANSWER_ONLY_DEALS=10,11  — (необязательно) отправлять только по этим сделкам — для первой живой проверки
//   LOGIST_ANSWER_DRY_RUN=1|0       — режим проверки: читаем по-настоящему, а записи в Битрикс и в сервис ответов
//                                     НЕ делаем — ответ показывает, что ушло бы. В dev включён, пока явно не задан 0:
//                                     портал Битрикса один, боевой.
//   LOGIST_ANSWER_REPEAT_SEC=600    — не чаще одного ответа на задачу за N секунд без явного «отправить ещё»
//
// Белые списки режут ОТПРАВКУ: форма открывается и считает цены, кнопка «Отправить» — с причиной, почему нельзя.

const on = (v: string | undefined) => v === '1' || v === 'true' || v === 'on';
const off = (v: string | undefined) => v === '0' || v === 'false' || v === 'off';
const idList = (v: string | undefined): Set<number> | null => {
  const ids = (v ?? '').split(',').map(s => Number(s.trim())).filter(n => Number.isInteger(n) && n > 0);
  return ids.length ? new Set(ids) : null;
};

export interface AnswerFlags {
  form: boolean;
  apiUrl: string | null;
  onlyTasks: Set<number> | null;
  onlyDeals: Set<number> | null;
  dryRun: boolean;
  repeatSec: number;
}

export function answerFlags(env: Record<string, string | undefined> = process.env): AnswerFlags {
  const prod = env.NODE_ENV === 'production';
  const url = (env.LOGIST_ANSWER_API_URL ?? '').trim().replace(/\/+$/, '');
  const rs = Number(env.LOGIST_ANSWER_REPEAT_SEC);
  return {
    form: on(env.LOGIST_ANSWER_FORM),
    apiUrl: /^https?:\/\//.test(url) ? url : null,
    onlyTasks: idList(env.LOGIST_ANSWER_ONLY_TASKS),
    onlyDeals: idList(env.LOGIST_ANSWER_ONLY_DEALS),
    dryRun: prod ? on(env.LOGIST_ANSWER_DRY_RUN) : !off(env.LOGIST_ANSWER_DRY_RUN),
    repeatSec: Number.isFinite(rs) && rs >= 0 ? Math.floor(rs) : 600,
  };
}

/** Почему форма по этой задаче не отправляет (null — отправляет). */
export function sendBlockedReason(f: AnswerFlags, taskId: number, dealId: number | null): string | null {
  if (!f.form) return 'Форма выключена (LOGIST_ANSWER_FORM)';
  if (!f.apiUrl) return 'Не задан адрес сервиса ответов (LOGIST_ANSWER_API_URL)';
  if (!dealId) return 'Задача не привязана к сделке — без неё ответ не отправляется';
  if (f.onlyTasks && !f.onlyTasks.has(taskId)) return `Задача ${taskId} не в списке проверки (LOGIST_ANSWER_ONLY_TASKS) — отвечайте кнопкой в Битриксе`;
  if (f.onlyDeals && !f.onlyDeals.has(dealId)) return `Сделка ${dealId} не в списке проверки (LOGIST_ANSWER_ONLY_DEALS) — отвечайте кнопкой в Битриксе`;
  return null;
}
