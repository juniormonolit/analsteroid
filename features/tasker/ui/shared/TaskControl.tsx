'use client';
// Собрание 03.12 (ai_docs/fresh_docs/tz/2026-12-03_tasker.md):
//  п.1 ReviewActions — «Принять» / «Вернуть» у задачи с контролем постановщика («Практика»; у задач по сделке —
//      свои кнопки в DealTaskPanel). Вернуть — комментарий и новый срок по желанию (тезис владельца 07.12: «при
//      возвращении задачи на доработку комментарий не обязателен»).
//  07.12 PracticeOnManagerNote — «Практика» висит на менеджере, а должна быть на РОПе: «Вернуть РОПа».
//  п.3 DeadlineHistory — история переносов срока (кто, когда, с какой даты на какую) + плашка долгого переноса.
import { TemplatesButton } from '@/components/templates/TemplatesPicker';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { DeadlineField, mskInputToIso } from '@/components/task-window/DeadlineField';
import { useStoredDraft } from '@/lib/hooks/useStoredDraft';
import type { TaskerDeadlineChange, TaskerTask } from '../../types';
import { cleanName, fmtD, fmtDT, isLongPostponed, plural, postponeLabel } from './format';
import { TASKS_KEY, patchTask } from './api';

const SOURCE_LABEL: Record<TaskerDeadlineChange['source'], string> = {
  monolitika: 'в Задачнике', review: 'при возврате на доработку', bitrix: 'в Битриксе',
};

/** «На доработку» (правка РОПов 07.12): кто вернул, когда и что доделать. Исполнителю — что дальше. */
export function ReturnedNote({ t }: { t: TaskerTask }) {
  if (!t.returnedAt) return null;
  return (
    <section aria-label="На доработку" className="flex min-w-0 flex-col gap-1 rounded-lg border border-[#cc4125]/50 bg-[#cc4125]/10 p-3 text-[13px] leading-snug">
      <p className="font-semibold text-[var(--color-text)]">
        На доработку{t.returnedBy ? ` · вернул(а) ${cleanName(t.returnedBy)}` : ''} · {fmtDT(t.returnedAt)}
      </p>
      {t.returnComment
        ? <p className="whitespace-pre-wrap break-words text-[var(--color-text)]">{t.returnComment}</p>
        : <p className="text-[var(--color-text-secondary)]">{t.returnedBy === 'в Битриксе' ? 'Вернули в Битриксе' : 'Вернули без комментария'} — что доделать, смотрите в чате задачи.</p>}
      {t.submitsForReview && <p className="text-[12px] text-[var(--color-text-secondary)]">Доделайте и снова «Сдать на проверку» — задача вернётся РОПу в «Ждёт контроля».</p>}
    </section>
  );
}

/** «Практика» на менеджере (собрание 07.12 п.1): исполнитель практики — РОП, он отвечает за разбор и сдаёт его.
 *  Исполнителя сменили на менеджера в Битриксе (или так поставили давно) — синк молча не переписывает, а показывает это. */
export function PracticeOnManagerNote({ t, mock }: { t: TaskerTask; mock: boolean }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const p = t.practiceOnManager;
  if (!p) return null;
  const rop = t.rop ? cleanName(t.rop.name) : 'РОП';
  const fix = async () => {
    setBusy(true); setErr(null);
    try {
      if (!mock) await patchTask(t.id, { restoreRop: true });
      qc.invalidateQueries({ queryKey: [TASKS_KEY] });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label="Исполнитель практики" className="flex min-w-0 flex-col gap-2 rounded-lg border border-[#cc4125]/50 bg-[#cc4125]/10 p-3 text-[13px] leading-snug">
      <p className="text-[var(--color-text)]">
        {p.inBitrix ? 'Исполнитель в Битриксе сменён на менеджера' : 'Исполнитель этой практики — сам менеджер'} — практика должна быть
        на РОПе ({rop}): он разбирает с менеджером и отвечает за результат.
      </p>
      {p.canFix && (
        <button type="button" className={`${primary} self-start`} disabled={busy} onClick={() => void fix()}>
          {busy ? 'Возвращаю…' : `Вернуть РОПа (${rop})`}
        </button>
      )}
      {err && <p role="alert" className="text-[var(--color-negative)]">{err}</p>}
    </section>
  );
}

/** Плашка долгого переноса для шапки карточки. */
export function PostponeBadge({ t }: { t: TaskerTask }) {
  if (!isLongPostponed(t)) return null;
  return (
    <span className="rounded-full bg-[var(--color-warning)]/15 px-2 py-0.5 font-medium text-[var(--color-warning)]"
      title={`Срок при постановке — ${t.deadlineInitial ? fmtDT(t.deadlineInitial) : '?'}, сейчас — ${fmtDT(t.deadline)}`}>
      {postponeLabel(t.postponedWorkDays ?? 0)}
    </span>
  );
}

/** История переносов срока. Пусто — секция не рисуется (кроме плашки, если перенос известен по исходному сроку). */
export function DeadlineHistory({ t, mock, className = '' }: { t: TaskerTask; mock: boolean; className?: string }) {
  const q = useQuery<TaskerDeadlineChange[]>({
    queryKey: ['tasker-deadlines', t.id, t.deadline],
    enabled: !mock,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const r = await fetch(`/api/tasker/tasks/${t.id}/deadlines`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return (j as { changes: TaskerDeadlineChange[] }).changes ?? [];
    },
  });
  const list = q.data ?? [];
  const long = isLongPostponed(t);
  if (!list.length && !long) return null;
  return (
    <section aria-label="Переносы срока" className={`flex min-w-0 flex-col gap-1.5 ${className}`}>
      <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
        <CalendarClock size={13} aria-hidden /> Переносы срока{list.length ? ` · ${list.length}` : ''}
      </h3>
      {long && (
        <p className="rounded-lg bg-[var(--color-warning)]/15 px-3 py-2 text-[12.5px] leading-snug text-[var(--color-warning)]">
          {postponeLabel(t.postponedWorkDays ?? 0)}: при постановке — {t.deadlineInitial ? fmtD(t.deadlineInitial) : '?'}, сейчас — {fmtD(t.deadline)}.
        </p>
      )}
      {list.length > 0 && (
        <ul className="flex min-w-0 flex-col gap-1 text-[12.5px]">
          {list.map(c => (
            <li key={c.id} className="min-w-0 break-words leading-snug">
              <span className="text-[var(--color-text-muted)]">{fmtDT(c.at)} · </span>
              <span className="font-medium">{c.byName ? cleanName(c.byName) : 'кто — неизвестно'}</span>
              <span className="text-[var(--color-text-muted)]"> {SOURCE_LABEL[c.source]}: </span>
              <span className="tabular-nums">{c.from ? fmtD(c.from) : '—'} → {fmtD(c.to)}</span>
              {c.workDays != null && c.workDays !== 0 && (
                <span className={c.workDays > 0 ? 'text-[var(--color-warning)]' : 'text-[var(--color-text-muted)]'}>
                  {' '}({c.workDays > 0 ? '+' : '−'}{Math.abs(c.workDays)} раб. {plural(Math.abs(c.workDays), 'день', 'дня', 'дней')})
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {q.error && <p className="text-[12px] text-[var(--color-text-muted)]">История из Битрикса не загрузилась: {(q.error as Error).message}</p>}
    </section>
  );
}

const primary = 'inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--color-accent)] px-4 text-[13px] font-semibold shadow-sm text-[var(--color-text-inverse)] disabled:opacity-50';
const secondary = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--color-accent)] bg-[var(--color-accent-soft)] px-3.5 text-[13px] font-medium text-[var(--color-accent)] disabled:opacity-50';

/** Подсказка над кнопками приёмки (задача с контролем, не по сделке); null — приёмки нет. */
export function reviewHint(t: TaskerTask): string | null {
  const review = t.status === 'review';
  const closed = t.status === 'done' || t.status === 'measuring';
  const canAccept = !!t.canReview && review;
  const canReturn = !!t.canReview && (review || (closed && !t.verdict));
  if (!canAccept && !canReturn) return null;
  const who = t.assignee ? cleanName(t.assignee.name) : 'исполнителю';
  // Практика — разбор РОПа: «РОП Дмитрий Новиков сдал разбор» (собрание 07.12).
  const practiceByRop = t.kind === 'practice' && !!t.assignee && !!t.rop && t.assignee.id === t.rop.id;
  return review
    ? (practiceByRop ? `РОП ${who} сдал разбор — примите работу или верните на доработку.` : `Исполнитель (${who}) сдал задачу — примите работу или верните на доработку.`)
    : 'Задача закрыта — можно вернуть исполнителю на доработку.';
}

type ReviewDraft = { comment: string; deadline: string };
const EMPTY_REVIEW: ReviewDraft = { comment: '', deadline: '' };

/** «Принять» / «На доработку» у задачи с контролем (не по сделке) — кнопки для ряда действий окна задачи (ТЗ 07.12
 *  «единое окно»: первичное первым) + форма в Modal. Черновик комментария переживает закрытие окна (useStoredDraft). */
export function ReviewActions({ t, mock, onDone }: { t: TaskerTask; mock: boolean; onDone?: () => void }) {
  const qc = useQueryClient();
  const [mode, setMode] = useState<null | 'accept' | 'return'>(null);
  const [draft, setDraft, clearDraft] = useStoredDraft<ReviewDraft>(`tasker:${t.id}:review`, EMPTY_REVIEW, d => !d.comment.trim() && !d.deadline);
  const { comment, deadline } = draft;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const review = t.status === 'review';
  const closed = t.status === 'done' || t.status === 'measuring';
  const canAccept = !!t.canReview && review;
  const canReturn = !!t.canReview && (review || (closed && !t.verdict));
  if (!canAccept && !canReturn) return null;
  const who = t.assignee ? cleanName(t.assignee.name) : 'исполнителю';

  const submit = async () => {
    if (!mode) return;
    const text = comment.trim();
    setBusy(true); setErr(null);
    try {
      const dl = mode === 'return' ? mskInputToIso(deadline) : undefined;
      if (!mock) await patchTask(t.id, { review: { action: mode, comment: text || undefined, ...(dl ? { deadline: dl } : {}) } });
      setMode(null); clearDraft();
      qc.invalidateQueries({ queryKey: [TASKS_KEY] });
      onDone?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {canAccept && <button type="button" className={primary} disabled={busy} onClick={() => { setMode('accept'); setErr(null); }} title="Работа принята — задача закроется в Битриксе">Принять работу</button>}
      {canReturn && <button type="button" className={canAccept ? secondary : primary} disabled={busy} onClick={() => { setMode('return'); setErr(null); }} title="Вернуть исполнителю на доработку">На доработку</button>}
      <Modal open={mode !== null} onOpenChange={o => { if (!o && !busy) { setMode(null); setErr(null); } }}
        title={mode === 'accept' ? 'Принять работу' : 'Вернуть на доработку'} desktopWidth="sm:max-w-xl">
        <div className="flex min-w-0 flex-col gap-3 text-[13px]">
          <p className="text-[12px] text-[var(--color-text-muted)]">
            {mode === 'accept' ? 'Работа принята — задача перейдёт в «Завершена» и закроется в Битриксе, комментарий уйдёт в задачу.'
              : `Задача уйдёт «На доработку» (${who}), комментарий уйдёт в задачу. Результат напишут заново при повторной сдаче.`}
          </p>
          <TemplatesButton mock={mock} onInsert={x => setDraft(d => ({ ...d, comment: d.comment.trim() ? `${d.comment.trimEnd()}\n${x}` : x }))} />
          <textarea value={comment} onChange={e => setDraft(d => ({ ...d, comment: e.target.value }))} rows={4} autoFocus
            placeholder={mode === 'accept' ? 'Комментарий (необязательно)' : 'Что доделать (необязательно)'} aria-label="Комментарий"
            className="min-h-[96px] w-full min-w-0 resize-y rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 py-2 text-base leading-snug text-[var(--color-text)] outline-none focus:border-[var(--color-accent)] sm:text-sm" />
          {mode === 'return' && <DeadlineField label={`Новый срок (необязательно, сейчас ${fmtDT(t.deadline)})`} value={deadline} onChange={v => setDraft(d => ({ ...d, deadline: v }))} />}
          {err && <p role="alert" className="text-[var(--color-negative)]">{err}</p>}
          <div className="flex min-w-0 flex-wrap justify-end gap-2">
            <button type="button" className="inline-flex min-h-11 items-center rounded-lg border border-[var(--color-border)] px-4 text-sm hover:bg-[var(--color-bg-hover)]" disabled={busy} onClick={() => { setMode(null); setErr(null); }}>Отмена</button>
            <button type="button" className={primary} disabled={busy} onClick={() => void submit()}>
              {busy ? 'Отправляю…' : mode === 'accept' ? 'Принять и закрыть' : 'На доработку'}
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
}
