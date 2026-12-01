// Опросы после регулярных собраний (ТЗ tz/2026-11-30_tasker.md п.8; миграция 307) — общие типы клиента и сервера.

export type PollScore = 'positive' | 'neutral' | 'negative';
export type PollQuestionType = 'buttons' | 'text';

export interface PollOption {
  /** Стабильный id внутри шаблона (o1, o2…). */
  id: string;
  label: string;
  score: PollScore;
  /** Стоп-ответ: опрос на этом заканчивается. */
  stop: boolean;
  /** Красный флаг: вхождение красное независимо от остального. */
  redFlag: boolean;
}

export interface PollQuestion {
  id: string;
  /** Текст с подстановками {собрание}, {время}, {организатор}. */
  text: string;
  type: PollQuestionType;
  /** Вес в рейтинге респондента (только кнопочные). */
  weight: number;
  options: PollOption[];
}

export interface PollTemplate {
  id: number;
  title: string;
  /** Сколько менеджеров опрашивать за вхождение. */
  respondents: number;
  /** Минут после планового конца вхождения. */
  delayMin: number;
  questions: PollQuestion[];
  active: boolean;
  /** Сколько собраний сейчас с этим шаблоном. */
  meetingsCount: number;
  updatedAt: string | null;
  updatedBy: string | null;
}

export type PollTemplateInput = Pick<PollTemplate, 'title' | 'respondents' | 'delayMin' | 'questions'> & { active?: boolean };

export type RespondentStatus = 'queued' | 'active' | 'done' | 'stopped' | 'partial' | 'no_answer';

/** Светофор вхождения: ⚫ none — никто не ответил (в минус не идёт). */
export type PollLight = 'green' | 'yellow' | 'red' | 'none';

export const LIGHT_EMOJI: Record<PollLight, string> = { green: '🟢', yellow: '🟡', red: '🔴', none: '⚫' };
export const LIGHT_LABEL: Record<PollLight, string> = { green: 'хорошо', yellow: 'есть вопросы', red: 'плохо', none: 'нет ответов' };
export const SCORE_EMOJI: Record<PollScore, string> = { positive: '🟢', neutral: '⚪', negative: '🔴' };
export const SCORE_LABEL: Record<PollScore, string> = { positive: 'положительный', neutral: 'нейтральный', negative: 'отрицательный' };

/** Ответ респондента (снимок на момент ответа). */
export interface PollAnswer {
  questionId: string;
  qIndex: number;
  questionText: string;
  type: PollQuestionType;
  weight: number;
  optionId: string | null;
  label: string | null;
  score: PollScore | null;
  stop: boolean;
  redFlag: boolean;
  text: string | null;
  skipped: boolean;
}

export interface PollRespondent {
  id: number;
  bitrixId: string;
  name: string;
  status: RespondentStatus;
  answers: PollAnswer[];
  /** Взвешенный % по кнопочным ответам; null — кнопочных ответов нет или не был на собрании. */
  score: number | null;
  /** Закончил нейтральным стоп-ответом («Меня не было») — в рейтинг не входит. */
  absent: boolean;
}

export interface PollRating {
  light: PollLight;
  /** Среднее по ответившим, 0–100; null — никто не ответил. */
  score: number | null;
  answered: number;
  /** «Не был на собрании» (нейтральный стоп-ответ) — не входят в рейтинг. */
  absent: number;
  asked: number;
  redFlag: boolean;
  /** Вопросы (тексты) с расхождением ответов. */
  discrepancies: string[];
  /** Почему такой цвет — коротко, для подсказки. */
  reason: string;
}

/** Опрос одного вхождения — для карточки собрания и «Дня РОПа». */
export interface MeetingPollView {
  id: number;
  meetingId: number;
  meetingTitle: string;
  date: string;
  startsAt: string;
  durationMin: number;
  templateTitle: string;
  organizerId: string;
  candidates: number;
  rating: PollRating;
  /** «2 из 3: была, до 15 мин, полезно». */
  summary: string;
  respondents: PollRespondent[];
  /** Ответы на текстовые вопросы (без пропусков). */
  texts: { name: string; question: string; text: string }[];
}

/** Доля 🟢 за период по организатору. */
export interface PollOrganizerStats {
  days: number;
  total: number;
  green: number;
  yellow: number;
  red: number;
  none: number;
  /** Доля 🟢 среди вхождений с ответами, 0–100. */
  greenPct: number | null;
}

/** GET /api/tasker/meeting-polls/templates */
export interface PollTemplatesResponse {
  templates: PollTemplate[];
  /** Функция бота tasker_meeting_polls включена. */
  channelEnabled: boolean;
  /** Миграция 307 накачена. */
  ready: boolean;
}

/** GET /api/tasker/meetings/:id/polls */
export interface MeetingPollsResponse {
  polls: MeetingPollView[];
  stats: { week: PollOrganizerStats; month: PollOrganizerStats } | null;
  ready: boolean;
}
