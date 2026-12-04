'use client';
// Окно задачи канбана повторных (ТЗ ai_docs/fresh_docs/tz/2026-12-03_repeat-kanban-usability.md; собрание 03.12, Осипов:
// «сделать юзабилити в повторке как в больших чеках» — шторка, справа чат, номер огромными буквами, звонки).
// Построено на общих частях больших: SlidePanel (шторка 80%, телефон — во весь экран), TaskThread/ThreadComposer (лента
// и поле ввода), CallsTab (звонки и стенограммы), ParticipantsField (наблюдатели), PhoneLink (телефон).
//  • Шапка: заказчик + телефон крупно (клик — копировать, на таче — позвонить), статус и срок задачи, «закрыта без ответа»
//    с кнопкой «Вернуть: звони, спрашивай» (п. 5).
//  • Работа: слева решение (TaskDecision — бывшая модалка приёмки), сделка, заказчик, проверка звонка, наблюдатели;
//    справа чат задачи целиком с вводом, @, скрепкой и «Шаблонами» (п. 1, 4). До 1024px — «Чат | Задача», как в больших.
//  • Звонки и ИИ — звонки заказчика, после постановки — с меткой (п. 3). Клиент — сводка и полная карточка.
// Данные — GET /api/repeat-kanban/task/{id} (engine/taskWindow.ts), действия — POST /api/repeat-kanban.
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CalendarClock, ExternalLink, PhoneCall } from 'lucide-react';
import { SlidePanel } from '@/components/ui/SlidePanel';
import { PhoneLink } from '@/components/ui/PhoneLink';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { TabsRibbon } from '@/features/client-module/ui/CardHeader';
import { ClientSummaryPanel } from '@/features/client-module/ui/ClientSummaryPanel';
import { CustomerCardLoader } from '@/features/customers/ui/CustomerCardLoader';
import type { ClientCardTab } from '@/features/client-module/ui/ClientModuleWidget';
import { TaskThread, ThreadComposer, type MentionTarget } from '@/features/big-deals-kanban/ui/TaskThread';
import { CallsTab } from '@/features/big-deals-kanban/ui/CallsTab';
import { ParticipantsField } from '@/features/big-deals-kanban/ui/ParticipantsField';
import { useBigPeople } from '@/features/big-deals-kanban/ui/usePeople';
import { taskUrl } from '../engine/config';
import type { KanbanCard } from '../engine/board';
import type { TaskNote } from '../engine/taskNotes';
import type { RepeatTaskDetails } from '../engine/taskWindow';
import { DealsInfo, TaskDecision, dealStateOf, mskHm, mskYmd, postRepeat, type Mode } from './TaskDecision';
import { TaskCheckPanel, type TaskCheckState } from './TaskCheck';
import { ReplyTemplatesList, renderTemplateByName, useReplyTemplates } from './ReplyTemplates';
import { REDIAL_FALLBACK, REDIAL_TEMPLATE, TASK_STATE, dealUrl, noReplyOf } from './taskState';

type Pane = 'work' | 'calls' | 'client';
const MSK = { timeZone: 'Europe/Moscow' } as const;
const fmtDT = (iso: string) => new Date(iso).toLocaleString('ru-RU', { ...MSK, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const fmtDay = (iso: string) => new Date(iso).toLocaleDateString('ru-RU', { ...MSK, day: 'numeric', month: 'short' }).replace(/\.$/, '');
const rub = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const linkBtn = 'inline-flex min-h-11 items-center gap-1 rounded-md border border-[var(--color-border)] px-3 text-xs hover:bg-[var(--color-bg-hover)] sm:min-h-8';

function Section({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-3">
      <h3 className="mb-2 flex min-w-0 flex-wrap items-center gap-x-2 text-[12px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
        <span className="min-w-0 flex-1">{title}</span>{extra}
      </h3>
      {children}
    </section>
  );
}

export function RepeatTaskDrawer({ card, name, note, canManage, checkState, renderReassign, initialMode, onClose, onChanged, onReschedule }: {
  card: KanbanCard; name: string; note: TaskNote | null; canManage: boolean;
  /** Проверка звонка по задаче (только РОПу с правом разбора; null — блока нет). */
  checkState: TaskCheckState | null;
  renderReassign?: ((value: string, onChange: (v: string) => void) => ReactNode) | null;
  initialMode?: Mode;
  onClose: () => void;
  /** Что-то изменилось; decided — по задаче принято решение (карточку можно сразу убрать из «Ждут приёмки»). */
  onChanged: (decided?: boolean) => void;
  /** «Перенести срок» открытой задачи — существующее окно доски. */
  onReschedule?: () => void;
}) {
  const task = card.task!;
  const qc = useQueryClient();
  const [pane, setPane] = useState<Pane>('work');
  const [seg, setSeg] = useState<'chat' | 'task'>(task.state === 'control' ? 'task' : 'chat');
  const [fullClient, setFullClient] = useState<ClientCardTab | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [redial, setRedial] = useState<{ text: string } | null>(null);
  const [redialBusy, setRedialBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [lastSeenAt, setLastSeenAt] = useState<string | null>(null);
  const details = useQuery<RepeatTaskDetails>({
    queryKey: ['repeat-task-window', task.id],
    queryFn: async () => {
      const r = await fetch(`/api/repeat-kanban/task/${task.id}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return j as RepeatTaskDetails;
    },
    staleTime: 30_000,
  });
  // «Новое с прошлого раза» (п. 10): та же отметка просмотра, что у больших (big_task_seen, по id задачи Битрикса).
  useEffect(() => {
    let off = false;
    fetch(`/api/big-deals-kanban/task/${task.id}/seen`, { method: 'POST' }).then(r => r.json()).then(j => { if (!off) setLastSeenAt(j?.prev ?? null); }).catch(() => {});
    return () => { off = true; };
  }, [task.id]);
  const d = details.data;
  const me = d?.viewer.id ?? null;
  const people = useBigPeople().data;
  const templates = useReplyTemplates();
  const respId = d?.responsibleId ?? task.responsibleId;
  const chat = d?.chat ?? null;
  const noReply = chat ? noReplyOf(card, { authors: chat.filter(m => !m.system).map(m => ({ id: m.authorId, at: m.at })) }) : noReplyOf(card, { note, loaded: true });
  const dealState = dealStateOf(card);
  const control = task.state === 'control';
  const overdue = !!task.deadlineAt && task.state !== 'done' && Date.parse(task.deadlineAt) < Date.now();
  const phones = d?.contacts.phones ?? [];
  const tplCtx = { clientKey: card.clientKey, managerId: card.managerId };
  const contactId = card.clientType === 'company' ? null : card.clientId;
  const companyId = card.clientType === 'company' ? card.clientId : null;
  const refresh = () => { void details.refetch(); void qc.invalidateQueries({ queryKey: ['repeat-kanban-notes'] }); };

  const roles: Record<string, string> = {};
  const mentions: MentionTarget[] = [];
  const addM = (id: string | null | undefined, nm: string | null | undefined, role: string) => {
    if (!id || !/^\d+$/.test(id)) return;
    roles[id] ??= role;
    if (id !== me && !mentions.some(m => m.id === id)) mentions.push({ id, name: nm ?? `#${id}`, role });
  };
  addM(respId, task.responsibleName, 'исполнитель');
  addM(d?.createdById ?? task.createdById, task.createdByName, 'постановщик');
  const emphasize = useMemo(() => (respId ? { [respId]: 'ответ менеджера' } : undefined), [respId]);

  const tabs: { key: Pane; label: string }[] = [
    { key: 'work', label: 'Работа' },
    { key: 'calls', label: 'Звонки и ИИ' },
    { key: 'client', label: 'Клиент' },
  ];
  const segBtn = (on: boolean) => `min-h-10 flex-1 rounded-md text-[13px] font-medium ${on ? 'bg-[var(--color-bg-surface)] shadow-sm' : 'text-[var(--color-text-secondary)]'}`;

  // «Вернуть: звони, спрашивай» (п. 5): публичный шаблон «Дозванивайся», срок — сейчас (сразу в просрочку, п. 6).
  const askRedial = async () => setRedial({ text: await renderTemplateByName(REDIAL_TEMPLATE, REDIAL_FALLBACK, tplCtx, templates.data?.templates) });
  const doRedial = async () => {
    if (!redial) return;
    setRedialBusy(true);
    try {
      const j = await postRepeat(card, { action: 'task_return', taskId: task.id, dealId: task.dealId, comment: redial.text, deadline: mskYmd(0), deadlineTime: mskHm() });
      setRedial(null);
      if (j.deadline === null) setInfo('Задача вернулась менеджеру, но Битрикс не принял срок — поставьте его в задаче.');
      onChanged(true);
      refresh();
    } catch (e) { setInfo(e instanceof Error ? e.message : String(e)); setRedial(null); }
    finally { setRedialBusy(false); }
  };

  const decision = canManage && control ? (
    <Section title="Решение по задаче">
      <TaskDecision card={card} note={note} renderReassign={renderReassign} initialMode={initialMode}
        onDone={i => { setInfo(i ?? 'Готово — решение ушло в задачу.'); onChanged(true); refresh(); }} />
    </Section>
  ) : canManage && task.state !== 'done' && task.state !== 'deferred' ? (
    <Section title="Задача у менеджера">
      <p className="mb-2 text-[13px] text-[var(--color-text-secondary)]">Задача в работе — принять или вернуть можно после того, как менеджер её сдаст. Написать ему — в чате справа.</p>
      {onReschedule && <button type="button" onClick={onReschedule} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--color-accent)] bg-[var(--color-accent-soft)] px-3.5 text-[13px] font-medium text-[var(--color-accent)]"><CalendarClock size={15} /> Перенести срок</button>}
    </Section>
  ) : null;

  return (
    <>
      <SlidePanel title={`Задача #${task.id} · ${name}`} onClose={onClose} blockEsc={fullClient !== null || redial !== null}>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col text-[13px] text-[var(--color-text)]">
          {/* Шапка (п. 2): имя и рядом номер крупно; ниже — статус, срок, кто → кому, ссылки. */}
          <div className="flex min-w-0 flex-col gap-1.5 border-b border-[var(--color-border)] px-4 py-2.5">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <button type="button" onClick={() => setPane('client')} className="min-w-0 truncate text-left text-[17px] font-bold hover:underline" title="Сводка по клиенту">{name}</button>
              {phones[0] ? <PhoneLink phone={phones[0]} size="lg" /> : details.isLoading ? <span className="text-[12px] text-[var(--color-text-muted)]">телефон…</span> : <span className="text-[12px] text-[var(--color-text-muted)]">телефона в сделке нет</span>}
            </div>
            {phones.length > 1 && (
              <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[12px] text-[var(--color-text-muted)]">
                ещё: {phones.slice(1).map(p => <PhoneLink key={p} phone={p} />)}
              </div>
            )}
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 text-[12px] text-[var(--color-text-secondary)]">
              <span className="rounded px-1.5 py-0.5 text-[12px] font-semibold" style={{ background: TASK_STATE[task.state].bg, color: TASK_STATE[task.state].fg }}>{TASK_STATE[task.state].label}</span>
              {task.deadlineAt && <span className={overdue ? 'font-semibold text-[var(--color-negative)]' : ''}>{overdue ? 'просрочена: ' : 'срок '}{fmtDT(task.deadlineAt)}</span>}
              <span className="min-w-0 truncate">{task.createdByName ?? 'РОП'} → <b className="font-medium text-[var(--color-text)]">{task.responsibleName ?? 'менеджер'}</b> · от {fmtDay(task.createdAt)}</span>
              <span className="ml-auto flex flex-wrap gap-1.5">
                <a href={taskUrl(task.id)} target="_blank" rel="noreferrer" className={linkBtn}><ExternalLink size={12} /> Задача</a>
                <a href={dealUrl(task.dealId)} target="_blank" rel="noreferrer" className={linkBtn}><ExternalLink size={12} /> Сделка #{task.dealId}</a>
              </span>
            </div>
            {noReply && (
              <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg bg-[var(--color-negative-soft)] px-3 py-1.5">
                <span className="inline-flex items-center gap-1 text-[13px] font-bold text-[var(--color-negative)]"><AlertTriangle size={14} /> Закрыта без ответа</span>
                <span className="text-[12px] text-[var(--color-text-secondary)]">менеджер сдал задачу, не написав в чат ни слова</span>
                {canManage && control && dealState === 'open' && (
                  <button type="button" onClick={() => void askRedial()}
                    className="ml-auto inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-[var(--color-negative)] px-3 text-[13px] font-semibold text-[var(--color-text-inverse)] sm:min-h-9">
                    <PhoneCall size={14} /> Вернуть: звони, спрашивай
                  </button>
                )}
              </div>
            )}
            {info && (
              <div role="status" className="flex items-start justify-between gap-2 rounded-md bg-[var(--color-bg-hover)] px-3 py-1.5 text-[12.5px]">
                <span className="min-w-0 break-words">{info}</span>
                <button type="button" onClick={() => setInfo(null)} aria-label="Скрыть" className="tap-target shrink-0">×</button>
              </div>
            )}
          </div>

          <div className="px-4"><TabsRibbon tabs={tabs} active={pane} onChange={setPane} /></div>

          <div className={`min-h-0 flex-1 overflow-x-hidden px-4 py-3 ${pane === 'work' ? 'overflow-y-auto lg:overflow-hidden' : 'overflow-y-auto'}`}>
            <div className={pane === 'work' ? 'flex min-w-0 flex-col gap-3 lg:grid lg:h-full lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:gap-4' : 'hidden'}>
              <div className="flex rounded-lg bg-[var(--color-bg-hover)] p-1 lg:hidden" role="tablist" aria-label="Чат или задача">
                <button type="button" role="tab" aria-selected={seg === 'chat'} className={segBtn(seg === 'chat')} onClick={() => setSeg('chat')}>Чат</button>
                <button type="button" role="tab" aria-selected={seg === 'task'} className={segBtn(seg === 'task')} onClick={() => setSeg('task')}>Задача</button>
              </div>
              {/* Левая часть: решение, сделка, заказчик, проверка звонка, наблюдатели. Скрываем, не размонтируем — черновик цел. */}
              <div className={`${seg === 'task' ? 'flex' : 'hidden'} min-w-0 flex-col gap-3 lg:flex lg:min-h-0 lg:overflow-y-auto lg:pr-1`}>
                {decision}
                <Section title="Сделка">
                  <DealsInfo dealIds={[...new Set([task.dealId, ...(card.deal ? [card.deal.dealId] : [])])]} />
                </Section>
                <Section title="Заказчик">
                  <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-[12.5px] sm:grid-cols-2">
                    <div><dt className="inline text-[var(--color-text-muted)]">Отгрузок: </dt><dd className="inline font-medium">{card.purchases}</dd></div>
                    <div><dt className="inline text-[var(--color-text-muted)]">LTV: </dt><dd className="inline font-medium">{rub.format(card.sumDelivered)} ₽</dd></div>
                    {card.lastDeliveredAt && <div className="sm:col-span-2"><dt className="inline text-[var(--color-text-muted)]">Последняя: </dt><dd className="inline">{fmtDay(card.lastDeliveredAt)}{card.lastDeliveredGroup ? ` · ${card.lastDeliveredGroup}` : ''}</dd></div>}
                    {card.offer.length > 0 && <div className="sm:col-span-2"><dt className="inline text-[var(--color-text-muted)]">Предложить: </dt><dd className="inline">{card.offer.map(o => o.group).join(', ')}</dd></div>}
                    {card.attempts && (
                      <div className="sm:col-span-2"><dt className="inline text-[var(--color-text-muted)]">Попытки дозвона: </dt>
                        <dd className="inline">{Math.min(card.attempts.count, 3)}/3{card.attempts.reached ? ' · дозвон' : ''}{card.attempts.returnedAt ? ` · после возврата ${fmtDay(card.attempts.returnedAt)} (до возврата ${Math.min(card.attempts.before?.count ?? 0, 3)}/3)` : ''}</dd>
                      </div>
                    )}
                  </dl>
                </Section>
                {checkState && <TaskCheckPanel taskId={task.id} state={checkState} />}
                {d && (
                  <ParticipantsField taskId={task.id} auditors={d.auditors} me={me} canManage={d.viewer.canManage && task.state !== 'done'}
                    onChanged={() => void details.refetch()}
                    onSave={async auditors => { await postRepeat(card, { action: 'task_auditors', taskId: task.id, dealId: task.dealId, auditors }); return {}; }} />
                )}
              </div>
              {/* Правая часть: чат задачи целиком (п. 1). */}
              <div className={`${seg === 'chat' ? 'flex' : 'hidden'} min-w-0 flex-col gap-2 lg:flex lg:min-h-0`}>
                <section className="flex h-[70dvh] min-h-0 min-w-0 flex-col rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] lg:h-auto lg:min-h-0 lg:flex-1">
                  {details.error && <p className="px-3 pt-2 text-[var(--color-negative)]">{(details.error as Error).message}</p>}
                  <TaskThread messages={chat} viewerId={me} roles={roles} lastSeenAt={lastSeenAt} loading={details.isLoading} emphasize={emphasize}
                    emptyText="В чате задачи сообщений нет" className="min-h-40 flex-1 px-3 py-2"
                    fileHref={f => (f.id ? `/api/repeat-kanban/task/${task.id}/file/${f.id}` : null)}
                    onEdit={async (messageId, text) => {
                      setEditError(null);
                      const r = await fetch('/api/repeat-kanban/task-notes', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ taskId: task.id, messageId, text }) });
                      const j = await r.json().catch(() => ({})) as { error?: string };
                      if (!r.ok) { setEditError(j.error ?? `Ошибка ${r.status}`); return false; }
                      await details.refetch();
                      return true;
                    }} />
                  {editError && <p role="alert" className="mx-3 mb-2 rounded-md bg-[var(--color-negative-soft)] px-2.5 py-1.5 text-[12px] text-[var(--color-negative)]">{editError}</p>}
                  <div className="border-t border-[var(--color-border)] p-2">
                    <ThreadComposer mentions={mentions} people={people} canAddAuditor={!!d?.viewer.canManage}
                      participants={d ? [d.responsibleId, d.createdById, ...d.auditors, ...d.accomplices].filter((x): x is string => !!x) : undefined}
                      templates={(insert, close) => <ReplyTemplatesList ctx={tplCtx} onInsert={insert} onClose={close} />}
                      placeholder="Сообщение менеджеру — уйдёт в чат задачи от вашего имени. @ — отметить"
                      onSend={async (text, attachments, extra) => {
                        const j = await postRepeat(card, { action: 'task_comment', taskId: task.id, dealId: task.dealId, text, attachments, ...(extra.addAuditors.length ? { addAuditors: extra.addAuditors } : {}) });
                        await details.refetch();
                        onChanged();
                        return Array.isArray(j.warnings) ? j.warnings as string[] : undefined;
                      }} />
                  </div>
                </section>
              </div>
            </div>

            {pane === 'calls' && (
              <div className="flex min-w-0 flex-col gap-3">
                {checkState && <div className="max-w-[800px]"><TaskCheckPanel taskId={task.id} state={checkState} /></div>}
                <CallsTab taskId={task.id} contactId={d?.contacts.contactId ?? contactId} companyId={d?.contacts.companyId ?? companyId}
                  listUrl={`/api/repeat-kanban/task/${task.id}/calls`} transcribeBody={{ repeatTaskId: task.id }} since={task.createdAt} />
              </div>
            )}

            {pane === 'client' && (
              <ClientSummaryPanel contactId={contactId} companyId={companyId} fallbackName={name} enabled onOpenFull={tab => setFullClient(tab ?? 'overview')} />
            )}
          </div>
        </div>
      </SlidePanel>
      {fullClient !== null && (
        <CustomerCardLoader contactId={contactId} companyId={companyId} initialTab={fullClient} zIndex={70} onClose={() => setFullClient(null)} />
      )}
      <ConfirmDialog open={redial !== null} title="Вернуть на доработку: звони, спрашивай?" pending={redialBusy}
        confirmLabel="Вернуть менеджеру" onCancel={() => setRedial(null)} onConfirm={() => void doRedial()}
        description={<div className="flex flex-col gap-2 text-[13px]"><p>Срок — сейчас: задача сразу станет просроченной. В чат задачи от вашего имени уйдёт:</p><p className="whitespace-pre-line rounded-md bg-[var(--color-bg-hover)] px-3 py-2">{redial?.text}</p></div>} />
    </>
  );
}
