'use client';
// Карточка собрания → «Опросы после встреч» (ТЗ tz/2026-11-30_tasker.md п.8): вхождения со светофором, раскрытие — кого
// спросили, ответы, кто промолчал; доля 🟢 организатора за неделю и месяц. Видят админы+ и директор (сервер отдаёт 403
// остальным — тогда блока нет). Без миграции 307 блока нет.
import { ClipboardList } from 'lucide-react';
import { fmtDayLong, fmtTime, shortName } from '../../../ui/shared/format';
import { LIGHT_EMOJI, LIGHT_LABEL, SCORE_EMOJI, type MeetingPollView, type PollOrganizerStats, type RespondentStatus } from '../types';
import { useMeetingPolls } from './api';

const STATUS_LABEL: Record<RespondentStatus, string> = {
  queued: 'ждёт своей очереди', active: 'отвечает', done: 'ответил', stopped: 'ответил (стоп-ответ)', partial: 'бросил на середине', no_answer: 'не ответил',
};

export function LightBadge({ v, compact }: { v: Pick<MeetingPollView, 'rating'>; compact?: boolean }) {
  const r = v.rating;
  return (
    <span title={r.reason} className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-[var(--color-text-secondary)]">
      <span aria-hidden>{LIGHT_EMOJI[r.light]}</span>
      {compact ? <span className="sr-only">{LIGHT_LABEL[r.light]}</span> : <span>{r.score != null ? `${Math.round(r.score)} %` : LIGHT_LABEL[r.light]}</span>}
    </span>
  );
}

function statsLine(s: PollOrganizerStats, label: string): string {
  if (!s.total) return `${label}: опросов не было`;
  const withData = s.total - s.none;
  return `${label}: 🟢 ${s.green} из ${withData}${s.greenPct != null ? ` (${s.greenPct} %)` : ''}${s.none ? `, без ответов ${s.none}` : ''}`;
}

/** Раскрытие одного опроса — кого спросили и что ответили (карточка собрания, «День РОПа»). */
export function PollDetails({ p }: { p: MeetingPollView }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 text-xs">
      <div className="text-[var(--color-text-muted)]">
        {LIGHT_EMOJI[p.rating.light]} {p.rating.reason}
        {p.rating.discrepancies.length > 0 && <> · расхождение: {p.rating.discrepancies.join('; ')}</>}
        {p.candidates > 0 && <> · спросили {p.respondents.length} из {p.candidates}</>}
      </div>
      <ul className="flex min-w-0 flex-col gap-1.5">
        {p.respondents.map(r => (
          <li key={r.id} className="min-w-0">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <span className="font-medium text-[var(--color-text)]">{shortName(r.name)}</span>
              <span className="text-[var(--color-text-muted)]">{r.absent ? 'не был на собрании — в рейтинг не входит' : STATUS_LABEL[r.status]}{r.score != null ? ` · ${Math.round(r.score)} %` : ''}</span>
            </div>
            {r.answers.length > 0 && (
              <div className="break-words text-[var(--color-text-secondary)]">
                {r.answers.map(a => (a.type === 'buttons'
                  ? `${a.score ? SCORE_EMOJI[a.score] : ''} ${a.label ?? '—'}${a.redFlag ? ' 🚩' : ''}`
                  : a.skipped ? '✎ пропустил' : `✎ «${a.text}»`)).join(' · ')}
              </div>
            )}
          </li>
        ))}
        {!p.respondents.length && <li className="text-[var(--color-text-muted)]">Спросить было некого: среди участников нет менеджеров (организатор, РОПы и тренер не опрашиваются).</li>}
      </ul>
    </div>
  );
}

export function MeetingPollsBlock({ meetingId, hasTemplate }: { meetingId: number; hasTemplate: boolean }) {
  const q = useMeetingPolls(meetingId, true);
  const d = q.data;
  if (!d || !d.ready) return null;
  if (!d.polls.length && !hasTemplate) return null;
  return (
    <section className="min-w-0" aria-label="Опросы после встреч">
      <h3 className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-[var(--color-text-muted)]">
        <ClipboardList size={13} aria-hidden /> Опросы после встреч
      </h3>
      {d.stats && (d.stats.month.total > 0) && (
        <p className="mb-1.5 text-xs text-[var(--color-text-secondary)]">
          Организатор — {statsLine(d.stats.week, 'неделя')}; {statsLine(d.stats.month, 'месяц')}
        </p>
      )}
      {!d.polls.length ? (
        <p className="text-xs text-[var(--color-text-muted)]">Опросов ещё не было — первый уйдёт после ближайшей встречи (будни, 9–19 МСК, если функция бота включена).</p>
      ) : (
        <ul className="flex min-w-0 flex-col divide-y divide-[var(--color-border)] rounded-lg border border-[var(--color-border)]">
          {d.polls.map(p => (
            <li key={p.id} className="min-w-0">
              <details>
                <summary className="flex min-h-11 min-w-0 cursor-pointer select-none flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-1.5">
                  <LightBadge v={p} />
                  <span className="min-w-0 first-letter:uppercase">{fmtDayLong(p.date)}, {fmtTime(p.startsAt)}</span>
                  <span className="min-w-0 basis-full break-words text-xs text-[var(--color-text-muted)] sm:basis-auto">{p.summary}</span>
                </summary>
                <div className="px-3 pb-2"><PollDetails p={p} /></div>
              </details>
            </li>
          ))}
        </ul>
      )}
      {q.error && <p className="text-xs text-[var(--color-negative)]">{q.error.message}</p>}
    </section>
  );
}
