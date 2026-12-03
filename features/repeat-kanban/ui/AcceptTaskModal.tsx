'use client';
// Приёмка задачи из канбана (владелец 22.10): «принимать задачи и сразу браковать сделки. 3 кнопки:
// принять задачу и закрыть сделку (и выбор стадии), принять задачу, отправить на доработку».
// Задача в «ждёт контроля» (менеджер сдал); решение и комментарий уходят в задачу от имени РОПа.
// Сделка задачи уже закрыта (отказ или отгружена) — «На доработку» заменяет «Откатить и создать задачу»
// (владелец 23.10: вернули задачу — сделка осталась в отказе; вернули — работа пошла в отгруженной сделке).
import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { EditMessageButton, MessageEditForm } from '@/components/ui/MessageEdit';
import { CheckCircle2, ExternalLink, History, Moon, RotateCcw, XCircle } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { SearchSelect } from '@/components/ui/SearchSelect';
import { BRAK_REASONS, LOST_STAGES, WON_STAGES, guessPostpone, postponePresets, taskUrl } from '../engine/config';
import type { RepeatDealInfo } from '@/app/api/repeat-kanban/deal-info/route';
import { PostponePicker } from './PostponePicker';
import { TimePicker, dateForTime } from './TimePicker';
import type { KanbanCard } from '../engine/board';
import type { TaskChatMessage, TaskNote } from '../engine/taskNotes';
import { TaskCheckPanel, type TaskCheckState } from './TaskCheck';
import { AttachmentsRow, useAttachments } from './Attachments';
import { ParticipantsPicker, initialParticipants, participantsPayload } from './ParticipantsPicker';

type Mode = 'close' | 'accept' | 'return' | 'rollback' | 'postpone' | 'pool';
type DealState = 'open' | 'lost' | 'won';
function modesFor(state: DealState, dealId: number): { key: Mode; title: string; hint: string; Icon: typeof CheckCircle2; color: string }[] {
  const close = { key: 'close' as const, title: state === 'lost' ? 'Принять, заказчика в брак' : 'Принять и закрыть сделку', hint: state === 'lost' ? `Задача завершится, сделка #${dealId} уже в отказе, заказчик — в «Брак»` : 'Задача завершится, сделка закроется в отказ, заказчик — в «Брак»', Icon: XCircle, color: '#990000' };
  const accept = { key: 'accept' as const, title: 'Принять задачу', hint: 'Задача завершится, сделка остаётся как есть', Icon: CheckCircle2, color: '#38761d' };
  // «Буду строиться весной» (владелец 26.10): не брак, а скрыть до даты; потом заказчик вернётся в пул с пометкой.
  const postpone = { key: 'postpone' as const, title: 'Принять и отложить до…', Icon: Moon, color: '#3d85c6',
    hint: state === 'open' ? 'Сделка → «Больше ничего не нужно», заказчик в «Скрытые» до даты, потом вернётся в пул' : 'Заказчик в «Скрытые» до даты, потом вернётся в пул' };
  if (state === 'open') return [close, accept, postpone, { key: 'return', title: 'На доработку', hint: 'Задача вернётся менеджеру в работу с вашим комментарием', Icon: RotateCcw, color: '#b45f06' }];
  const rollback = { key: 'rollback' as const, title: 'Откатить и создать задачу', Icon: History, color: '#b45f06',
    hint: state === 'lost'
      ? `Сделка #${dealId} закрыта в отказ: вернём её на первую стадию и поставим новую задачу, эта закроется`
      : `Сделка #${dealId} уже отгружена: заведём новую сделку с задачей, эта закроется` };
  // Отгруженную сделку в отказ не закрываем.
  if (state !== 'lost') return [accept, postpone, rollback];
  // Сделка в отказе + сданная задача (10.11, тестировщики: «чем отличается „Разобрать отказ“ и „Принять задачу“?»): одно
  // окно — приёмка задачи вместе с решением по отказу, те же исходы, что у разбора: брак / в пул / отложить / вернуть.
  // Простого «Принять задачу» нет: после него карточка висела на разборе без решения.
  const pool = { key: 'pool' as const, title: 'Принять задачу, вернуть в пул', Icon: CheckCircle2, color: '#38761d',
    hint: 'Не брак (не дозвонились, «не сейчас»): задача завершится, заказчик вернётся в пул — как «Недозвон» на разборе' };
  return [{ ...close, title: 'Принять задачу и в брак' }, pool, postpone,
    { ...rollback, title: 'Вернуть менеджеру', hint: `Отработано плохо: сделка #${dealId} вернётся на первую стадию, менеджеру — новая задача, эта закроется` }];
}

const fmtWhen = (iso: string) => new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });
const short = (n: string | null) => { const p = (n ?? '').trim().split(/\s+/); return p.length > 1 ? `${p[0]} ${p[1][0]}.` : p[0] || '—'; };

/** Переписка задачи целиком (собрание 12.11; владелец 13.11: «запрашивать при открытии, а не при загрузке канбана»).
 *  Пока грузится или Битрикс не ответил — последний комментарий исполнителя с доски. */
function TaskChat({ taskId, note }: { taskId: number; note: TaskNote | null }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<number | null>(null);
  const [editErr, setEditErr] = useState<string | null>(null);
  const { data, isLoading, isError } = useQuery<{ messages: TaskChatMessage[]; me?: string | null }>({
    queryKey: ['repeat-task-chat', taskId],
    queryFn: async () => { const r = await fetch(`/api/repeat-kanban/task-notes?chat=${taskId}`); if (!r.ok) throw new Error(String(r.status)); return r.json(); },
    staleTime: 60_000, retry: 1,
  });
  const msgs = data?.messages ?? [];
  const me = data?.me ?? null;
  // Правка своего (владелец 03.12): от вашего имени в Битриксе, как в чатах больших чеков и Задачника.
  const saveEdit = async (messageId: number, text: string): Promise<boolean> => {
    setEditErr(null);
    const r = await fetch('/api/repeat-kanban/task-notes', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ taskId, messageId, text }) });
    const j = await r.json().catch(() => ({})) as { error?: string };
    if (!r.ok) { setEditErr(j.error ?? `Ошибка ${r.status}`); return false; }
    await qc.invalidateQueries({ queryKey: ['repeat-task-chat', taskId] });
    return true;
  };
  if (!msgs.length) {
    if (isLoading) return <div className="rounded-md bg-[var(--color-bg-surface)] px-2 py-1.5 text-xs text-[var(--color-text-muted)]">Загружаю переписку задачи…</div>;
    if (!note) return isError ? <div className="text-xs text-[var(--color-text-muted)]">Переписку задачи загрузить не удалось — откройте задачу в Битриксе.</div>
      : <div className="text-xs text-[var(--color-text-muted)]">В чате задачи сообщений нет.</div>;
    return (
      <div className="rounded-md border-l-2 border-[var(--color-accent)] bg-[var(--color-bg-surface)] px-2 py-1.5 text-[13px]">
        <div className="text-xs text-[var(--color-text-muted)]">{note.isResult ? 'Результат' : 'Комментарий'} · {note.author}</div>
        <div className="max-h-40 overflow-y-auto whitespace-pre-line text-[var(--color-text)]">{note.text}</div>
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="text-xs text-[var(--color-text-muted)]">Переписка в задаче · {msgs.length}</div>
      <div className="flex max-h-64 min-w-0 flex-col gap-1.5 overflow-y-auto rounded-md bg-[var(--color-bg-surface)] p-2">
        {msgs.map(m => editing === m.id ? (
          <MessageEditForm key={m.id} initial={m.bb || m.text} onCancel={() => { setEditing(null); setEditErr(null); }} onSave={t => saveEdit(m.id, t)} />
        ) : (
          <div key={m.id} className={`group min-w-0 rounded-md px-2 py-1.5 text-[13px] ${m.mine ? 'border-l-2 border-[var(--color-accent)] bg-[var(--color-bg)]' : 'bg-[var(--color-bg)] opacity-90'}`}>
            <div className="flex items-center gap-1.5 text-[11px] text-[var(--color-text-muted)]">
              <span className="min-w-0">{m.mine ? 'Исполнитель · ' : ''}{me && m.authorId === me ? 'Вы' : short(m.author)} · {fmtWhen(m.at)}</span>
              {me && m.authorId === me && <EditMessageButton className="ml-auto" onClick={() => { setEditing(m.id); setEditErr(null); }} />}
            </div>
            <div className="whitespace-pre-line break-words text-[var(--color-text)]">{m.text}</div>
          </div>
        ))}
      </div>
      {editErr && <div role="alert" className="text-xs text-[var(--color-negative)]">{editErr}</div>}
    </div>
  );
}

const fmtDay = (d: Date) => d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() ? { year: '2-digit' as const } : {}), timeZone: 'Europe/Moscow' }).replace(/\.$/, '');
const fmtFull = (d: Date) => d.toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });

/** Стадия и «Дело на» по сделкам задачи (РОП 03.12: «не хватает информации, на какой стадии сделка и на когда
 *  менеджер поставил дело»). Дата — то же определение, что у колонки «Дело на» в отчётах (lib/reports/nextActivity.ts). */
function DealsInfo({ dealIds }: { dealIds: number[] }) {
  const { data, isLoading, isError } = useQuery<{ deals: RepeatDealInfo[] }>({
    queryKey: ['repeat-deal-info', dealIds.join(',')],
    queryFn: async () => { const r = await fetch(`/api/repeat-kanban/deal-info?ids=${dealIds.join(',')}`); if (!r.ok) throw new Error(String(r.status)); return r.json(); },
    staleTime: 60_000, retry: 1,
  });
  if (isLoading) return <div className="text-xs text-[var(--color-text-muted)]">Загружаю стадию и дело по сделке…</div>;
  if (isError || !data) return <div className="text-xs text-[var(--color-text-muted)]">Стадию сделки загрузить не удалось — откройте сделку в Битриксе.</div>;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {data.deals.map(x => {
        const closed = x.stageType === 'WON' || x.stageType === 'LOSS';
        const at = x.nextActivityAt ? new Date(x.nextActivityAt) : null;
        const overdue = !!at && at.getTime() < Date.now();
        const what = [x.nextActivityType, x.nextActivityName].filter(Boolean).join(' · ');
        return (
          <div key={x.dealId} className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 rounded-md bg-[var(--color-bg-surface)] px-2 py-1.5 text-[12.5px]">
            <span className="min-w-0 break-words text-[var(--color-text)]">
              {dealIds.length > 1 && <span className="text-[var(--color-text-muted)]">#{x.dealId} · </span>}
              <span className="text-[var(--color-text-muted)]">Стадия: </span>
              <span className="font-medium">{x.stageName ?? '—'}</span>
              {x.funnelName && <span className="text-[var(--color-text-muted)]"> · {x.funnelName}</span>}
            </span>
            {!closed && (
              <span className="min-w-0 break-words">
                <span className="text-[var(--color-text-muted)]">Дело на: </span>
                {at ? (
                  <span className={overdue ? 'font-semibold text-[var(--color-negative)]' : 'font-medium text-[var(--color-text)]'}
                    title={`${overdue ? 'Просрочено: ' : 'Ближайшее дело: '}${fmtFull(at)} МСК${what ? ` — ${what}` : ''}`}>
                    {fmtDay(at)}{overdue ? ' (просрочено)' : ''}
                  </span>
                ) : (
                  <span className="text-[var(--color-text-muted)]" title="Открытых дел со сроком по сделке нет (задачи модуля «Задачи» не считаются)">нет дела</span>
                )}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

const field = 'w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-base text-[var(--color-text)] sm:text-sm';
const mskYmd = (plusDays: number) => new Date(Date.now() + 3 * 3600_000 + plusDays * 86_400_000).toISOString().slice(0, 10);

export function AcceptTaskModal({ card, name, note, checkState, renderReassign, onClose, onSaved }: {
  card: KanbanCard; name: string; note: TaskNote | null;
  /** «И сменить менеджера на…» для «Вернуть менеджеру» / «Откатить и создать задачу» (12.11, владелец: «так и нет
   *  возможности сменить менеджера при приёмке»). Нет — РОП без права или смена выключена в настройках. */
  renderReassign?: ((value: string, onChange: (v: string) => void) => ReactNode) | null;
  /** Проверка звонка по задаче (только РОПу с правом разбора; null — блока нет). Решение принимается, видя проверку. */
  checkState?: TaskCheckState | null;
  onClose: () => void; onSaved: () => void;
}) {
  const task = card.task!;
  const d = card.deal && card.deal.dealId === task.dealId ? card.deal : null;
  const dealState: DealState = d && LOST_STAGES.has(d.stageId) ? 'lost' : d && WON_STAGES.has(d.stageId) ? 'won' : 'open';
  const MODES = modesFor(dealState, task.dealId);
  // Менеджер написал «весной», «осенью», «через 3 месяца» — по умолчанию согласиться: «Отложить» с этой датой.
  const guessed = guessPostpone(note?.text);
  const [mode, setMode] = useState<Mode>(guessed ? 'postpone' : dealState === 'lost' ? 'pool' : 'accept');
  const [until, setUntil] = useState(guessed ?? postponePresets()[0].value);
  const att = useAttachments();
  const [parts, setParts] = useState(initialParticipants);
  const [newManager, setNewManager] = useState('');
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState(guessed && note ? note.text.slice(0, 500) : '');
  // Новый срок при возврате: старый уже прошёл — по умолчанию завтра 19:00.
  const overdue = !!task.deadlineAt && new Date(task.deadlineAt).getTime() < Date.now() + 3600_000;
  const [deadline, setDeadline] = useState(overdue ? mskYmd(1) : '');
  const [time, setTime] = useState('19:00');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const returning = mode === 'return' || mode === 'rollback';
  const ready = mode === 'close' ? !!reason : returning || mode === 'postpone' ? comment.trim().length >= 3 && (mode !== 'postpone' || !!until) : true;
  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      const attachments = await att.upload();
      const body = mode === 'return'
        ? { action: 'task_return', comment, deadline: deadline || null, deadlineTime: time, attachments, newManagerId: newManager || undefined }
        : mode === 'rollback'
          ? { action: 'task_return', rollback: true, comment, deadline: deadline || null, deadlineTime: time, attachments, participants: participantsPayload(parts), newManagerId: newManager || undefined }
          : mode === 'postpone'
            ? { action: 'task_accept', comment, postponeUntil: until, attachments }
            : { action: 'task_accept', comment, closeReason: mode === 'close' ? reason : null, attachments, reviewDecision: mode === 'pool' ? 'no_answer' : undefined };
      const r = await fetch('/api/repeat-kanban', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, taskId: task.id, dealId: task.dealId, clientKey: card.clientKey, managerId: card.managerId, column: card.column }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      if (mode === 'close' && j.dealClosed && j.dealClosed !== 'closed' && j.dealClosed !== 'already_closed') {
        alert(`Задача принята, заказчик в «Браке», но сделку #${task.dealId} закрыть не удалось (${j.dealClosed}) — закройте её в Битриксе.`);
      }
      if (j.rolledBack && j.oldClosed === false) alert(`Новая задача #${j.taskId} поставлена, но старую #${task.id} закрыть не удалось — примите её в Битриксе.`);
      onSaved(); onClose();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };

  return (
    <Modal open onOpenChange={o => { if (!o) onClose(); }} title={`Приёмка задачи · ${name}`} desktopWidth="sm:max-w-lg">
      <div className="flex min-w-0 flex-col gap-3 text-sm">
        {dealState === 'lost' && (
          <p className="rounded-md bg-[var(--color-bg-surface)] px-2 py-1.5 text-[12.5px] text-[var(--color-text-secondary)]">
            Сделка закрыта в отказ, а менеджер сдал задачу — решение по отказу принимается здесь же, вместе с приёмкой задачи (отдельный «Разобрать отказ» не нужен).
          </p>
        )}
        <a href={taskUrl(task.id)} target="_blank" rel="noreferrer" className="inline-flex min-w-0 items-center gap-1 text-[var(--color-accent)] hover:underline">
          <ExternalLink size={13} className="shrink-0" /><span className="truncate">Задача #{task.id} · {task.responsibleName ?? 'менеджер'} · сделка #{task.dealId}</span>
        </a>
        <DealsInfo dealIds={[...new Set([task.dealId, ...(card.deal ? [card.deal.dealId] : [])])]} />
        <TaskChat taskId={task.id} note={note} />
        {checkState && <TaskCheckPanel taskId={task.id} state={checkState} />}
        <div className="flex flex-col gap-1.5" role="radiogroup" aria-label="Решение по задаче">
          {MODES.map(m => (
            <button key={m.key} type="button" role="radio" aria-checked={mode === m.key} onClick={() => setMode(m.key)}
              className={`flex min-h-11 items-start gap-2 rounded-lg border px-3 py-2 text-left ${mode === m.key ? 'border-[var(--color-accent)] ring-2 ring-[var(--color-accent)]' : 'border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]'}`}>
              <m.Icon size={18} className="mt-0.5 shrink-0" style={{ color: m.color }} />
              <span className="min-w-0">
                <span className="block font-semibold text-[var(--color-text)]">{m.title}</span>
                <span className="block text-xs text-[var(--color-text-muted)]">{m.hint}</span>
              </span>
            </button>
          ))}
        </div>
        {mode === 'close' && (
          <label className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
            Стадия закрытия сделки
            <SearchSelect ariaLabel="Стадия закрытия сделки" value={reason} onChange={setReason} placeholder="Выберите стадию отказа"
              options={BRAK_REASONS.map(r => ({ value: r.value, label: r.label }))} className="w-full justify-start" />
          </label>
        )}
        {returning && (
          <div className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
            {mode === 'rollback' ? 'Срок новой задачи (не задан — через 5 дней)' : `Новый срок ${overdue ? '(старый уже прошёл)' : '(необязательно)'}`}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {([['Сегодня', 0], ['Завтра', 1], ['+3 дня', 3], ['+7 дней', 7]] as const).map(([l, n]) => {
                const v = mskYmd(n);
                return <button key={l} type="button" aria-pressed={deadline === v} onClick={() => setDeadline(v)}
                  className={`min-h-11 rounded-lg border px-2 text-sm ${deadline === v ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'border-[var(--color-border)] bg-[var(--color-bg-surface)] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`}>
                  {l} <span className="opacity-75">· {v.slice(8, 10)}.{v.slice(5, 7)}</span></button>;
              })}
            </div>
            <input type="date" value={deadline} min={mskYmd(0)} onChange={e => setDeadline(e.target.value)} aria-label="Новая дата срока" className={`${field} min-h-11 min-w-0`} />
            {/* Время без даты раньше молча терялось (поле было выключено) — теперь выбор времени сам ставит ближайшую дату. */}
            <TimePicker value={time} onChange={t => { setTime(t); if (!deadline) setDeadline(dateForTime(t)); }} />
            {deadline && <p className="text-xs text-[var(--color-text-muted)]">Новый срок: {deadline.slice(8, 10)}.{deadline.slice(5, 7)} в {time} МСК</p>}
          </div>
        )}
        {mode === 'postpone' && <PostponePicker value={until} onChange={setUntil} />}
        {returning && renderReassign?.(newManager, setNewManager)}
        {mode === 'return' && newManager && (
          <p className="text-xs text-[var(--color-text-muted)]">Эта задача закроется, новому менеджеру уйдёт новая задача по той же сделке.</p>
        )}
        {mode === 'rollback' && <ParticipantsPicker value={parts} onChange={setParts} managerIds={[newManager || card.managerId]} />}
        <label className="flex flex-col gap-1 text-[var(--color-text-secondary)]" {...att.dropZone}>
          {mode === 'rollback' ? 'Что сделать в новой задаче (обязательно)' : mode === 'postpone' ? 'Почему откладываем (обязательно) — уйдёт в задачу и в сделку' : mode === 'return' ? 'Что доделать (обязательно)' : 'Комментарий в задачу (необязательно)'}
          <textarea value={comment} onChange={e => setComment(e.target.value)} onPaste={att.onPaste} rows={3}
            className={`${field} ${att.dragOver ? 'outline outline-2 outline-[var(--color-accent)]' : ''}`}
            placeholder={returning ? 'Переведи сделку в стадию и поставь дату следующего звонка' : mode === 'close' ? 'Почему закрываем' : 'Молодец, всё по делу'} />
        </label>
        <AttachmentsRow a={att} />
        <p className="text-xs text-[var(--color-text-muted)]">Решение и комментарий уйдут в задачу от вашего имени.</p>
        {err && <p className="text-[var(--color-negative)]">{err}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="min-h-11 rounded-lg px-4 text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">Отмена</button>
          <button type="button" disabled={busy || !ready} onClick={submit}
            className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 text-[var(--color-text-inverse)] disabled:opacity-50">
            {busy ? 'Сохраняю…' : MODES.find(m => m.key === mode)?.title}
          </button>
        </div>
      </div>
    </Modal>
  );
}
