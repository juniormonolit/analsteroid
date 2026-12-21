// Опросы собраний — хранение (миграция 307): шаблоны, опросы вхождений с ответами, права.
// Без миграции (42P01 / 42703) всё деградирует молча: шаблонов нет, опросов нет, UI не падает.
import 'server-only';
import { isViewAllRole } from '@/lib/auth/readOnly';
import { systemDb } from '@/lib/db/clients';
import type { SessionUser } from '@/lib/auth/session';
import { hasFullManagerAccess } from '@/lib/org/managerAccess';
import { canManageTemplates } from '../../engine/templates';
import { TaskerError } from '../../engine/config';
import { getEmployeeDirectory } from '@/lib/org/employeeDirectory';
import { occurrenceRating, organizerStats, pollSummary, withScore } from './rating';
import { normalizeTemplate, PollTemplateError } from './template';
import type {
  MeetingPollView, PollAnswer, PollOrganizerStats, PollQuestion, PollRespondent, PollTemplate, RespondentStatus,
} from './types';

/** Нет таблиц/колонок миграции 307. */
export const isPollSchemaMissing = (e: unknown) => {
  const code = (e as { code?: string })?.code;
  return code === '42P01' || code === '42703';
};

// ── права ───────────────────────────────────────────────────────────────────
// Шаблоны и шаблон у собрания — админы+ (существующее право настроек Задачника: «Администратор», супер-админ,
// action.tasker.templates). Результаты видят они же и директор. РОПу об опросе не сообщаем (решение владельца 01.12):
// организатор не видит опросы своих собраний, если он не админ.

export const canManagePolls = (s: SessionUser) => canManageTemplates(s);
export const canViewPolls = (s: SessionUser) => canManagePolls(s) || s.roleName === 'Директор' || isViewAllRole(s);
export function canViewMeetingPolls(s: SessionUser, organizerId: string): boolean {
  if (!canViewPolls(s)) return false;
  if (hasFullManagerAccess(s)) return true;
  return !s.bitrixUserId || String(s.bitrixUserId) !== String(organizerId);
}

// ── шаблоны ─────────────────────────────────────────────────────────────────

interface TemplateRow {
  id: string; title: string; respondents: number; delay_min: number; questions: PollQuestion[]; active: boolean;
  updated_at: Date | null; updated_by_name: string | null; meetings: number;
}

const mapTemplate = (r: TemplateRow): PollTemplate => ({
  id: Number(r.id), title: r.title, respondents: r.respondents, delayMin: r.delay_min, questions: r.questions ?? [],
  active: r.active, meetingsCount: Number(r.meetings ?? 0),
  updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null, updatedBy: r.updated_by_name,
});

/** null — миграции нет. */
export async function listPollTemplates(): Promise<PollTemplate[] | null> {
  try {
    const r = await systemDb().query<TemplateRow>(
      `SELECT t.*, (SELECT count(*)::int FROM tasker_meetings m WHERE m.poll_template_id = t.id AND m.cancelled_at IS NULL) AS meetings
         FROM tasker_poll_templates t ORDER BY t.active DESC, t.title, t.id`);
    return r.rows.map(mapTemplate);
  } catch (e) {
    if (isPollSchemaMissing(e)) return null;
    throw e;
  }
}

/** Активные шаблоны для поля «Шаблон опроса» в форме собрания. */
export async function pollTemplateOptions(): Promise<{ id: number; title: string }[]> {
  const all = await listPollTemplates().catch(() => null);
  return (all ?? []).filter(t => t.active).map(t => ({ id: t.id, title: t.title }));
}

function norm(raw: unknown) {
  try { return normalizeTemplate(raw); }
  catch (e) { if (e instanceof PollTemplateError) throw new TaskerError(e.message); throw e; }
}

export async function createPollTemplate(session: SessionUser, raw: unknown): Promise<number> {
  if (!canManagePolls(session)) throw new TaskerError('Шаблоны опросов правят администраторы', 'forbidden', 403);
  const t = norm(raw);
  try {
    const r = await systemDb().query<{ id: string }>(
      `INSERT INTO tasker_poll_templates (title, respondents, delay_min, questions, active, created_by_name, updated_by_name)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6, $6) RETURNING id`,
      [t.title, t.respondents, t.delayMin, JSON.stringify(t.questions), t.active ?? true, session.displayName]);
    return Number(r.rows[0].id);
  } catch (e) {
    if (isPollSchemaMissing(e)) throw new TaskerError('Опросы ещё не включены: нужна миграция 307', 'not_configured', 409);
    throw e;
  }
}

export async function updatePollTemplate(session: SessionUser, id: number, raw: unknown): Promise<void> {
  if (!canManagePolls(session)) throw new TaskerError('Шаблоны опросов правят администраторы', 'forbidden', 403);
  const b = (raw ?? {}) as Record<string, unknown>;
  // Только архив/возврат — без полной формы.
  if (Object.keys(b).length === 1 && 'active' in b) {
    await systemDb().query(`UPDATE tasker_poll_templates SET active = $2, updated_by_name = $3, updated_at = now() WHERE id = $1`,
      [id, !!b.active, session.displayName]);
    return;
  }
  const t = norm(raw);
  const r = await systemDb().query(
    `UPDATE tasker_poll_templates SET title = $2, respondents = $3, delay_min = $4, questions = $5::jsonb, active = $6,
            updated_by_name = $7, updated_at = now() WHERE id = $1`,
    [id, t.title, t.respondents, t.delayMin, JSON.stringify(t.questions), t.active ?? true, session.displayName]);
  if (!r.rowCount) throw new TaskerError('Шаблон не найден', 'forbidden', 404);
}

/**
 * Шаблон у собрания (форма собрания; только админы+). Смена шаблона (или включение) ставит poll_enabled_at = now():
 * опрашиваем только вхождения после включения. undefined — поле не трогаем (РОП правит своё собрание без этого поля).
 */
export async function setMeetingPollTemplate(session: SessionUser, meetingId: number, templateId: unknown): Promise<void> {
  if (templateId === undefined) return;
  if (!canManagePolls(session)) throw new TaskerError('Шаблон опроса у собрания выбирают администраторы', 'forbidden', 403);
  const tid = templateId === null || templateId === '' ? null : Number(templateId);
  if (tid !== null && (!Number.isInteger(tid) || tid <= 0)) throw new TaskerError('Некорректный шаблон опроса');
  try {
    if (tid !== null) {
      const t = await systemDb().query(`SELECT 1 FROM tasker_poll_templates WHERE id = $1 AND active`, [tid]);
      if (!t.rowCount) throw new TaskerError('Шаблон опроса не найден или в архиве');
    }
    await systemDb().query(
      `UPDATE tasker_meetings SET poll_template_id = $2,
              poll_enabled_at = CASE WHEN $2::bigint IS NULL THEN NULL
                                     WHEN poll_template_id IS DISTINCT FROM $2::bigint THEN now() ELSE poll_enabled_at END
        WHERE id = $1`, [meetingId, tid]);
  } catch (e) {
    if (isPollSchemaMissing(e)) {
      if (tid === null) return;
      throw new TaskerError('Опросы ещё не включены: нужна миграция 307', 'not_configured', 409);
    }
    throw e;
  }
}

// ── опросы вхождений ────────────────────────────────────────────────────────

interface PollRow {
  id: string; meeting_id: string; occ_date: string; template_title: string; questions: PollQuestion[]; meeting_title: string;
  organizer_bitrix_id: string; occ_start: Date; duration_min: number; candidates: number;
}
interface RespRow { id: string; poll_id: string; bitrix_id: string; name: string | null; status: RespondentStatus }
interface AnswerRow {
  respondent_id: string; question_id: string; q_index: number; question_text: string; q_type: 'buttons' | 'text'; weight: string;
  option_id: string | null; label: string | null; score: PollAnswer['score']; is_stop: boolean; is_red_flag: boolean;
  text_answer: string | null; skipped: boolean;
}

export const mapAnswer = (a: AnswerRow): PollAnswer => ({
  questionId: a.question_id, qIndex: a.q_index, questionText: a.question_text, type: a.q_type, weight: Number(a.weight) || 1,
  optionId: a.option_id, label: a.label, score: a.score, stop: a.is_stop, redFlag: a.is_red_flag, text: a.text_answer, skipped: a.skipped,
});

/** Собрать вид опроса из строк (чистая — тестируется). */
export function buildPollView(p: PollRow, resp: (Omit<PollRespondent, 'score' | 'absent'>)[]): MeetingPollView {
  const respondents = resp.map(withScore);
  const texts: MeetingPollView['texts'] = [];
  for (const r of respondents) {
    for (const a of r.answers) if (a.type === 'text' && !a.skipped && a.text?.trim()) texts.push({ name: r.name, question: a.questionText, text: a.text.trim() });
  }
  return {
    id: Number(p.id), meetingId: Number(p.meeting_id), meetingTitle: p.meeting_title, date: p.occ_date,
    startsAt: new Date(p.occ_start).toISOString(), durationMin: p.duration_min, templateTitle: p.template_title,
    organizerId: p.organizer_bitrix_id, candidates: p.candidates,
    rating: occurrenceRating(p.questions ?? [], respondents), summary: pollSummary(p.questions ?? [], respondents),
    respondents, texts,
  };
}

/** Опросы по фильтру; null — миграции нет. */
export async function loadPollViews(f: { meetingId?: number; organizerIds?: string[]; from: string; to: string; limit?: number }): Promise<MeetingPollView[] | null> {
  try {
    const where: string[] = ['p.occ_date BETWEEN $1::date AND $2::date'];
    const params: unknown[] = [f.from, f.to];
    if (f.meetingId) { params.push(f.meetingId); where.push(`p.meeting_id = $${params.length}`); }
    if (f.organizerIds) { params.push(f.organizerIds); where.push(`p.organizer_bitrix_id = ANY($${params.length}::text[])`); }
    params.push(f.limit ?? 200);
    const polls = await systemDb().query<PollRow>(
      `SELECT p.id, p.meeting_id, p.occ_date::text AS occ_date, p.template_title, p.questions, p.meeting_title, p.organizer_bitrix_id,
              p.occ_start, p.duration_min, p.candidates
         FROM tasker_meeting_polls p WHERE ${where.join(' AND ')} ORDER BY p.occ_start DESC LIMIT $${params.length}`, params);
    if (!polls.rows.length) return [];
    const ids = polls.rows.map(p => p.id);
    const resp = await systemDb().query<RespRow>(
      `SELECT id, poll_id, bitrix_id, name, status FROM tasker_meeting_poll_respondents WHERE poll_id = ANY($1::bigint[]) ORDER BY id`, [ids]);
    const ans = resp.rows.length ? await systemDb().query<AnswerRow>(
      `SELECT * FROM tasker_meeting_poll_answers WHERE respondent_id = ANY($1::bigint[]) ORDER BY q_index`, [resp.rows.map(r => r.id)]) : { rows: [] as AnswerRow[] };
    const dir = await getEmployeeDirectory().catch(() => new Map());
    const byResp = new Map<string, PollAnswer[]>();
    for (const a of ans.rows) byResp.set(a.respondent_id, [...(byResp.get(a.respondent_id) ?? []), mapAnswer(a)]);
    const byPoll = new Map<string, Omit<PollRespondent, 'score' | 'absent'>[]>();
    for (const r of resp.rows) {
      byPoll.set(r.poll_id, [...(byPoll.get(r.poll_id) ?? []), {
        id: Number(r.id), bitrixId: r.bitrix_id, name: r.name ?? dir.get(Number(r.bitrix_id))?.name ?? `#${r.bitrix_id}`,
        status: r.status, answers: byResp.get(r.id) ?? [],
      }]);
    }
    return polls.rows.map(p => buildPollView(p, byPoll.get(p.id) ?? []));
  } catch (e) {
    if (isPollSchemaMissing(e)) return null;
    throw e;
  }
}

const mskYmd = (ms: number) => new Date(ms + 3 * 3600_000).toISOString().slice(0, 10);

/** Доля 🟢 по организатору за 7 и 30 дней (до сегодня включительно). */
export async function organizerPollStats(organizerId: string, now = Date.now()): Promise<{ week: PollOrganizerStats; month: PollOrganizerStats } | null> {
  const to = mskYmd(now);
  const views = await loadPollViews({ organizerIds: [organizerId], from: mskYmd(now - 29 * 86400_000), to, limit: 500 });
  if (!views) return null;
  const weekFrom = mskYmd(now - 6 * 86400_000);
  return { week: organizerStats(views.filter(v => v.date >= weekFrom), 7), month: organizerStats(views, 30) };
}
