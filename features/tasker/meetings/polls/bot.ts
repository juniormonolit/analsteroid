// Опрос после собрания — диалог с менеджером в личке бота «Аналитик» (функция tasker_meeting_polls).
// Вопрос — сообщение с кнопками (KEYBOARD, imbot-команда meeting_poll; COMMAND_PARAMS «респондент:вопрос:вариант»).
// Клик приходит ONIMCOMMANDADD (app/api/bitrix/events/route.ts) → ответ пишется со снимком подписи/оценки, сообщение
// правится: кнопки убираются, виден выбранный ответ (повторный клик не засчитывается — q_index уже другой) → следующий
// вопрос. Текстовый вопрос: ответ — обычным сообщением, перехватывается ТОЛЬКО если человеку сейчас задан текстовый
// вопрос опроса (handlePollText — до чатов по сделкам), всегда с кнопкой «Пропустить».
// Ни один обработчик не бросает: события бота обязаны получать 200.
import 'server-only';
import { systemDb } from '@/lib/db/clients';
import { sendBitrixBotMessage, updateBitrixBotMessage, type BotKeyboardButton } from '@/lib/bitrix/notify';
import { getEmployeeDirectory } from '@/lib/org/employeeDirectory';
import { isPollSchemaMissing } from './store';
import { POLL_COMMAND, nextStep, parsePollParams, pollParams, renderQuestion } from './template';
import type { PollOption, PollQuestion } from './types';

export const POLL_CHANNEL = 'tasker_meeting_polls' as const;

interface Current {
  id: string; poll_id: string; bitrix_id: string; status: string; q_index: number; message_id: string | null;
  questions: PollQuestion[]; meeting_title: string; organizer_bitrix_id: string; occ_start: Date; occ_date: string;
}

const CURRENT_SELECT = `SELECT r.id, r.poll_id, r.bitrix_id, r.status, r.q_index, r.message_id, p.questions, p.meeting_title,
       p.organizer_bitrix_id, p.occ_start, p.occ_date::text AS occ_date
  FROM tasker_meeting_poll_respondents r JOIN tasker_meeting_polls p ON p.id = r.poll_id`;

const hm = (d: Date) => new Date(new Date(d).getTime() + 3 * 3600_000).toISOString().slice(11, 16);
const dm = (ymd: string) => `${ymd.slice(8, 10)}.${ymd.slice(5, 7)}`;
const shortName = (n: string) => n.trim().split(/\s+/).slice(0, 2).join(' ');

async function questionText(c: Current, q: PollQuestion, first: boolean): Promise<string> {
  const dir = await getEmployeeDirectory().catch(() => new Map());
  const org = dir.get(Number(c.organizer_bitrix_id))?.name;
  const text = renderQuestion(q.text, { meeting: `«${c.meeting_title}»`, time: hm(c.occ_start), organizer: org ? shortName(org) : 'организатор' });
  const total = c.questions.length;
  const head = first
    ? `[B]Короткий опрос[/B] — собрание «${c.meeting_title}», ${dm(c.occ_date)} в ${hm(c.occ_start)}. ${total} ${total === 1 ? 'вопрос' : total < 5 ? 'вопроса' : 'вопросов'}, займёт минуту. Ответы видит руководство, организатору мы о них не пишем.\n\n`
    : '';
  const tail = q.type === 'text' ? '\n[I]Напишите ответ одним сообщением или нажмите «Пропустить».[/I]' : '';
  return `${head}[B]${c.q_index + 1}/${total}.[/B] ${text}${tail}`;
}

const COLOR: Record<PollOption['score'], string> = { positive: '#27ae60', neutral: '#6b7280', negative: '#c0392b' };

function keyboard(respondentId: number, qIndex: number, q: PollQuestion): BotKeyboardButton[] {
  if (q.type === 'text') {
    return [{ TEXT: 'Пропустить', COMMAND: POLL_COMMAND, COMMAND_PARAMS: pollParams(respondentId, qIndex, 'skip'), DISPLAY: 'LINE', BG_COLOR: '#f5f5f5', TEXT_COLOR: '#1f2937' }];
  }
  return q.options.map(o => ({
    TEXT: o.label, COMMAND: POLL_COMMAND, COMMAND_PARAMS: pollParams(respondentId, qIndex, o.id),
    DISPLAY: 'LINE' as const, BG_COLOR: '#f5f5f5', TEXT_COLOR: COLOR[o.score],
  }));
}

async function loadCurrent(where: string, params: unknown[]): Promise<Current | null> {
  const r = await systemDb().query<Current>(`${CURRENT_SELECT} WHERE ${where} LIMIT 1`, params);
  return r.rows[0] ?? null;
}

/** Отправить текущий вопрос. Возвращает id сообщения (0 — функция выключена / не ушло). */
export async function sendCurrentQuestion(respondentId: number): Promise<number> {
  const c = await loadCurrent('r.id = $1', [respondentId]);
  if (!c || c.status !== 'active') return 0;
  const q = c.questions[c.q_index];
  if (!q) return 0;
  const msgId = await sendBitrixBotMessage(c.bitrix_id, await questionText(c, q, c.q_index === 0), keyboard(Number(c.id), c.q_index, q), POLL_CHANNEL,
    { kind: 'tasker_meeting_poll', entityType: 'tasker_meeting_poll', entityId: c.poll_id });
  if (msgId) await systemDb().query(`UPDATE tasker_meeting_poll_respondents SET message_id = $2 WHERE id = $1`, [respondentId, msgId]);
  return msgId;
}

/** Записать ответ на текущий вопрос и перейти дальше. false — вопрос уже не текущий (повторный клик / гонка). */
async function answerAndAdvance(c: Current, answer: { option?: PollOption; text?: string; skipped?: boolean }, messageId: number | null): Promise<boolean> {
  const q = c.questions[c.q_index];
  if (!q) return false;
  const stop = !!answer.option?.stop;
  const step = nextStep(c.questions.length, c.q_index, answer.option);
  const finished = step.finished;
  const client = await systemDb().connect();
  try {
    await client.query('BEGIN');
    // Сдвиг индекса — условный: второй клик по той же кнопке (или параллельный ретрай Битрикса) сюда не пройдёт.
    const moved = await client.query(
      `UPDATE tasker_meeting_poll_respondents
          SET q_index = $3, status = $4, finished_at = CASE WHEN $5 THEN now() ELSE finished_at END, message_id = NULL
        WHERE id = $1 AND status = 'active' AND q_index = $2`,
      [c.id, c.q_index, step.next, step.status, finished]);
    if (!moved.rowCount) { await client.query('ROLLBACK'); return false; }
    await client.query(
      `INSERT INTO tasker_meeting_poll_answers (respondent_id, question_id, q_index, question_text, q_type, weight, option_id, label, score,
              is_stop, is_red_flag, text_answer, skipped)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT DO NOTHING`,
      [c.id, q.id, c.q_index, q.text, q.type, q.weight || 1, answer.option?.id ?? null, answer.option?.label ?? null, answer.option?.score ?? null,
        stop, !!answer.option?.redFlag, answer.text ?? null, !!answer.skipped]);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }

  // Снять кнопки и показать выбранное (сообщение с вопросом — то, по которому кликнули, или последнее отправленное).
  const msg = messageId || (c.message_id ? Number(c.message_id) : 0);
  if (msg) {
    const shown = answer.option ? `✅ Ваш ответ: [B]${answer.option.label}[/B]` : answer.skipped ? '➖ Пропущено' : '✅ Ответ принят';
    await updateBitrixBotMessage(msg, `${await questionText(c, q, c.q_index === 0)}\n\n${shown}`);
  }
  if (finished) {
    await sendBitrixBotMessage(c.bitrix_id, 'Спасибо, ответы приняты 🙏', undefined, POLL_CHANNEL,
      { kind: 'tasker_meeting_poll_done', entityType: 'tasker_meeting_poll', entityId: c.poll_id }).catch(() => 0);
    // Следующий опрос этого человека, если ждал в очереди (рабочее время проверит джоба; здесь — сразу, если можно).
    const { activateQueued } = await import('./job');
    await activateQueued(Date.now(), c.bitrix_id).catch(e => console.warn('[meeting-polls] очередь:', e instanceof Error ? e.message : e));
  } else {
    await sendCurrentQuestion(Number(c.id));
  }
  return true;
}

/** Клик по кнопке опроса. Возвращает подпись для журнала входящих. */
export async function handlePollClick(opts: { fromUserId: string; params: string; messageId: string }): Promise<string> {
  const p = parsePollParams(opts.params);
  if (!p) return 'опрос: некорректные параметры';
  const messageId = /^\d+$/.test(opts.messageId) ? Number(opts.messageId) : null;
  try {
    const c = await loadCurrent('r.id = $1', [p.respondentId]);
    if (!c || c.bitrix_id !== String(opts.fromUserId)) return 'опрос: чужая кнопка';
    if (c.status !== 'active' || c.q_index !== p.qIndex) {
      // Повторный клик или опрос уже закрыт — не засчитываем; кнопки у старого сообщения снимаем.
      if (messageId && c.status !== 'active') await updateBitrixBotMessage(messageId, 'Опрос уже закрыт — спасибо!');
      return 'опрос: повторный клик';
    }
    const q = c.questions[c.q_index];
    if (!q) return 'опрос: нет вопроса';
    if (p.option === 'skip') {
      if (q.type !== 'text') return 'опрос: пропуск не для этого вопроса';
      await answerAndAdvance(c, { skipped: true }, messageId);
      return `опрос #${c.poll_id}: пропуск`;
    }
    const option = q.options.find(o => o.id === p.option);
    if (!option) return 'опрос: нет варианта';
    const ok = await answerAndAdvance(c, { option }, messageId);
    return ok ? `опрос #${c.poll_id}: ${option.label}` : 'опрос: повторный клик';
  } catch (e) {
    if (!isPollSchemaMissing(e)) console.warn('[meeting-polls] клик:', e instanceof Error ? e.message : e);
    return 'опрос: ошибка';
  }
}

/**
 * Текстовый ответ: true — сообщение забрал опрос (у человека сейчас текстовый вопрос). Иначе сообщение идёт по старой
 * цепочке (чаты по сделкам, «Отчёт», погода). Без миграции / при сбое — false.
 */
export async function handlePollText(fromUserId: string, text: string): Promise<boolean> {
  if (!/^\d+$/.test(fromUserId) || !text.trim()) return false;
  try {
    const c = await loadCurrent(
      `r.bitrix_id = $1 AND r.status = 'active' AND p.questions -> r.q_index ->> 'type' = 'text'`, [String(fromUserId)]);
    if (!c) return false;
    await answerAndAdvance(c, { text: text.trim().slice(0, 4000) }, null);
    return true;
  } catch (e) {
    if (!isPollSchemaMissing(e)) console.warn('[meeting-polls] текстовый ответ:', e instanceof Error ? e.message : e);
    return false;
  }
}
