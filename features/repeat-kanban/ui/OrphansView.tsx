'use client';
// «Ничьи задачи» (просьба РОПа 14.12): открытые задачи повторки на тех, кто сейчас не работает, — раскидать на действующих.
// По одной: «Кому» + «Передать» в строке. Разом: галочки → «Кому» (один — всё ему; несколько — поровну, начиная с
// наименее загруженного) → подтверждение с раскладкой → пачками по 25 с ходом. Сервер — /api/repeat-kanban/orphans.
import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { SearchSelect } from '@/components/ui/SearchSelect';
import { SearchMultiSelect } from '@/components/ui/SearchMultiSelect';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { taskUrl } from '../engine/config';
import { AWAITING_CHECK, ORPHAN_REASON_LABEL, spreadEvenly, type OrphanList, type OrphanTask } from '../engine/orphansShared';
import { dealUrl } from './board/format';

type Recipient = { id: string; name: string; load: number };
type Data = Omit<OrphanList, 'recipients'> & { recipients: Recipient[] };
interface Result { taskId: number; ok: boolean; detail: string }

const CHUNK = 25;
const dt = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit', timeZone: 'Europe/Moscow' });
const fmtDate = (iso: string | null) => (iso ? dt.format(new Date(iso)) : '—');

export function OrphansView({ mock = null, onChanged, onBack }: { mock?: Data | null; onChanged: () => void; onBack?: () => void }) {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery<Data, Error>({
    queryKey: ['repeat-kanban-orphans', mock ? 'mock' : ''],
    queryFn: async () => {
      if (mock) return mock;
      const r = await fetch('/api/repeat-kanban/orphans'); const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? 'Ошибка'); return j;
    },
  });
  const [owner, setOwner] = useState('');
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [bulkTo, setBulkTo] = useState<string[]>([]);
  const [rowTo, setRowTo] = useState<Record<number, string>>({});
  const [ask, setAsk] = useState<{ title: string; text: string; plan: { taskId: number; to: string }[] } | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [failed, setFailed] = useState<Result[]>([]);
  const [done, setDone] = useState<string | null>(null);

  const tasks = useMemo(() => (data?.tasks ?? []).filter(t => !owner || t.ownerId === owner), [data, owner]);
  const ownerOf = useMemo(() => new Map((data?.owners ?? []).map(o => [o.id, o])), [data]);
  const recName = useMemo(() => new Map((data?.recipients ?? []).map(r => [r.id, r.name])), [data]);
  const recOptions = useMemo(() => (data?.recipients ?? []).map(r => ({ value: r.id, label: r.name, hint: `в работе задач: ${r.load}` })), [data]);
  const shownIds = tasks.map(t => t.taskId);
  const sel = shownIds.filter(id => picked.has(id));
  const allOn = shownIds.length > 0 && sel.length === shownIds.length;
  const now = Date.now();

  const run = async (plan: { taskId: number; to: string }[]) => {
    const bad: Result[] = [];
    let ok = 0;
    for (let i = 0; i < plan.length; i += CHUNK) {
      setProgress(`Передаю: ${i} из ${plan.length}…`);
      if (mock) { ok += Math.min(CHUNK, plan.length - i); continue; }
      try {
        const r = await fetch('/api/repeat-kanban/orphans', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ assignments: plan.slice(i, i + CHUNK) }) });
        const j = await r.json();
        if (!r.ok) { bad.push(...plan.slice(i, i + CHUNK).map(p => ({ taskId: p.taskId, ok: false, detail: j.error ?? 'Ошибка' }))); continue; }
        for (const x of j.results as Result[]) (x.ok ? ok++ : bad.push(x));
      } catch (e) {
        bad.push(...plan.slice(i, i + CHUNK).map(p => ({ taskId: p.taskId, ok: false, detail: e instanceof Error ? e.message : String(e) })));
      }
    }
    setProgress(null);
    setFailed(bad);
    setDone(`Передано: ${ok} из ${plan.length}${bad.length ? ` · не вышло: ${bad.length} (список ниже)` : ''}.${mock ? ' (мок — в Битрикс не писали)' : ''}`);
    setPicked(new Set());
    setRowTo({});
    qc.invalidateQueries({ queryKey: ['repeat-kanban-orphans'] });
    onChanged();
  };

  const confirmPlan = (plan: { taskId: number; to: string }[]) => {
    const per = new Map<string, number>();
    for (const p of plan) per.set(p.to, (per.get(p.to) ?? 0) + 1);
    const lines = [...per].sort((a, b) => b[1] - a[1]).map(([id, n]) => `${recName.get(id) ?? `#${id}`} — ${n}`).join('\n');
    const taskOf = (id: number) => data?.tasks.find(t => t.taskId === id);
    const deals = plan.filter(p => taskOf(p.taskId)?.dealOnOwner).length;
    const leaving = plan.filter(p => ownerOf.get(taskOf(p.taskId)?.ownerId ?? '')?.reason === 'leaving').length;
    const checking = plan.filter(p => taskOf(p.taskId)?.status === AWAITING_CHECK).length;
    const extra = [
      leaving ? `${plan.length === 1 ? 'Ответственный' : `У ${leaving} из них ответственный`} ещё не уволен (уходит / объявлен).` : '',
      checking ? `${plan.length === 1 ? 'Задача сдана' : `${checking} сданы`} и ждёт приёмки — останется сданной, сменится только исполнитель.` : '',
    ].filter(Boolean).join('\n');
    setAsk({
      title: plan.length === 1 ? 'Передать задачу?' : `Передать ${plan.length} задач?`,
      text: `${lines}${!deals ? '' : plan.length === 1
        ? '\n\nСделка задачи тоже на неработающем — её менеджер сменится на нового (бизнес-процесс «Сменить ответственного»), заказчик переедет к нему на доске.'
        : `\n\nСделки ${deals === plan.length ? 'этих задач' : `${deals} из них`} тоже на неработающем — менеджер сделки сменится на нового (бизнес-процесс «Сменить ответственного»), заказчики переедут к нему на доске.`}${extra ? `\n\n${extra}` : ''}\n\n${plan.length === 1 ? 'В чат задачи' : 'В чат каждой задачи'} уйдёт сообщение от вас.`,
      plan,
    });
  };

  const bulk = () => {
    if (!sel.length || !bulkTo.length) return;
    const load = Object.fromEntries((data?.recipients ?? []).map(r => [r.id, r.load]));
    confirmPlan(bulkTo.length === 1 ? sel.map(taskId => ({ taskId, to: bulkTo[0] })) : spreadEvenly(sel, bulkTo, load));
  };

  if (isLoading) return <div className="px-4 py-3 text-sm text-[var(--color-text-muted)] sm:px-6">Ищу задачи на тех, кто не работает…</div>;
  if (error) return <div className="px-4 py-3 text-sm text-[var(--color-negative)] sm:px-6">{error.message}</div>;
  const d = data!;

  return (
    <div className="flex min-w-0 flex-none flex-col gap-3 px-4 pb-6 pt-3 sm:min-h-0 sm:flex-1 sm:overflow-y-auto sm:overflow-x-hidden sm:px-6">
      {onBack && (
        <button type="button" onClick={onBack} className="inline-flex min-h-11 w-fit items-center gap-1 text-sm text-[var(--color-accent)] hover:underline sm:min-h-0">
          ← Доска ничьих
        </button>
      )}
      <p className="text-sm text-[var(--color-text-secondary)]">
        Открытые задачи «Повторных продаж» на тех, кто не работает: отключён в Битриксе или уволен в Увольняторе. С пометкой «уходит / объявлен» — ещё не уволены (черновик или отменённый прогон
        Увольнятора, объявление): передавать ли их задачи — решаете вы. Передайте задачи действующим менеджерам — по одной или разом, поровну на нескольких.
      </p>
      {d.verified === false && (
        <p className="rounded-lg bg-[var(--color-warning)]/15 px-3 py-2 text-sm text-[var(--color-text)]">
          Битрикс сейчас не ответил — список по копии задач: часть уже могли закрыть или передать. Передача всё равно проверит каждую задачу.
        </p>
      )}

      {d.tasks.length === 0 ? (
        <div className="rounded-lg bg-[var(--color-bg-surface)] p-4 text-sm text-[var(--color-text-muted)]">Ничьих задач в вашей зоне нет.</div>
      ) : <>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <SearchSelect className="w-full sm:w-72" value={owner} onChange={v => { setOwner(v); setPicked(new Set()); }} allLabel={`Все — ${d.tasks.length}`}
            placeholder="Чьи задачи" searchPlaceholder="Найти сотрудника"
            options={d.owners.map(o => ({ value: o.id, label: `${o.name} — ${o.tasks}`, hint: [ORPHAN_REASON_LABEL[o.reason], o.department].filter(Boolean).join(' · ') }))} />
          <span className="text-xs text-[var(--color-text-muted)]">{d.owners.length} {d.owners.length === 1 ? 'сотрудник' : 'сотрудников'} · задач {d.tasks.length}</span>
        </div>

        {/* Разом: выбор, получатели, кнопка — на sm+ прилипает сверху при прокрутке списка (на телефоне — нет: съела бы треть экрана). */}
        <div className="z-10 flex min-w-0 sm:sticky sm:top-0 flex-col gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] p-2 shadow-sm sm:flex-row sm:items-center">
          <label className="flex min-h-11 shrink-0 cursor-pointer items-center gap-2 px-1 text-sm">
            <input type="checkbox" className="h-4 w-4" checked={allOn} onChange={() => setPicked(allOn ? new Set() : new Set(shownIds))} />
            {sel.length ? `Выбрано ${sel.length}` : 'Выбрать все показанные'}
          </label>
          <SearchMultiSelect className="w-full sm:w-72" value={bulkTo} onChange={setBulkTo} options={recOptions}
            allLabel="Кому передать" unitLabel="менеджеров" searchPlaceholder="Найти менеджера" ariaLabel="Кому передать выбранные" />
          <button type="button" disabled={!sel.length || !bulkTo.length || !!progress} onClick={bulk}
            className="min-h-11 shrink-0 rounded-lg bg-[var(--color-accent)] px-4 text-sm font-medium text-white disabled:opacity-40">
            {bulkTo.length > 1 ? `Раскидать поровну на ${bulkTo.length}` : bulkTo.length === 1 ? `Передать ${recName.get(bulkTo[0]) ?? ''}` : 'Передать'}
          </button>
          {progress && <span className="text-sm text-[var(--color-text-muted)]">{progress}</span>}
        </div>
      </>}

      {done && (
        <div role="status" className="flex min-w-0 items-start gap-2 rounded-lg bg-[var(--color-bg-surface)] p-3 text-sm">
          <span className="min-w-0 flex-1 break-words">{done}</span>
          <button type="button" onClick={() => { setDone(null); setFailed([]); }} aria-label="Скрыть" className="tap-target shrink-0">×</button>
        </div>
      )}
      {failed.length > 0 && (
        <ul className="flex flex-col gap-1 rounded-lg border border-[var(--color-negative)]/40 p-3 text-sm">
          {failed.map(f => <li key={f.taskId} className="break-words">Задача <a className="underline" href={taskUrl(f.taskId)} target="_blank" rel="noreferrer">#{f.taskId}</a>: {f.detail}</li>)}
        </ul>
      )}

      <ul className="flex min-w-0 flex-col gap-2">
        {tasks.map(t => <Row key={t.taskId} t={t} now={now} owner={ownerOf.get(t.ownerId)?.name ?? `#${t.ownerId}`}
          reason={ownerOf.get(t.ownerId) ? ORPHAN_REASON_LABEL[ownerOf.get(t.ownerId)!.reason] : ''} leaving={ownerOf.get(t.ownerId)?.reason === 'leaving'}
          checked={picked.has(t.taskId)} onCheck={() => setPicked(p => { const n = new Set(p); if (n.has(t.taskId)) n.delete(t.taskId); else n.add(t.taskId); return n; })}
          to={rowTo[t.taskId] ?? ''} onTo={v => setRowTo(r => ({ ...r, [t.taskId]: v }))} options={recOptions} busy={!!progress}
          onSend={() => rowTo[t.taskId] && confirmPlan([{ taskId: t.taskId, to: rowTo[t.taskId] }])} />)}
      </ul>

      <ConfirmDialog open={ask !== null} title={ask?.title ?? ''} description={ask?.text ?? ''} confirmLabel="Передать" pending={!!progress}
        onCancel={() => setAsk(null)} onConfirm={async () => { const p = ask!.plan; setAsk(null); await run(p); }} />
    </div>
  );
}

function Row({ t, now, owner, reason, leaving, checked, onCheck, to, onTo, options, busy, onSend }: {
  t: OrphanTask; now: number; owner: string; reason: string; leaving: boolean; checked: boolean; onCheck: () => void;
  to: string; onTo: (v: string) => void; options: { value: string; label: string; hint?: string }[]; busy: boolean; onSend: () => void;
}) {
  // Сданная задача не «просрочена» — она ждёт приёмки.
  const overdue = t.status !== AWAITING_CHECK && !!t.deadlineAt && new Date(t.deadlineAt).getTime() < now;
  return (
    <li className={`flex min-w-0 flex-col gap-2 rounded-lg border bg-[var(--color-bg)] p-3 sm:flex-row sm:items-start ${checked ? 'border-[var(--color-accent)]' : 'border-[var(--color-border)]'}`}>
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <input type="checkbox" checked={checked} onChange={onCheck} aria-label={`Выбрать задачу ${t.taskId}`} className="tap-target mt-1 h-4 w-4 shrink-0" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-sm">
          <div className="min-w-0 break-words font-semibold text-[var(--color-text)]">{t.clientName ?? (t.dealId ? `Сделка #${t.dealId}${t.dealTitle ? ` «${t.dealTitle}»` : ''}` : 'Задача без сделки')}</div>
          <a href={taskUrl(t.taskId)} target="_blank" rel="noreferrer" className="inline-flex min-w-0 items-start gap-1 break-words text-[var(--color-text-secondary)] hover:underline">
            <span className="min-w-0">{t.title || `Задача #${t.taskId}`}</span><ExternalLink size={12} className="mt-1 shrink-0" />
          </a>
          <div className="text-xs text-[var(--color-text-muted)]">
            На <span className="font-medium text-[var(--color-text)]">{owner}</span>
            {reason && (leaving
              ? <> · <span className="rounded bg-[var(--color-warning)]/15 px-1 font-medium text-[var(--color-warning)]">{reason}</span></>
              : <> · {reason}</>)}
            {t.status === AWAITING_CHECK && <> · <span className="font-medium text-[var(--color-text)]">сдана, ждёт приёмки</span></>}
            {' · '}{t.deadlineAt ? <>срок <span className={overdue ? 'font-medium text-[var(--color-negative)]' : ''}>{fmtDate(t.deadlineAt)}{overdue ? ' (просрочена)' : ''}</span></> : 'без срока'}
            {' · '}поставлена {fmtDate(t.createdAt)}
            {t.dealId && <> · <a href={dealUrl(t.dealId)} target="_blank" rel="noreferrer" className="hover:underline">сделка #{t.dealId}</a>{t.dealOnOwner ? ' — на том же сотруднике, сменится' : ''}</>}
          </div>
        </div>
      </div>
      <div className="flex min-w-0 shrink-0 gap-2 sm:w-80">
        <SearchSelect className="min-w-0 flex-1" value={to} onChange={onTo} options={options} searchable placeholder="Кому" searchPlaceholder="Найти менеджера" />
        <button type="button" disabled={!to || busy} onClick={onSend}
          className="min-h-11 shrink-0 rounded-lg border border-[var(--color-accent)] px-3 text-sm font-medium text-[var(--color-accent)] disabled:opacity-40">Передать</button>
      </div>
    </li>
  );
}
