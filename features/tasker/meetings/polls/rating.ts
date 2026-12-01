// Рейтинг вхождения собрания по ответам менеджеров (ТЗ tz/2026-11-30_tasker.md п.8, «Рейтинг») — чистые функции.
//  - Респондент: взвешенное среднее по кнопочным ответам (🟢 1, ⚪ 0.5, 🔴 0) → %. Текст в рейтинг не входит.
//  - Вхождение: среднее по ответившим → светофор:
//      🔴 < 40 % или хоть один «красный флаг»;
//      🟡 40–75 % или расхождение ответов (положительный против отрицательного / флага) на вопросе, у которого есть
//         вариант с «красным флагом»;
//      🟢 ≥ 75 %;
//      ⚫ «нет данных» — никто не ответил или все ответившие «не были на собрании» (в минус не идёт, но видно).
//  - Нейтральный стоп-ответ («Меня не было») = «не был на собрании»: респондент не входит в рейтинг и расхождение
//    (правка 01.12), в сводке — отдельно.
//  - По организатору: доля 🟢 среди вхождений с ответами + число вхождений без ответов.
import type {
  MeetingPollView, PollAnswer, PollLight, PollOrganizerStats, PollQuestion, PollRating, PollScore,
} from './types';

export const SCORE_VALUE: Record<PollScore, number> = { positive: 1, neutral: 0.5, negative: 0 };
export const GREEN_FROM = 75;
export const RED_BELOW = 40;

type ScoredAnswer = Pick<PollAnswer, 'type' | 'score' | 'weight' | 'skipped'> & Partial<Pick<PollAnswer, 'stop' | 'redFlag'>>;

/**
 * «Не был на собрании»: закончил опрос нейтральным стоп-ответом («Меня не было»). Такой респондент не входит ни в рейтинг,
 * ни в расхождение (правка 01.12 к ТЗ п.8: нейтральный вариант со стоп-флагом исключает респондента).
 */
export function isAbsent(answers: ScoredAnswer[]): boolean {
  return answers.some(a => a.type === 'buttons' && !a.skipped && a.stop && a.score === 'neutral' && !a.redFlag);
}

/** Взвешенный % респондента по кнопочным ответам; null — кнопочных ответов нет или «не был на собрании». */
export function respondentScore(answers: ScoredAnswer[]): number | null {
  if (isAbsent(answers)) return null;
  let sum = 0, w = 0;
  for (const a of answers) {
    if (a.type !== 'buttons' || a.skipped || !a.score) continue;
    const weight = Number.isFinite(a.weight) && a.weight > 0 ? a.weight : 1;
    sum += SCORE_VALUE[a.score] * weight;
    w += weight;
  }
  return w > 0 ? Math.round((sum / w) * 1000) / 10 : null;
}

/**
 * Вопросы с расхождением: у вопроса есть вариант с «красным флагом», а ответы противоположны — положительный против
 * отрицательного или против варианта с флагом. Нейтральные ответы и «не был на собрании» расхождения не создают.
 * Возвращает id вопросов.
 */
export function discrepantQuestions(questions: PollQuestion[], respondents: { answers: PollAnswer[] }[]): string[] {
  const out: string[] = [];
  for (const q of questions) {
    if (q.type !== 'buttons' || !q.options.some(o => o.redFlag)) continue;
    let pos = false, neg = false;
    for (const r of respondents) {
      if (isAbsent(r.answers)) continue;
      const a = r.answers.find(x => x.questionId === q.id && !x.skipped && x.optionId);
      if (!a) continue;
      if (a.score === 'positive' && !a.redFlag) pos = true;
      if (a.score === 'negative' || a.redFlag) neg = true;
    }
    if (pos && neg) out.push(q.id);
  }
  return out;
}

export function occurrenceRating(questions: PollQuestion[], respondents: { answers: PollAnswer[] }[]): PollRating {
  const asked = respondents.length;
  const absent = respondents.filter(r => isAbsent(r.answers)).length;
  const answered = respondents.map(r => respondentScore(r.answers)).filter((s): s is number => s !== null);
  const redFlag = respondents.some(r => r.answers.some(a => a.redFlag && !a.skipped));
  const discIds = discrepantQuestions(questions, respondents);
  const discrepancies = discIds.map(id => questions.find(q => q.id === id)?.text ?? id);
  if (!answered.length) {
    return {
      light: 'none', score: null, answered: 0, absent, asked, redFlag: false, discrepancies: [],
      reason: absent ? 'ответившие не были на собрании' : asked ? 'никто не ответил' : 'никого не спросили',
    };
  }
  const score = Math.round((answered.reduce((s, x) => s + x, 0) / answered.length) * 10) / 10;
  let light: PollLight;
  let reason: string;
  if (redFlag) { light = 'red'; reason = 'есть ответ с красным флагом'; }
  else if (score < RED_BELOW) { light = 'red'; reason = `${fmtPct(score)} — ниже ${RED_BELOW} %`; }
  else if (discIds.length) { light = 'yellow'; reason = 'ответы расходятся'; }
  else if (score < GREEN_FROM) { light = 'yellow'; reason = `${fmtPct(score)} — от ${RED_BELOW} до ${GREEN_FROM} %`; }
  else { light = 'green'; reason = `${fmtPct(score)} — от ${GREEN_FROM} %`; }
  return { light, score, answered: answered.length, absent, asked, redFlag, discrepancies, reason };
}

export const fmtPct = (n: number) => `${Math.round(n)} %`;

/**
 * Сводка «2 из 3 ответили, 1 не был на собрании: была, до 15 мин, да»: по каждому кнопочному вопросу — самый частый ответ
 * ответивших (при равенстве — через «/»). «Не был на собрании» в ответы не входит, показан отдельно.
 */
export function pollSummary(questions: PollQuestion[], respondents: { answers: PollAnswer[] }[]): string {
  const counted = respondents.filter(r => respondentScore(r.answers) !== null);
  const absent = respondents.filter(r => isAbsent(r.answers)).length;
  const head = `${counted.length} из ${respondents.length} ответили${absent ? `, ${absent} не ${absent === 1 ? 'был' : 'были'} на собрании` : ''}`;
  if (!counted.length) return absent ? head : `${counted.length} из ${respondents.length}: нет ответов`;
  const parts: string[] = [];
  for (const q of questions) {
    if (q.type !== 'buttons') continue;
    const count = new Map<string, number>();
    for (const r of counted) {
      const a = r.answers.find(x => x.questionId === q.id && !x.skipped && x.label);
      if (a) count.set(a.label!, (count.get(a.label!) ?? 0) + 1);
    }
    if (!count.size) continue;
    const max = Math.max(...count.values());
    parts.push([...count].filter(([, n]) => n === max).map(([l]) => l.toLowerCase()).join(' / '));
  }
  return parts.length ? `${head}: ${parts.join(', ')}` : head;
}

/** Респондент с посчитанным % — для карточки. */
export function withScore<T extends { answers: PollAnswer[] }>(r: T): T & { score: number | null; absent: boolean } {
  return { ...r, score: respondentScore(r.answers), absent: isAbsent(r.answers) };
}

/** Доля 🟢 по организатору среди вхождений с ответами. */
export function organizerStats(polls: Pick<MeetingPollView, 'rating'>[], days: number): PollOrganizerStats {
  const s: PollOrganizerStats = { days, total: polls.length, green: 0, yellow: 0, red: 0, none: 0, greenPct: null };
  for (const p of polls) s[p.rating.light]++;
  const withData = s.total - s.none;
  s.greenPct = withData ? Math.round((s.green / withData) * 100) : null;
  return s;
}

