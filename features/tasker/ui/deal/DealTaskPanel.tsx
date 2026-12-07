'use client';
// Карточка задачи ПО СДЕЛКЕ в Задачнике — по образцу карточки задачи канбана больших чеков (Попов 02.12: «добавить ответ
// менеджера и возможность принять или возобновить с комментарием; увеличить как карточку больших сделок»).
// Широкая панель (80% экрана, телефон — во весь экран). Слева — статус, действия, ответ менеджера, сделка (при
// постановке и на проверке), кто и когда, что сделать; справа — чат задачи Битрикса (та же лента и тот же ввод,
// что в больших чеках: TaskThread/ThreadComposer). Телефон и планшет (< 1024px) — переключатель «Задача | Чат».
// Действия: «Принять» (менеджер сдал → закрыть, комментарий по желанию), «На доработку» (07.12, бывш. «Возобновить»;
// комментарий обязателен, новый срок по желанию); у менеджера — «Сдать на проверку» (не закрывает) — PATCH /api/tasker/tasks/:id {review}; чат — /api/tasker/tasks/:id/chat.
import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, ExternalLink, MessageSquareReply } from 'lucide-react';
import { Drawer } from '@/components/ui/Drawer';
import { Modal } from '@/components/ui/Modal';
import { useAppMode } from '@/lib/hooks/useAppMode';
import { TaskThread, ThreadComposer } from '@/features/big-deals-kanban/ui/TaskThread';
import { DeadlineField, mskInputToIso } from '@/features/big-deals-kanban/ui/DeadlineField';
import type { BigChatMessage } from '@/features/big-deals-kanban/engine/taskDetails';
import type { TaskerDealChatResponse } from '@/features/tasker/engine/dealChat';
import { TASKER_VERDICT_LABELS, type TaskerTask } from '../../types';
import { DealSnapshotCard } from '../create/DealTaskDrawer';
import { BOARD_COLUMN_LABELS, VERDICT_CLS, boardColumn, cleanName, executorOf, fmtD, fmtDT, isOverdue, moveTargets, type MoveTarget } from '../shared/format';
import { TASKS_KEY, patchTask } from '../shared/api';
import { DeadlineHistory, PostponeBadge, ReturnedNote } from '../shared/TaskControl';

const primary = 'inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--color-accent)] px-4 text-[13px] font-semibold text-[var(--color-text-inverse)] shadow-sm hover:brightness-110 disabled:opacity-50';
const secondary = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--color-accent)] bg-[var(--color-accent-soft)] px-3.5 text-[13px] font-medium text-[var(--color-accent)] hover:brightness-95 disabled:opacity-50';
const input = 'w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 py-2 text-base leading-snug text-[var(--color-text)] outline-none focus:border-[var(--color-accent)] sm:text-sm';
const h3 = 'text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]';

type Mode = null | 'accept' | 'return' | 'done';

function useDealChat(t: TaskerTask, mock: boolean) {
  return useQuery<TaskerDealChatResponse>({
    queryKey: ['tasker-deal-chat', t.id, mock],
    enabled: mock || t.bitrixTaskId != null,
    queryFn: async () => {
      if (mock) {
        const m = String(t.manager.id);
        return {
          me: '1', results: [], messages: [
            { id: 1, authorId: String(t.creator.id), author: t.creator.name, at: t.createdAt, text: 'Позвони клиенту, уточни сроки и вышли счёт.', system: false },
            { id: 2, authorId: m, author: t.manager.name, at: new Date(Date.now() - 3600_000).toISOString(), text: 'Созвонился: объект стоит до весны, счёт выслал, перезвоню 10.12.', system: false },
          ],
        };
      }
      const r = await fetch(`/api/tasker/tasks/${t.id}/chat`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return j as TaskerDealChatResponse;
    },
    staleTime: 20_000,
    refetchInterval: 60_000,
  });
}

/** Ответ менеджера: последний «Результат» задачи от него, иначе его последнее сообщение в чате. */
function managerAnswer(t: TaskerTask, d: TaskerDealChatResponse | undefined): { text: string; at: string; kind: 'result' | 'chat' } | null {
  if (!d) return null;
  const m = String(t.manager.id);
  const res = [...d.results].reverse().find(r => r.authorId === m);
  if (res) return { text: res.text, at: res.at, kind: 'result' };
  const msg = [...d.messages].reverse().find(x => !x.system && x.authorId === m && x.text.trim());
  return msg ? { text: msg.text, at: msg.at, kind: 'chat' } : null;
}

export function DealTaskPanel({ task: t, mock, onClose, onStatus, busy: boardBusy }: {
  task: TaskerTask;
  mock: boolean;
  onClose: () => void;
  onStatus: (t: TaskerTask, s: MoveTarget, doneNote?: string) => void | Promise<boolean>;
  busy?: boolean;
}) {
  const qc = useQueryClient();
  const { isBitrixIframe } = useAppMode();
  const linkTarget = isBitrixIframe ? '_top' : '_blank';
  const chat = useDealChat(t, mock);
  const [seg, setSeg] = useState<'task' | 'chat'>('task');
  const [mode, setMode] = useState<Mode>(null);
  const [comment, setComment] = useState('');
  const [deadline, setDeadline] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [warn, setWarn] = useState<string | null>(null);
  const [mockSent, setMockSent] = useState<BigChatMessage[]>([]);

  const overdue = isOverdue(t);
  const review = t.status === 'review';
  const closed = t.status === 'done' || t.status === 'measuring' || t.status === 'result';
  const canAccept = !!t.canReview && review;
  const canReturn = !!t.canReview && (review || closed);
  // «Завершить» самому (РОП/постановщик закрывает задачу, не дожидаясь менеджера) — прежний путь с отчётом.
  const canComplete = !review && moveTargets(t).includes('done');
  const answer = useMemo(() => managerAnswer(t, chat.data), [t, chat.data]);
  const executor = executorOf(t);
  const me = chat.data?.me ?? null;
  const messages = chat.data ? [...chat.data.messages, ...mockSent] : null;

  const open = (m: Mode) => { setMode(m); setErr(null); setWarn(null); };
  const submit = async () => {
    if (!mode) return;
    const text = comment.trim();
    if (mode === 'done' && !text) return; // «На доработку» — комментарий необязателен (07.12)
    setBusy(true); setErr(null);
    try {
      if (mode === 'done') {
        const ok = await onStatus(t, 'done', text);
        if (ok === false) return;
      } else if (!mock) {
        const dl = mode === 'return' ? mskInputToIso(deadline) : undefined;
        await patchTask(t.id, { review: { action: mode, comment: text || undefined, ...(dl ? { deadline: dl } : {}) } });
      }
      setMode(null); setComment(''); setDeadline('');
      qc.invalidateQueries({ queryKey: [TASKS_KEY] });
      void chat.refetch();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const statusLabel = BOARD_COLUMN_LABELS[boardColumn(t)];
  const segBtn = (on: boolean) => `min-h-10 flex-1 rounded-md text-[13px] font-medium ${on ? 'bg-[var(--color-bg-surface)] shadow-sm' : 'text-[var(--color-text-secondary)]'}`;
  const title = t.deal?.title ? `«${t.deal.title}» · ${cleanName(t.manager.name)}` : `Сделка #${t.dealId ?? '?'} · ${cleanName(t.manager.name)}`;

  return (
    <Drawer open onOpenChange={o => { if (!o && !busy) onClose(); }} title={title}
      desktopWidth="sm:w-[80vw] sm:max-w-[80vw] sm:min-w-[min(100vw,720px)]" bodyClassName="p-0 overflow-hidden flex flex-col">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col text-[13px] text-[var(--color-text)]">
        {/* Шапка: статус, срок, менеджер — одной-двумя строками. */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-[var(--color-border)] px-4 py-2.5">
          <span className={`rounded px-1.5 py-0.5 text-[12px] font-medium ${review ? 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]' : 'bg-[var(--color-bg-hover)] text-[var(--color-text)]'}`}>{statusLabel}</span>
          {t.verdict && <span className={`rounded px-1.5 py-0.5 text-[12px] font-medium ${VERDICT_CLS[t.verdict]}`} title="Автопроверка сделки к сроку">{TASKER_VERDICT_LABELS[t.verdict]}</span>}
          <span className={`inline-flex items-center gap-1 text-[12px] ${overdue ? 'font-semibold text-[var(--color-negative)]' : 'text-[var(--color-text-secondary)]'}`} title="Срок задачи">
            <Clock size={12} aria-hidden />{overdue ? 'просрочена: ' : 'срок '}{fmtDT(t.deadline)}
          </span>
          <span className="text-[12px]"><PostponeBadge t={t} /></span>
          <span className="min-w-0 truncate text-[12px] text-[var(--color-text-secondary)]">Менеджер: <b className="font-medium text-[var(--color-text)]">{cleanName(t.manager.name)}</b></span>
          {t.bitrixUrl && (
            <a href={t.bitrixUrl} target={linkTarget} rel="noreferrer" className="ml-auto inline-flex min-h-11 items-center gap-1 rounded-md border border-[var(--color-border)] px-3 text-xs hover:bg-[var(--color-bg-hover)] sm:min-h-8">
              <ExternalLink size={13} aria-hidden /> Задача в Битриксе
            </a>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-3 lg:overflow-hidden">
          <div className="flex min-w-0 flex-col gap-3 lg:grid lg:h-full lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:gap-4">
            <div className="flex rounded-lg bg-[var(--color-bg-hover)] p-1 lg:hidden" role="tablist" aria-label="Задача или чат">
              <button type="button" role="tab" aria-selected={seg === 'task'} className={segBtn(seg === 'task')} onClick={() => setSeg('task')}>Задача</button>
              <button type="button" role="tab" aria-selected={seg === 'chat'} className={segBtn(seg === 'chat')} onClick={() => setSeg('chat')}>Чат{chat.data ? ` · ${chat.data.messages.length}` : ''}</button>
            </div>

            {/* Левая колонка — задача. */}
            <div className={`${seg === 'task' ? 'flex' : 'hidden'} min-w-0 flex-col gap-4 lg:flex lg:min-h-0 lg:overflow-y-auto lg:pr-1`}>
              {t.syncState !== 'synced' && (
                <p className="rounded-lg bg-[var(--color-negative-soft)] p-3 text-[var(--color-negative)]">
                  {t.syncState === 'pending' ? 'Задача ещё отправляется в Битрикс.' : `Не ушла в Битрикс: ${t.syncError ?? 'ошибка'}`}
                </p>
              )}

              <ReturnedNote t={t} />
              {(canAccept || canReturn || canComplete) && (
                <div className="flex min-w-0 flex-col gap-1.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    {canAccept && <button type="button" className={primary} disabled={busy || boardBusy} onClick={() => open('accept')} title="Работа принята — задача закроется в Битриксе">Принять</button>}
                    {canReturn && <button type="button" className={canAccept ? secondary : primary} disabled={busy || boardBusy} onClick={() => open('return')} title="Вернуть менеджеру на доработку">На доработку</button>}
                    {canComplete && (t.submitsForReview
                      ? <button type="button" className={primary} disabled={busy || boardBusy} onClick={() => open('done')} title="Отметить результат — задача уйдёт РОПу на проверку">Сдать на проверку</button>
                      : <button type="button" className={secondary} disabled={busy || boardBusy} onClick={() => open('done')} title="Закрыть задачу самому, не дожидаясь менеджера">Завершить</button>)}
                  </div>
                  {warn && <p className="text-[12.5px] text-[var(--color-warning)]">{warn}</p>}
                </div>
              )}
              {review && !t.canReview && !(canAccept || canReturn || canComplete) && (
                <p className="rounded-lg bg-[var(--color-bg-surface)] p-3 text-[12px] text-[var(--color-text-muted)]">Менеджер завершил задачу — ждёт контроля постановщиком или РОПом.</p>
              )}

              {/* Ответ менеджера: «Результат» задачи Битрикса или его последнее сообщение в чате. */}
              <section aria-label="Ответ менеджера" className={`flex min-w-0 flex-col gap-1.5 rounded-xl border p-3 ${review ? 'border-[var(--color-accent)] bg-[var(--color-accent-soft)]' : 'border-[var(--color-border)] bg-[var(--color-bg-surface)]'}`}>
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                  <MessageSquareReply size={14} className="shrink-0 text-[var(--color-accent)]" aria-hidden />
                  <h3 className={h3}>Ответ менеджера</h3>
                  {answer && <span className="text-[11px] text-[var(--color-text-muted)]">{answer.kind === 'result' ? 'результат задачи' : 'в чате'} · {fmtDT(answer.at)}</span>}
                </div>
                {chat.isLoading ? <div className="h-10 animate-pulse rounded bg-[var(--color-bg-hover)]" aria-label="Загружаю" />
                  : chat.error ? <p className="text-[var(--color-negative)]">{(chat.error as Error).message}</p>
                  : answer ? <p className="whitespace-pre-line break-words leading-snug">{answer.text}</p>
                  : <p className="text-[var(--color-text-muted)]">{review ? 'Менеджер завершил задачу без комментария.' : 'Менеджер ещё не ответил в чате задачи.'}</p>}
                {answer && (chat.data?.messages.length ?? 0) > 1 && (
                  <button type="button" onClick={() => setSeg('chat')} className="tap-target self-start text-[12px] text-[var(--color-accent)] hover:underline lg:hidden">Вся переписка →</button>
                )}
              </section>

              <section aria-label="Сделка" className="flex min-w-0 flex-col gap-2">
                <h3 className={h3}>Сделка</h3>
                {t.deal ? <DealSnapshotCard s={t.deal} note={<span className="text-[11px] text-[var(--color-text-muted)]">при постановке, {fmtD(t.deal.at)}</span>} />
                  : <p className="text-[var(--color-text-muted)]">Снимка сделки нет (#{t.dealId ?? '?'})</p>}
                {t.dealResult ? (
                  <DealSnapshotCard s={t.dealResult} note={<span className="text-[11px] text-[var(--color-text-muted)]">на проверке, {fmtD(t.dealResult.at)}</span>} />
                ) : (
                  <p className="text-xs text-[var(--color-text-muted)]">К сроку ({fmtD(t.deadline)}) Задачник сам проверит сделку: сменила стадию, продана, проиграна или без движения.</p>
                )}
              </section>

              {t.body.trim() && (
                <section aria-label="Что сделать" className="min-w-0">
                  <h3 className={`${h3} mb-2`}>Что сделать</h3>
                  <p className="whitespace-pre-line break-words rounded-lg bg-[var(--color-bg-surface)] p-3">{t.body}</p>
                </section>
              )}

              {t.doneNote && (
                <section aria-label="Что сделано" className="min-w-0">
                  <h3 className={`${h3} mb-2`}>Что сделано{t.doneAt ? ` · ${fmtDT(t.doneAt)}` : ''}</h3>
                  <p className="whitespace-pre-line break-words rounded-lg bg-[var(--color-bg-surface)] p-3">{t.doneNote}</p>
                </section>
              )}

              <section aria-label="Кто и когда" className="min-w-0 divide-y divide-[var(--color-border)] text-xs">
                <Row label="Менеджер">{cleanName(t.manager.name)}</Row>
                {executor && executor.role !== 'менеджер' && <Row label={executor.role ? `Ведёт · ${executor.role}` : 'Ведёт'}>{cleanName(executor.person.name)}</Row>}
                {t.rop && <Row label="Соисполнитель · РОП">{cleanName(t.rop.name)}</Row>}
                {t.director && <Row label="Наблюдатель">{cleanName(t.director.name)}</Row>}
                <Row label="Поставил">{cleanName(t.creator.name)}</Row>
                <Row label="Поставлена">{fmtDT(t.createdAt)}</Row>
                <Row label="Срок"><span className={overdue ? 'font-medium text-[var(--color-negative)]' : ''}>{fmtDT(t.deadline)}</span></Row>
                {t.closedAt && closed && <Row label="Закрыта">{fmtDT(t.closedAt)}</Row>}
              </section>

              <DeadlineHistory t={t} mock={mock} />
            </div>

            {/* Правая колонка — чат задачи Битрикса. */}
            <section aria-label="Чат задачи" className={`${seg === 'chat' ? 'flex' : 'hidden'} h-[70dvh] min-h-0 min-w-0 flex-col rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] lg:flex lg:h-auto`}>
              {t.bitrixTaskId == null && !mock ? (
                <p className="p-3 text-[var(--color-text-muted)]">Чат появится, когда задача уйдёт в Битрикс.</p>
              ) : (
                <>
                  {chat.error && <p className="px-3 pt-2 text-[var(--color-negative)]">{(chat.error as Error).message}</p>}
                  <TaskThread messages={messages} viewerId={me}
                    roles={{ [String(t.manager.id)]: 'менеджер', [String(t.creator.id)]: 'постановщик', ...(t.rop ? { [String(t.rop.id)]: 'РОП' } : {}) }}
                    loading={chat.isLoading} emptyText="Сообщений пока нет" className="min-h-40 flex-1 px-3 py-2"
                    onEdit={mock || chat.data?.legacy ? undefined : async (messageId, text) => {
                      const r = await fetch(`/api/tasker/tasks/${t.id}/chat`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messageId, text }) });
                      const j = await r.json().catch(() => ({}));
                      if (!r.ok) { setWarn(j.error ?? `Ошибка ${r.status}`); return false; }
                      setWarn(null);
                      await chat.refetch();
                      return true;
                    }} />
                  <div className="border-t border-[var(--color-border)] p-2">
                    <ThreadComposer compact mock={mock} placeholder={`Сообщение в задачу (${cleanName(t.manager.name)}) — от вашего имени`}
                      mentions={[{ id: String(t.manager.id), name: cleanName(t.manager.name), role: 'менеджер' }]}
                      onSend={async (text, attachments) => {
                        if (mock) { setMockSent(m => [...m, { id: Date.now(), authorId: me ?? 'me', author: 'Вы', at: new Date().toISOString(), text, system: false }]); return; }
                        if (text.trim()) {
                          const r = await fetch(`/api/tasker/tasks/${t.id}/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
                          const j = await r.json().catch(() => ({}));
                          if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
                          await chat.refetch();
                        }
                        return attachments.length ? ['Файлы из Задачника в задачу пока не уходят — приложите их в чате задачи в Битриксе'] : undefined;
                      }} />
                  </div>
                </>
              )}
            </section>
          </div>
        </div>
      </div>

      <Modal open={mode !== null} onOpenChange={o => { if (!o && !busy) { setMode(null); setErr(null); } }}
        title={mode === 'accept' ? 'Принять работу' : mode === 'return' ? 'Вернуть на доработку' : t.submitsForReview ? 'Сдать на проверку' : 'Завершить задачу'} desktopWidth="sm:max-w-xl">
        <div className="flex min-w-0 flex-col gap-3 text-[13px]">
          <p className="text-[12px] text-[var(--color-text-muted)]">
            {mode === 'accept' ? 'Работа принята — задача перейдёт в «Завершена» и закроется в Битриксе, комментарий уйдёт в задачу.'
              : mode === 'return' ? `Задача уйдёт менеджеру (${cleanName(t.manager.name)}) «На доработку», комментарий — в задачу. С новым сроком Задачник заново проверит сделку к нему.`
              : t.submitsForReview ? 'Результат уйдёт комментарием в задачу, она перейдёт в «Ждёт контроля». Закрывает задачу РОП — примет или вернёт на доработку.'
              : 'Закрыть задачу самому, не дожидаясь менеджера: что сделано — уйдёт комментарием в задачу.'}
          </p>
          <textarea value={comment} onChange={e => setComment(e.target.value)} rows={4} autoFocus
            placeholder={mode === 'accept' ? 'Комментарий менеджеру (необязательно)' : mode === 'return' ? 'Что доделать (необязательно)' : t.submitsForReview ? 'Результат: что сделали по сделке (обязательно)' : 'Что сделано (обязательно)'}
            aria-label="Комментарий" className={`${input} min-h-[96px] resize-y`} />
          {mode === 'return' && (
            <DeadlineField label={`Новый срок (необязательно, сейчас ${fmtDT(t.deadline)})`} value={deadline} onChange={setDeadline} />
          )}
          {err && <p role="alert" className="text-[var(--color-negative)]">{err}</p>}
          <div className="flex min-w-0 flex-wrap justify-end gap-2">
            <button type="button" className="inline-flex min-h-11 items-center rounded-lg border border-[var(--color-border)] px-4 text-sm hover:bg-[var(--color-bg-hover)]" disabled={busy} onClick={() => { setMode(null); setErr(null); }}>Отмена</button>
            <button type="button" className={primary} disabled={busy || (mode === 'done' && !comment.trim())} onClick={() => void submit()}>
              {busy ? 'Отправляю…' : mode === 'accept' ? 'Принять и закрыть' : mode === 'return' ? 'На доработку' : t.submitsForReview ? 'Сдать на проверку' : 'Завершить'}
            </button>
          </div>
        </div>
      </Modal>
    </Drawer>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3 py-1.5">
      <span className="shrink-0 text-[var(--color-text-muted)]">{label}</span>
      <span className="min-w-0 text-right tabular-nums">{children}</span>
    </div>
  );
}
