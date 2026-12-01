'use client';
// «Сообщения менеджерам» (собрание 26.11, п.2): бот «Аналитик» пишет менеджеру о разборе с РОПом / занятии с тренером
// (назначено, перенос, отмена, смена темы) и напоминает перед началом. Здесь — за сколько напоминать.
// Собрание 30.11: минимум символов отчёта «Что сделано» при закрытии задачи (п.2) и режим календаря Битрикса (п.5).
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, CalendarDays, FileText } from 'lucide-react';
import { SearchSelect } from '@/components/ui/SearchSelect';

interface Resp {
  remindMinutes: number; options: number[]; canEdit: boolean;
  doneNoteMin?: number; doneNoteRange?: [number, number]; calendarMode?: 'personal' | 'meeting';
}
const CAL_OPTIONS = [
  { value: 'personal', label: 'Каждому в календарь, без «Отказаться»' },
  { value: 'meeting', label: 'Встреча-приглашение Битрикса' },
];
const KEY = ['tasker', 'notify-settings'] as const;
const label = (m: number) => (m === 1440 ? 'За день' : m === 60 ? 'За час' : `За ${m} минут`);

async function call(init?: RequestInit): Promise<Resp> {
  const r = await fetch('/api/tasker/notify-settings', init);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error ?? `Ошибка ${r.status}`);
  return j as Resp;
}

export function NotifySettings() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: () => call(), staleTime: 60_000, retry: false });
  const save = useMutation({
    mutationFn: (patch: Partial<Pick<Resp, 'remindMinutes' | 'doneNoteMin' | 'calendarMode'>>) =>
      call({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) }),
    onSuccess: d => qc.setQueryData(KEY, d),
  });
  if (!q.data) return null;
  return (
    <div className="flex min-w-0 max-w-3xl flex-col gap-2">
      {renderNotify()}
      {q.data.doneNoteMin != null && <DoneNoteMin d={q.data} pending={save.isPending} onSave={n => save.mutate({ doneNoteMin: n })} />}
      {q.data.calendarMode && (
        <section className="flex min-w-0 flex-col gap-2 rounded-xl border border-[var(--color-border)] p-3 sm:flex-row sm:items-center">
          <CalendarDays size={18} className="hidden shrink-0 text-[var(--color-accent)] sm:block" aria-hidden />
          <div className="min-w-0 flex-1 text-sm leading-snug text-[var(--color-text)]">
            <b>Календарь Битрикса.</b>{' '}
            <span className="text-[var(--color-text-secondary)]">«Каждому в календарь» — разбор, занятие или собрание ставится отдельным событием в календарь каждого участника: без кнопок «Подтвердить / Отказаться» (отказаться нельзя). «Встреча-приглашение» — как было: одно событие с участниками, у них есть «Отказаться».</span>
          </div>
          <div className="flex min-w-0 flex-col gap-1 sm:w-64">
            <SearchSelect options={CAL_OPTIONS} value={q.data.calendarMode} onChange={v => save.mutate({ calendarMode: v as 'personal' | 'meeting' })}
              disabled={!q.data.canEdit || save.isPending} ariaLabel="Режим календаря" className="w-full" />
          </div>
        </section>
      )}
      {save.error && <span className="text-xs text-[var(--color-negative)]">{(save.error as Error).message}</span>}
    </div>
  );

  function renderNotify() {
    if (!q.data) return null;
    return (
    <section className="flex min-w-0 flex-col gap-2 rounded-xl border border-[var(--color-border)] p-3 sm:flex-row sm:items-center">
      <BellRing size={18} className="hidden shrink-0 text-[var(--color-accent)] sm:block" aria-hidden />
      <div className="min-w-0 flex-1 text-sm leading-snug text-[var(--color-text)]">
        <b>Сообщения менеджерам.</b>{' '}
        <span className="text-[var(--color-text-secondary)]">Бот «Аналитик» пишет менеджеру, когда с ним назначен разбор или занятие (время, кто ведёт, по какой метрике), о переносе и отмене — и напоминает перед началом.</span>
      </div>
      <div className="flex min-w-0 flex-col gap-1 sm:w-56">
        <SearchSelect options={q.data.options.map(m => ({ value: String(m), label: label(m) }))} value={String(q.data.remindMinutes)}
          onChange={v => save.mutate({ remindMinutes: Number(v) })} disabled={!q.data.canEdit || save.isPending}
          ariaLabel="Когда напоминать менеджеру" className="w-full" />
      </div>
    </section>
    );
  }
}

function DoneNoteMin({ d, pending, onSave }: { d: Resp; pending: boolean; onSave: (n: number) => void }) {
  const [val, setVal] = useState(String(d.doneNoteMin ?? 50));
  const [lo, hi] = d.doneNoteRange ?? [10, 1000];
  const n = Number(val);
  const valid = Number.isInteger(n) && n >= lo && n <= hi;
  const dirty = valid && n !== d.doneNoteMin;
  return (
    <section className="flex min-w-0 flex-col gap-2 rounded-xl border border-[var(--color-border)] p-3 sm:flex-row sm:items-center">
      <FileText size={18} className="hidden shrink-0 text-[var(--color-accent)] sm:block" aria-hidden />
      <div className="min-w-0 flex-1 text-sm leading-snug text-[var(--color-text)]">
        <b>Отчёт при закрытии задачи.</b>{' '}
        <span className="text-[var(--color-text-secondary)]">Отчёт «Что сделано» короче этого числа символов примут, но сначала переспросят: «точно отправить или допишешь?» (с 01.12 — 50). Пустой отчёт — нельзя.</span>
      </div>
      <div className="flex min-w-0 items-center gap-2 sm:w-64">
        <input type="number" inputMode="numeric" min={lo} max={hi} value={val} onChange={e => setVal(e.target.value)} disabled={!d.canEdit || pending}
          aria-label="Минимум символов отчёта"
          className="min-h-11 w-24 min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 text-base tabular-nums outline-none focus:border-[var(--color-accent)] disabled:opacity-50 sm:text-sm" />
        <span className="text-xs text-[var(--color-text-muted)]">симв.</span>
        {d.canEdit && (
          <button type="button" disabled={!dirty || pending} onClick={() => onSave(n)}
            className="ml-auto inline-flex min-h-11 items-center rounded-lg bg-[var(--color-accent)] px-3 text-sm font-medium text-[var(--color-text-inverse)] disabled:opacity-40">Сохранить</button>
        )}
      </div>
    </section>
  );
}
