'use client';
// Решение по сданной задаче — левая часть окна задачи повторки (ТЗ 03.12, п. 1: «окно задачи вместо модалки приёмки»;
// до 03.12 — модалка AcceptTaskModal). Действия API те же: task_accept / task_return (POST /api/repeat-kanban).
// Приёмка (владелец 22.10): «принять задачу и закрыть сделку (и выбор стадии), принять задачу, отправить на доработку».
// Сделка задачи уже закрыта (отказ или отгружена) — «На доработку» заменяет «Откатить и создать задачу» (владелец 23.10).
// С 03.12: черновик в localStorage (п. 10), «Шаблоны» у комментария (п. 4), срок возврата можно в прошлом — задача
// сразу просрочена (п. 6, Осипов: «люблю сразу просрочку»), смена менеджера при возврате — как была (п. 8).
// С 07.12 (собрание, пп. 3, 5–7): «Принять» и «Вернуть» — разные окна (плиток «Вернуть менеджеру» внутри «Принять» нет),
// «Вернуть» одинаково для любой сделки (слово «Откатить» убрано), отдельное окно «Сменить менеджера» (как «Назначить»
// у больших), комментарий при возврате и смене менеджера необязателен; «Отложить» — обязателен (уходит в сделку).
import { dealManager, taskManager, type Person } from '../cardManager';
import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, History, Moon, RotateCcw, UserRoundCog, XCircle } from 'lucide-react';
import { SearchSelect } from '@/components/ui/SearchSelect';
import { useStoredDraft } from '@/lib/hooks/useStoredDraft';
import { NAME_SWAP_FAILED, useManagerNameInText } from '@/components/templates/useManagerNameInText';
import { BRAK_REASONS, DO_NOT_TOUCH_REASON, DO_NOT_TOUCH_STAGES, LOST_STAGES, WON_STAGES, guessPostpone, postponePresets } from '../engine/config';
import type { RepeatDealInfo } from '@/app/api/repeat-kanban/deal-info/route';
import { PostponePicker } from './PostponePicker';
import { DeadlineField, quickDeadline } from '@/components/task-window/DeadlineField';
import { fieldMs } from '@/components/task-window/deadline';
import { deadlineFromDraft, splitDeadline } from './deadlineDraft';
import type { KanbanCard } from '../engine/board';
import type { TaskNote } from '../engine/taskNotes';
import { AttachmentsRow, useAttachments } from './Attachments';
import { ParticipantsPicker, initialParticipants, participantsPayload } from './ParticipantsPicker';
import { ReplyTemplateButton } from './ReplyTemplates';

export type Mode = 'close' | 'accept' | 'return' | 'rollback' | 'postpone' | 'pool' | 'reassign';
/** Окна «Вернуть» и «Сменить менеджера» — без плиток приёмки. */
export const RETURN_MODES: readonly Mode[] = ['return', 'rollback', 'reassign'];
function modesFor(state: DealState, dealId: number, untouchable = false): { key: Mode; title: string; hint: string; Icon: typeof CheckCircle2; color: string }[] {
  const close = { key: 'close' as const, title: state === 'lost' ? 'Принять, заказчика в брак' : 'Принять и закрыть сделку', hint: state === 'lost' ? `Задача завершится, сделка #${dealId} уже в отказе, заказчик — в «Брак»` : 'Задача завершится, сделка закроется в отказ, заказчик — в «Брак»', Icon: XCircle, color: '#990000' };
  const accept = { key: 'accept' as const, title: 'Принять задачу', hint: 'Задача завершится, сделка остаётся как есть', Icon: CheckCircle2, color: '#38761d' };
  // «Буду строиться весной» (владелец 26.10): не брак, а скрыть до даты; потом заказчик вернётся в пул с пометкой.
  const postpone = { key: 'postpone' as const, title: 'Принять и отложить до…', Icon: Moon, color: '#3d85c6',
    hint: state === 'open' ? 'Сделка → «Больше ничего не нужно», заказчик в «Скрытые» до даты, потом вернётся в пул' : 'Заказчик в «Скрытые» до даты, потом вернётся в пул' };
  const reassign = { key: 'reassign' as const, title: 'Сменить менеджера', Icon: UserRoundCog, color: '#674ea7',
    hint: 'Эта задача закроется, новому менеджеру уйдёт новая задача по заказчику' };
  if (state === 'open') return [close, accept, postpone, { key: 'return', title: 'На доработку', hint: 'Задача вернётся менеджеру в работу (комментарий — по желанию)', Icon: RotateCcw, color: '#b45f06' }, reassign];
  const rollback = { key: 'rollback' as const, title: 'На доработку', Icon: History, color: '#b45f06',
    hint: state === 'lost'
      ? untouchable ? `Сделку #${dealId} «НЕ ТРОГАТЬ» не меняем: заведём новую сделку, менеджеру — новая задача, эта закроется`
        : `Сделка #${dealId} закрыта в отказ: сделка откатится в работу, менеджеру — новая задача, эта закроется`
      : `Сделка #${dealId} уже отгружена: заведём новую сделку, менеджеру — новая задача, эта закроется` };
  // Отгруженную сделку в отказ не закрываем.
  if (state !== 'lost') return [accept, postpone, rollback, reassign];
  // Сделка в отказе + сданная задача (10.11, тестировщики: «чем отличается „Разобрать отказ“ и „Принять задачу“?»): одно
  // окно — приёмка задачи вместе с решением по отказу, те же исходы, что у разбора: брак / в пул / отложить / вернуть.
  // Простого «Принять задачу» нет: после него карточка висела на разборе без решения.
  const pool = { key: 'pool' as const, title: 'Принять задачу, вернуть в пул', Icon: CheckCircle2, color: '#38761d',
    hint: 'Не брак (не дозвонились, «не сейчас»): задача завершится, заказчик вернётся в пул — как «Недозвон» на разборе' };
  return [{ ...close, title: 'Принять задачу и в брак', ...(untouchable ? { hint: `Задача завершится, заказчик — в «Брак». Сделка #${dealId} останется в «НЕ ТРОГАТЬ»` } : {}) }, pool, postpone, rollback, reassign];
}

const fmtDay = (d: Date) => d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() ? { year: '2-digit' as const } : {}), timeZone: 'Europe/Moscow' }).replace(/\.$/, '');
const fmtFull = (d: Date) => d.toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });

/** Стадия и «Дело на» по сделкам задачи (РОП 03.12: «не хватает информации, на какой стадии сделка и на когда
 *  менеджер поставил дело»). Дата — то же определение, что у колонки «Дело на» в отчётах (lib/reports/nextActivity.ts). */
export function DealsInfo({ dealIds }: { dealIds: number[] }) {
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
export const mskYmd = (plusDays: number) => new Date(Date.now() + 3 * 3600_000 + plusDays * 86_400_000).toISOString().slice(0, 10);
/** Сейчас по МСК, ЧЧ:ММ — срок «прямо сейчас» (возврат сразу в просрочку). */
export const mskHm = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(11, 16);

// deadline — «YYYY-MM-DDTHH:mm» МСК (с 08.12, общий пикер срока); time — только у старых черновиков (день + время
// раздельно), читается один раз через deadlineFromDraft и при первой правке срока стирается.
type Draft = { mode: Mode | null; until: string; newManager: string; reason: string; comment: string; deadline: string; time?: string };

/** POST действия канбана повторных от карточки; ошибка — исключение с текстом сервера. */
export async function postRepeat(card: KanbanCard, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await fetch('/api/repeat-kanban', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, clientKey: card.clientKey, managerId: card.managerId, column: card.column }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
  return j;
}

export type DealState = 'open' | 'lost' | 'won';
export type LiveDeal = { stageId: string; closed: 'won' | 'lost' | null };
/** live — сделка из Битрикса (окно задачи её читает само): копия сделок на доске может отставать (29.12), тогда плитки
 *  решали бы по устаревшей стадии. */
export const dealStateOf = (card: KanbanCard, live?: LiveDeal | null): DealState => {
  if (live) return live.closed ?? 'open';
  const d = card.deal && card.task && card.deal.dealId === card.task.dealId ? card.deal : null;
  return d && LOST_STAGES.has(d.stageId) ? 'lost' : d && WON_STAGES.has(d.stageId) ? 'won' : 'open';
};

export function TaskDecision({ card, live, note, renderReassign, onDone, initialMode: askedMode }: {
  card: KanbanCard; note: TaskNote | null;
  /** Сделка задачи из Битрикса; нет — стадия по карточке доски. */
  live?: LiveDeal | null;
  /** «И сменить менеджера на…» для возврата (12.11); нет — РОП без права или смена выключена в настройках. */
  renderReassign?: ((value: string, onChange: (v: string) => void, required: boolean, current: Person) => ReactNode) | null;
  /** Решение принято: info — что сказать РОПу (сделку не закрыли и т.п.), иначе null. */
  onDone: (info: string | null) => void;
  initialMode?: Mode;
}) {
  const task = card.task!;
  const dealState = dealStateOf(card, live);
  const stageId = live?.stageId ?? (card.deal?.dealId === task.dealId ? card.deal.stageId : null);
  const untouchable = dealState === 'lost' && !!stageId && DO_NOT_TOUCH_STAGES.has(stageId);
  // «Вернуть» и «откатить» — одна кнопка «На доработку»: какая из двух — решает стадия, а не то, с чем окно открыли.
  const initialMode = askedMode === 'return' || askedMode === 'rollback' ? (dealState === 'open' ? 'return' : 'rollback') : askedMode;
  // Окно «Вернуть» / «Сменить менеджера» — одна форма; окно «Принять» — только исходы приёмки.
  const all = modesFor(dealState, task.dealId, untouchable);
  const single = initialMode && RETURN_MODES.includes(initialMode);
  // «На доработку» — и в окне «Принять» тоже (07.12, Осипов/Руденко: плитку искали здесь, а не в ряду кнопок);
  // «Сменить менеджера» — только своим окном.
  const MODES = single ? all.filter(m => m.key === initialMode) : all.filter(m => m.key !== 'reassign');
  // Менеджер написал «весной», «осенью», «через 3 месяца» — по умолчанию согласиться: «Отложить» с этой датой.
  const guessed = guessPostpone(note?.text);
  const overdue = !!task.deadlineAt && new Date(task.deadlineAt).getTime() < Date.now() + 3600_000;
  const defMode: Mode = initialMode ?? (guessed ? 'postpone' : dealState === 'lost' ? 'pool' : 'accept');
  const init: Draft = { mode: null, until: guessed ?? postponePresets()[0].value, newManager: '', reason: '', comment: guessed && note ? note.text.slice(0, 500) : '', deadline: overdue ? quickDeadline('tomorrow') ?? '' : '' };
  // Черновик по задаче (ТЗ 03.12, п. 10): закрыли окно — текст и выбор не пропали. Пустой — только без текста.
  const [draft, setDraft, clearDraft] = useStoredDraft<Draft>(`repeat-accept:${task.id}`, init, d => !d.comment.trim() || d.comment === init.comment);
  const patch = (p: Partial<Draft>) => setDraft(d => ({ ...d, ...p }));
  const mode: Mode = draft.mode && MODES.some(m => m.key === draft.mode) ? draft.mode : MODES.some(m => m.key === defMode) ? defMode : MODES[0].key;
  const { until, newManager, reason, comment } = draft;
  const deadline = deadlineFromDraft(draft.deadline, draft.time);
  // Сменили менеджера — имя в комментарии (обращение из шаблона) тоже. Вне возврата задача остаётся у текущего.
  // Возврат — тому же исполнителю; новая задача по закрытой сделке — ответственному за сделку (cardManager.ts).
  const current = mode === 'rollback' ? dealManager(card) : taskManager(card);
  const target = (mode === 'return' || mode === 'rollback' || mode === 'reassign') && newManager ? newManager : current.id;
  const nameSync = useManagerNameInText({ managerId: target, text: comment, onSwap: swap => setDraft(d => ({ ...d, comment: swap(d.comment) })) });
  const att = useAttachments();
  const [parts, setParts] = useState(initialParticipants);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const returning = mode === 'return' || mode === 'rollback' || mode === 'reassign';
  // Срок в прошлом допустим везде (владелец 14.12: «хоть в прошлое»), кнопка «Срок — сейчас» — только «На доработку» той же задачи.
  const allowPast = mode === 'return' && !newManager;
  const deadlineMs = deadline ? fieldMs(deadline) : null;
  const pastDeadline = deadlineMs !== null && deadlineMs < Date.now();
  // Комментарий обязателен только у «Отложить» (собрание 07.12: «Вернуть» — без обязательного текста, как в больших).
  const ready = (mode === 'close' ? untouchable || !!reason : mode === 'postpone' ? comment.trim().length >= 3 && !!until : mode === 'reassign' ? !!newManager : true);
  const addText = (t: string) => patch({ comment: comment.trim() ? `${comment.trimEnd()}\n${t}` : t });
  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      let attachments: Awaited<ReturnType<typeof att.upload>>;
      try { attachments = await att.upload(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); setBusy(false); return; }
      const body = mode === 'return'
        ? { action: 'task_return', comment, ...splitDeadline(deadline), attachments, newManagerId: newManager || undefined }
        : mode === 'rollback' || (mode === 'reassign' && dealState !== 'open')
          ? { action: 'task_return', rollback: true, comment, ...splitDeadline(deadline), attachments, participants: participantsPayload(parts), newManagerId: newManager || undefined }
          : mode === 'reassign'
            ? { action: 'task_return', comment, ...splitDeadline(deadline), attachments, newManagerId: newManager }
          : mode === 'postpone'
            ? { action: 'task_accept', comment, postponeUntil: until, attachments }
            : { action: 'task_accept', comment, closeReason: mode === 'close' ? (untouchable ? DO_NOT_TOUCH_REASON.value : reason) : null, attachments, reviewDecision: mode === 'pool' ? 'no_answer' : undefined };
      const j = await postRepeat(card, { ...body, taskId: task.id, dealId: task.dealId });
      let info: string | null = null;
      if (mode === 'close' && j.dealClosed && j.dealClosed !== 'closed' && j.dealClosed !== 'already_closed') {
        info = `Задача принята, заказчик в «Браке», но сделку #${task.dealId} закрыть не удалось (${String(j.dealClosed)}) — закройте её в Битриксе.`;
      }
      if (j.rolledBack && j.oldClosed === false) info = `Новая задача #${String(j.taskId)} поставлена, но старую #${task.id} закрыть не удалось — примите её в Битриксе.`;
      if (mode === 'return' && pastDeadline && j.deadline === null) info = 'Задача вернулась менеджеру, но Битрикс не принял срок — поставьте его в задаче.';
      // Файлы — в чат задачи напрямую; не взял — ссылка через Монолитику или просьба приложить в Битриксе (taskChatMessage.ts).
      if (Array.isArray(j.warnings) && j.warnings.length) info = [info, ...(j.warnings as string[])].filter(Boolean).join(' ');
      if (j.alreadyOpen === true) info = ['Сделка уже снова в работе — новую задачу не ставили, эта вернулась менеджеру.', info].filter(Boolean).join(' ');
      clearDraft();
      onDone(info);
    } catch (e) {
      // Красная строка (17.12, «пишет другую хуйню»): голый текст сервера не говорил, к чему он. Теперь — какое действие
      // не выполнено и почему; текст сервера сам говорит, что успело измениться в Битриксе (route.ts, createDeal.ts).
      const what = MODES.find(m => m.key === mode)?.title ?? 'Действие';
      setErr(`«${what}» не выполнено: ${e instanceof Error ? e.message : String(e)}`);
    }
    setBusy(false);
  };
  const tplCtx = { clientKey: card.clientKey, managerId: target };
  const hint = returning ? 'Переведи сделку в стадию и поставь дату следующего звонка' : mode === 'close' ? '' : mode === 'postpone' ? '' : 'Молодец, всё по делу';

  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm">
      {dealState === 'lost' && (
        <p className="rounded-md bg-[var(--color-bg-surface)] px-2 py-1.5 text-[12.5px] text-[var(--color-text-secondary)]">
          Сделка закрыта в отказ, а менеджер сдал задачу — решение по отказу принимается здесь же, вместе с приёмкой задачи (отдельный «Разобрать отказ» не нужен).
        </p>
      )}
      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2" role="radiogroup" aria-label="Решение по задаче">
        {MODES.map(m => (
          <button key={m.key} type="button" role="radio" aria-checked={mode === m.key} onClick={() => patch({ mode: m.key })}
            className={`flex min-h-11 items-start gap-2 rounded-lg border px-3 py-2 text-left ${mode === m.key ? 'border-[var(--color-accent)] ring-2 ring-[var(--color-accent)]' : 'border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]'}`}>
            <m.Icon size={18} className="mt-0.5 shrink-0" style={{ color: m.color }} />
            <span className="min-w-0">
              <span className="block font-semibold text-[var(--color-text)]">{m.title}</span>
              <span className="block text-xs text-[var(--color-text-muted)]">{m.hint}</span>
            </span>
          </button>
        ))}
      </div>
      {mode === 'close' && untouchable && (
        <p className="rounded-md bg-[var(--color-bg-surface)] px-2 py-1.5 text-[12.5px] text-[var(--color-text-secondary)]">
          Сделка уже закрыта в «НЕ ТРОГАТЬ — ЗАПРЕЩЕНО», стадию выбирать не нужно: она не изменится.
        </p>
      )}
      {mode === 'close' && !untouchable && (
        <label className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
          Стадия закрытия сделки
          <SearchSelect ariaLabel="Стадия закрытия сделки" value={reason} onChange={v => patch({ reason: v })} placeholder="Выберите стадию отказа"
            options={BRAK_REASONS.map(r => ({ value: r.value, label: r.label }))} className="w-full justify-start" />
        </label>
      )}
      {returning && (
        <div className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
          {/* Общий пикер срока (08.12, как в БЧ/Задачнике): «Сегодня» — 17:50 при запасе ≥ 2 ч, «Завтра»/+3/+7 — 17:50,
              выходные → понедельник. Срок в прошлом и «Срок — сейчас» — только «Вернуть» ту же задачу (allowPast). */}
          <DeadlineField label={mode === 'rollback' || mode === 'reassign' ? 'Срок новой задачи (не задан — через 5 дней)' : `Новый срок ${overdue ? '(старый уже прошёл)' : '(необязательно)'}`} value={deadline} onChange={v => patch({ deadline: v, time: undefined })} allowPast={allowPast} />
        </div>
      )}
      {mode === 'postpone' && <PostponePicker value={until} onChange={v => patch({ until: v })} />}
      {returning && renderReassign?.(newManager, v => patch({ newManager: v }), mode === 'reassign', current)}
      {mode === 'reassign' && !renderReassign && <p className="text-xs text-[var(--color-negative)]">Смена менеджера выключена в настройках канбана.</p>}
      {(mode === 'return' || mode === 'reassign') && newManager && (
        <p className="text-xs text-[var(--color-text-muted)]">Эта задача закроется, новому менеджеру уйдёт новая задача по той же сделке.</p>
      )}
      {(mode === 'rollback' || (mode === 'reassign' && dealState !== 'open')) && <ParticipantsPicker value={parts} onChange={setParts} managerIds={[target]} />}
      <div className="flex flex-col gap-1 text-[var(--color-text-secondary)]" {...att.dropZone}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>{mode === 'rollback' || mode === 'reassign' ? 'Что сделать в новой задаче (необязательно)' : mode === 'postpone' ? 'Почему откладываем (обязательно) — уйдёт в задачу и в сделку' : mode === 'return' ? 'Что доделать (необязательно)' : 'Комментарий в задачу (необязательно)'}</span>
          <ReplyTemplateButton ctx={tplCtx} onInsert={addText} />
        </div>
        {/* Tab в пустом поле — подставить подсказку целиком (собрание 07.12, п. 12: «Tab подставляет предложенный текст»). */}
        <textarea value={comment} onChange={e => patch({ comment: e.target.value })} onPaste={att.onPaste} rows={3} aria-label="Комментарий в задачу"
          onKeyDown={e => { if (e.key === 'Tab' && !e.shiftKey && !comment.trim() && hint) { e.preventDefault(); patch({ comment: hint }); } }}
          className={`${field} ${att.dragOver ? 'outline outline-2 outline-[var(--color-accent)]' : ''}`}
          placeholder={hint ? `${hint} (Tab — вставить)` : mode === 'postpone' ? 'Почему откладываем — например, «строится весной»' : 'Почему закрываем'} />
      </div>
      <AttachmentsRow a={att} />
      <p className="text-xs text-[var(--color-text-muted)]">Решение и комментарий уйдут в задачу от вашего имени. Черновик сохраняется сам — окно можно закрыть.</p>
      {nameSync.failed && <p className="text-[var(--color-warning)]">{NAME_SWAP_FAILED}</p>}
      {err && <p role="alert" className="text-[var(--color-negative)]">{err}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {comment.trim() && comment !== init.comment && !busy && (
          <button type="button" onClick={clearDraft} className="min-h-11 rounded-lg px-3 text-[13px] text-[var(--color-text-muted)] underline hover:text-[var(--color-text)]">Сбросить черновик</button>
        )}
        <button type="button" disabled={busy || nameSync.busy || !ready} onClick={submit}
          className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 font-semibold text-[var(--color-text-inverse)] shadow-sm disabled:opacity-50">
          {busy ? 'Сохраняю…' : MODES.find(m => m.key === mode)?.title}
        </button>
      </div>
    </div>
  );
}
