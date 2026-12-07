'use client';
// Окно задачи канбана повторных — то же окно, что у больших чеков (владелец 04.12: «функционал больших чеков
// в повторке… вкладки с чатами по задачам»; ТЗ ai_docs/fresh_docs/tz/2026-12-03_repeat-kanban-usability.md).
// Каркас — общий с большими (big-deals-kanban/ui/TaskWindow.tsx: вкладки, лента задач над чатом, «Звонки и ИИ»,
// «Ссылки»), блоки — их же: StageBadge, DealSection, TaskBriefSection, CardNoteField, ParticipantsField, TaskThread,
// CallsTab. Своё у повторки — только действия (TaskDecision: принять / закрыть сделку / отложить / вернуть / откатить),
// блок «Заказчик» (отгрузки, LTV, попытки дозвона) и «закрыта без ответа».
//  • Шапка: сумма, клиент, стадия сделки чипом (история по нажатию), сделка, статус и срок задачи, «поставлена · N дн.» |
//    клиент ↗, телефон крупно с копированием, исполнитель, по сделке, «Ссылки».
//  • Работа: слева панель действий и блоки выбранной задачи, справа вкладки задач клиента и чат на всю высоту.
//  • Звонки и ИИ: разговоры, задачи клиента (клик — её чат), проверка звонка по задаче, ИИ-анализ клиента.
//  • Клиент: сводка и полная карточка клиента.
// Данные — GET /api/repeat-kanban/task/{id} (engine/taskWindow.ts), действия — POST /api/repeat-kanban.
// Собрание 07.12 (ТЗ tz/2026-12-07_repeat-kanban.md): исполнитель крупно, даты темнее, «Дело на» в шапке; ряд
// «Принять · Принять и закрыть · Вернуть · Сменить менеджера · В Задачник · ⋯»; «Отгрузок · LTV» раскрывается списком;
// после решения окно не закрывается (stale — карточки уже нет на доске, окно для чтения).
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { useClientHistory } from '@/features/client-module/ui/HistoryTabs';
import { NextActivityLine } from '@/features/big-deals-kanban/ui/NextActivity';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Clock, MoreHorizontal, PhoneCall } from 'lucide-react';
import { SlidePanel } from '@/components/ui/SlidePanel';
import { PhoneLink } from '@/components/ui/PhoneLink';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Modal } from '@/components/ui/Modal';
import { Popover } from '@/components/ui/Popover';
import { ClientSummaryPanel } from '@/features/client-module/ui/ClientSummaryPanel';
import { CustomerCardLoader } from '@/features/customers/ui/CustomerCardLoader';
import type { ClientCardTab } from '@/features/client-module/ui/ClientModuleWidget';
import { DealTaskButton } from '@/features/tasker/ui/create/DealTaskButton';
import { TaskThread, ThreadComposer, type MentionTarget } from '@/features/big-deals-kanban/ui/TaskThread';
import { CallsTab } from '@/features/big-deals-kanban/ui/CallsTab';
import { ParticipantsField } from '@/features/big-deals-kanban/ui/ParticipantsField';
import { StageBadge } from '@/features/big-deals-kanban/ui/StageHistory';
import { DealSection } from '@/features/big-deals-kanban/ui/DealSection';
import { TaskBriefSection } from '@/features/big-deals-kanban/ui/TaskBrief';
import { CardNoteField } from '@/features/big-deals-kanban/ui/CardNote';
import { BxLink, Section } from '@/features/big-deals-kanban/ui/TaskDrawerShared';
import { money } from '@/features/big-deals-kanban/ui/format';
import { useBigPeople } from '@/features/big-deals-kanban/ui/usePeople';
import { CallsAndAi, LinksMenu, RelatedChat, RelatedList, RelatedSide, TaskStrip, TaskWindowBody, type TaskPane } from '@/features/big-deals-kanban/ui/TaskWindow';
import type { BigTaskState } from '@/features/big-deals-kanban/engine/types';
import { taskUrl } from '../engine/config';
import { LogistRequestButton } from '@/features/logist-kanban/form/LogistRequestForm';
import type { KanbanCard } from '../engine/board';
import type { TaskNote } from '../engine/taskNotes';
import type { RepeatTaskDetails } from '../engine/taskWindow';
import { TaskDecision, RETURN_MODES, dealStateOf, mskHm, mskYmd, postRepeat, type Mode } from './TaskDecision';
import { TaskCheckPanel, type TaskCheckLabels, type TaskCheckState } from './TaskCheck';
import { ReplyTemplatesList, renderTemplateByName, useReplyTemplates } from './ReplyTemplates';
import { REDIAL_FALLBACK, REDIAL_TEMPLATE, TASK_STATE, dealUrl, noReplyOf } from './taskState';

const MSK = { timeZone: 'Europe/Moscow' } as const;
const fmtDT = (iso: string) => new Date(iso).toLocaleString('ru-RU', { ...MSK, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const fmtDay = (iso: string) => new Date(iso).toLocaleDateString('ru-RU', { ...MSK, day: 'numeric', month: 'short' }).replace(/\.$/, '');
const rub = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const PORTAL = 'https://td.monolit-crm.ru';
const CHECK_LABELS: TaskCheckLabels = { title: 'Проверка звонка по задаче', empty: 'После постановки задачи звонков с расшифровкой нет — проверять нечего.', run: 'Проверить звонок' };
// Кнопки действий — как у больших (TaskDrawerActions): второстепенные — акцентная рамка, первичное — заливка.
const btn = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--color-accent)] bg-[var(--color-accent-soft)] px-3.5 text-[13px] font-medium text-[var(--color-accent)] hover:brightness-95 disabled:opacity-50';
const primary = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-4 text-[13px] font-semibold text-[var(--color-text-inverse)] shadow-sm hover:brightness-110 disabled:opacity-50';

/** Пункт «⋯» — действие карточки доски повторки (скрыть, теги, объединить, брак, ещё задача…). */
export interface DrawerMenuItem { label: string; act: string; danger?: boolean }

export function RepeatTaskDrawer({ card, name, note, canManage, checkState, renderReassign, initialMode, onClose, onChanged, onReschedule, aside, menu = [], onAct, onNoteSaved, stale = false }: {
  card: KanbanCard; name: string; note: TaskNote | null; canManage: boolean;
  /** Карточки задачи больше нет на доске (решение принято, задача передана, фильтры) — окно остаётся открытым для
   *  чтения (собрание 07.12, п. 8: «не хотелось бы, чтобы улетало»), действия по снимку карточки не предлагаем. */
  stale?: boolean;
  /** Проверка звонка по задаче (только РОПу с правом разбора; null — блока нет). */
  checkState: TaskCheckState | null;
  renderReassign?: ((value: string, onChange: (v: string) => void, required?: boolean) => ReactNode) | null;
  initialMode?: Mode;
  onClose: () => void;
  /** Что-то изменилось; decided — по задаче принято решение (карточку можно сразу убрать из «Ждут приёмки»). */
  onChanged: (decided?: boolean) => void;
  /** «Срок» открытой задачи — существующее окно «Перенести срок» доски. */
  onReschedule?: () => void;
  /** Карточка доски, «приклеенная» слева (как у больших, от 1280px). */
  aside?: ReactNode;
  /** «⋯» — действия карточки доски. */
  menu?: DrawerMenuItem[];
  onAct?: (act: string) => void;
  /** Сохранили «Комментарий» к карточке — доске перечитать заметки. */
  onNoteSaved?: () => void;
}) {
  const task = card.task!;
  const qc = useQueryClient();
  const [pane, setPane] = useState<TaskPane>('work');
  const [seg, setSeg] = useState<'chat' | 'task'>(task.state === 'control' ? 'task' : 'chat');
  const [fullClient, setFullClient] = useState<ClientCardTab | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [redial, setRedial] = useState<{ text: string } | null>(null);
  const [redialBusy, setRedialBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [lastSeenAt, setLastSeenAt] = useState<string | null>(null);
  const [decide, setDecide] = useState<Mode | null>(initialMode ?? null);
  const [more, setMore] = useState(false);
  const [inject, setInject] = useState<{ text: string; key: number } | null>(null);
  const [relInject, setRelInject] = useState<{ text: string; key: number } | null>(null);
  // Какая задача открыта во вкладках над чатом: эта или другая задача клиента (по его сделкам, контакту, компании).
  const [active, setActive] = useState<number | 'main'>('main');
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
  const closed = task.state === 'done' || task.state === 'deferred';
  const overdue = !!task.deadlineAt && !closed && Date.parse(task.deadlineAt) < Date.now();
  const phones = d?.contacts.phones ?? [];
  const tplCtx = { clientKey: card.clientKey, managerId: card.managerId };
  const contactId = card.clientType === 'company' ? null : card.clientId;
  const companyId = card.clientType === 'company' ? card.clientId : null;
  const clientUrl = `${PORTAL}/crm/${card.clientType === 'company' ? 'company' : 'contact'}/details/${card.clientId}/`;
  const deal = d?.deal ?? null;
  const related = d?.related ?? [];
  const rel = active === 'main' ? null : related.find(r => r.id === active) ?? null;
  const manage = canManage && (d?.viewer.canManage ?? true) && !stale;
  const refresh = () => { void details.refetch(); void qc.invalidateQueries({ queryKey: ['repeat-kanban-notes'] }); };
  const taskDays = Math.max(0, Math.floor((Date.now() - Date.parse(task.createdAt)) / 86_400_000));

  const roles: Record<string, string> = {};
  const mentions: MentionTarget[] = [];
  const addM = (id: string | null | undefined, nm: string | null | undefined, role: string) => {
    if (!id || !/^\d+$/.test(id)) return;
    roles[id] ??= role;
    if (id !== me && !mentions.some(m => m.id === id)) mentions.push({ id, name: nm ?? d?.people[id] ?? `#${id}`, role });
  };
  addM(respId, task.responsibleName, 'исполнитель');
  addM(deal?.assigned?.id, deal?.assigned?.name, 'по сделке');
  addM(d?.createdById ?? task.createdById, task.createdByName, 'постановщик');
  const emphasize = useMemo(() => (respId ? { [respId]: 'ответ менеджера' } : undefined), [respId]);
  const mainState: BigTaskState = task.state;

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

  // Панель действий — как у больших: одна строка, первичное первым, редкое — в «⋯»; формы — в модалке (на телефоне
  // bottom-sheet). «Перенести в…» у повторки нет: колонки двигаются по данным. Собрание 07.12 (пп. 5–7, «по умолчанию,
  // можно поменять»): «Принять и закрыть» (для отказной — «Принять в брак») и «Вернуть» — в основном ряду (тезис
  // «Закрыть рядом с основными» = «Принять и закрыть»: закрыть задачу без приёмки — новый вид записи, не делаем);
  // «Вернуть» — для любой сделки (у закрытой — откат, слово «Откатить» убрано); «Сменить менеджера» — как «Назначить».
  const returnMode: Mode = dealState === 'open' ? 'return' : 'rollback';
  const acceptMode: Mode | undefined = dealState === 'lost' ? undefined : 'accept';
  const canClose = dealState !== 'won';
  const moreItem = 'flex min-h-11 w-full items-center rounded px-2.5 text-left text-[13px] hover:bg-[var(--color-bg-hover)] sm:min-h-9';
  const actions = (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {manage && control && <button type="button" className={primary} onClick={() => setDecide(acceptMode ?? 'pool')} title="Принять задачу: закрыть, закрыть со сделкой или отложить">Принять</button>}
      {manage && control && canClose && <button type="button" className={btn} onClick={() => setDecide('close')} title={dealState === 'lost' ? 'Задача завершится, заказчик — в «Брак»' : 'Задача завершится, сделка закроется в отказ, заказчик — в «Брак»'}>{dealState === 'lost' ? 'Принять в брак' : 'Принять и закрыть'}</button>}
      {manage && control && <button type="button" className={btn} onClick={() => setDecide(returnMode)}
        title={returnMode === 'return' ? 'Вернуть менеджеру на доработку' : 'Сделка откатится в работу, менеджеру — новая задача'}>На доработку</button>}
      {manage && !closed && renderReassign && <button type="button" className={btn} onClick={() => setDecide('reassign')} title="Эта задача закроется, другому менеджеру — новая задача по заказчику">Сменить менеджера</button>}
      {manage && !closed && !control && onReschedule && <button type="button" className={btn} onClick={onReschedule} title={task.deadlineAt ? `Сейчас: ${fmtDT(task.deadlineAt)}` : 'Срок не задан'}>Срок</button>}
      <DealTaskButton dealId={task.dealId} className={btn} />
      {(menu.length > 0 || (manage && control)) && (
        <Popover open={more} onOpenChange={setMore} align="end" className="w-64 max-w-[calc(100vw-16px)] p-1"
          trigger={<button type="button" className={`${btn} px-2.5`} aria-label="Ещё действия" title="Ещё действия"><MoreHorizontal size={16} /></button>}>
          <div className="flex flex-col">
            {manage && control && <button type="button" className={moreItem} onClick={() => { setMore(false); setDecide('postpone'); }}>Принять и отложить до…</button>}
            {manage && control && noReply && dealState === 'open' && <button type="button" className={moreItem} onClick={() => { setMore(false); void askRedial(); }}>Вернуть: звони, спрашивай</button>}
            {menu.map(m => (
              <button key={m.act} type="button" className={`${moreItem} ${m.danger ? 'text-[var(--color-negative)]' : ''}`} onClick={() => { setMore(false); onAct?.(m.act); }}>{m.label}</button>
            ))}
          </div>
        </Popover>
      )}
      {!manage && !closed && <span className="text-[12.5px] text-[var(--color-text-muted)]">Принять или вернуть задачу может РОП менеджера. Написать — в чате.</span>}
      {manage && !control && !closed && <span className="text-[12px] text-[var(--color-text-muted)]">Принять или вернуть — после того, как менеджер сдаст задачу.</span>}
    </div>
  );

  const customer = (
    <Section title="Заказчик" extra={<BxLink href={clientUrl} title="Клиент в Битриксе">#{card.clientId}</BxLink>}>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-[12.5px] sm:grid-cols-2">
        <div className="sm:col-span-2"><ShipmentsToggle card={card} onAll={() => setFullClient('purchases')} /></div>
        {card.lastDeliveredAt && <div className="sm:col-span-2"><dt className="inline text-[var(--color-text-muted)]">Последняя: </dt><dd className="inline">{fmtDay(card.lastDeliveredAt)}{card.lastDeliveredGroup ? ` · ${card.lastDeliveredGroup}` : ''}</dd></div>}
        {card.offer.length > 0 && <div className="sm:col-span-2"><dt className="inline text-[var(--color-text-muted)]">Предложить: </dt><dd className="inline">{card.offer.map(o => o.group).join(', ')}</dd></div>}
        {card.attempts && (
          <div className="sm:col-span-2"><dt className="inline text-[var(--color-text-muted)]">Попытки дозвона: </dt>
            <dd className="inline">{Math.min(card.attempts.count, 3)}/3{card.attempts.reached ? ' · дозвон' : ''}{card.attempts.contactAt ? ` · после дозвона ${fmtDay(card.attempts.contactAt)} (до дозвона ${Math.min(card.attempts.before?.count ?? 0, 3)}/3)` : card.attempts.returnedAt ? ` · после возврата ${fmtDay(card.attempts.returnedAt)} (до возврата ${Math.min(card.attempts.before?.count ?? 0, 3)}/3)` : ''}</dd>
          </div>
        )}
      </dl>
    </Section>
  );

  const strip = (
    <TaskStrip main={{ label: 'Задача повторки', person: task.responsibleName, url: taskUrl(task.id) }} related={related} active={active}
      onPick={setActive} lastSeenAt={lastSeenAt}
      extra={task.dealId ? <LogistRequestButton dealId={task.dealId} className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-md px-2.5 text-[12px] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)] sm:min-h-9" /> : null} />
  );
  const relUrl = rel ? `/api/repeat-kanban/task/${task.id}/related?rel=${rel.id}` : '';
  const noteCard = { id: task.id, note: d?.note ?? null };

  return (
    <>
      <SlidePanel title={`Задача #${task.id} · ${name}`} onClose={onClose} blockEsc={fullClient !== null || redial !== null || decide !== null} aside={aside}>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col text-[13px] text-[var(--color-text)]">
          {/* Шапка в две строки, как у больших: сумма, клиент, стадия, сделка, статус, срок | клиент, телефон, исполнитель, «Ссылки». */}
          <div className="flex min-w-0 flex-col gap-1.5 border-b border-[var(--color-border)] px-4 py-2.5">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
              {deal && deal.amount > 0 && <span className="text-[17px] font-bold tabular-nums">{money(deal.amount)}</span>}
              <button type="button" onClick={() => setPane('client')} className="min-w-0 truncate text-left font-semibold hover:underline" title="Сводка по клиенту">{name}</button>
              {deal && <StageBadge deal={deal} taskId={task.id} stagesUrl={`/api/repeat-kanban/task/${task.id}/stages`} />}
              <BxLink href={dealUrl(task.dealId)} title="Сделка в Битриксе">Сделка № {task.dealId}</BxLink>
              <span className="rounded px-1.5 py-0.5 text-[12px] font-semibold" style={{ background: TASK_STATE[task.state].bg, color: TASK_STATE[task.state].fg }} title="Статус задачи">{TASK_STATE[task.state].label}</span>
              {task.deadlineAt && (
                <span className={`inline-flex items-center gap-0.5 text-[12.5px] ${overdue ? 'font-semibold text-[var(--color-negative)]' : 'font-medium text-[var(--color-text)]'}`} title="Срок задачи">
                  <Clock size={12} aria-hidden />{overdue ? 'просрочена: ' : 'срок '}{fmtDT(task.deadlineAt)}
                </span>
              )}
              <span className="text-[12.5px] font-medium text-[var(--color-text)]" title={`Задача поставлена ${fmtDT(task.createdAt)}`}>· с {fmtDay(task.createdAt)} · {taskDays} дн.</span>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px] text-[var(--color-text-secondary)]">
              <a href={clientUrl} target="_blank" rel="noreferrer" title="Клиент в Битриксе" className="min-w-0 truncate">Клиент: <b className="font-medium text-[var(--color-accent)]">{d?.contacts.contactName ?? d?.contacts.companyName ?? name} ↗</b></a>
              {/* Телефон крупно (ТЗ 03.12, п. 2): клик — копировать, на таче — позвонить. */}
              {phones[0] ? <PhoneLink phone={phones[0]} size="lg" /> : details.isLoading ? <span className="text-[var(--color-text-muted)]">телефон…</span> : <span className="text-[var(--color-text-muted)]">телефона в сделке нет</span>}
              {phones.length > 1 && <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5 text-[var(--color-text-muted)]">ещё: {phones.slice(1).map(p => <PhoneLink key={p} phone={p} />)}</span>}
              {/* Исполнитель крупно, тем же кеглем, что телефон (собрание 07.12, п. 1: «большие-большие имена менеджеров»). */}
              <span className="inline-flex min-w-0 items-baseline gap-1">Исполнитель: <b className="min-w-0 truncate text-[17px] font-semibold text-[var(--color-text)]">{task.responsibleName ?? 'менеджер'}</b></span>
              {deal?.assigned && deal.assigned.id !== respId && <span className="min-w-0 truncate">По сделке: {deal.assigned.name}</span>}
              <span className="ml-auto"><LinksMenu copyUrl={`/repeat-kanban?task=${task.id}`} links={[
                { href: taskUrl(task.id), label: `Задача № ${task.id} в Битриксе` },
                { href: dealUrl(task.dealId), label: `Сделка № ${task.dealId} в Битриксе` },
              ]} /></span>
            </div>
            {/* «Дело на» по сделке (собрание 07.12, п. 9): дальше 14 дней — жёлтым («а чего на январь?»). */}
            {deal?.nextActivity !== undefined && !deal?.closed && (
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-[12.5px]">
                <span className={farActivity(deal) ? 'rounded bg-[color-mix(in_srgb,var(--color-warning)_20%,transparent)] px-1.5 py-0.5' : ''}>
                  <NextActivityLine deal={deal} />
                  {farActivity(deal) && <span className="ml-1 font-semibold text-[var(--color-warning)]">· дальше 14 дней</span>}
                </span>
              </div>
            )}
            {stale && (
              <div role="status" className="rounded-lg bg-[var(--color-bg-hover)] px-3 py-1.5 text-[12.5px] text-[var(--color-text-secondary)]">
                Карточки этой задачи больше нет на доске — решение принято, задача передана или скрыта фильтрами. Окно открыто для чтения: чат, сделка и ссылки работают, закрыть — крестиком.
              </div>
            )}
            {noReply && (
              <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg bg-[var(--color-negative-soft)] px-3 py-1.5">
                <span className="inline-flex items-center gap-1 text-[13px] font-bold text-[var(--color-negative)]"><AlertTriangle size={14} /> Закрыта без ответа</span>
                <span className="text-[12px] text-[var(--color-text-secondary)]">менеджер сдал задачу, не написав в чат ни слова</span>
                {manage && control && dealState === 'open' && (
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

          <TaskWindowBody pane={pane} onPane={setPane} seg={seg} onSeg={setSeg} strip={strip}
            left={<>
              {rel && (
                <RelatedSide rel={rel} dataUrl={relUrl}
                  buttons={task.dealId ? <LogistRequestButton dealId={task.dealId} className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-md border border-[var(--color-border)] px-3 text-[13px] hover:bg-[var(--color-bg-hover)]" /> : null}
                  onMention={() => { if (rel.responsible) { setRelInject({ text: `[USER=${rel.responsible.id}]${rel.responsible.name}[/USER], `, key: Date.now() }); setSeg('chat'); } }} />
              )}
              {/* Блоки задачи повторки при открытой связанной — скрыты, но смонтированы (черновики не теряются). */}
              <div className={rel ? 'hidden' : 'contents'}>
                {actions}
                {d?.dealCard && deal && (
                  <DealSection deal={d.dealCard} info={deal} clientUrl={clientUrl} hideCreated phoneSlot={d.dealCard.phone ? <PhoneLink phone={d.dealCard.phone} /> : null} />
                )}
                {!d?.dealCard && details.isLoading && <p className="text-[var(--color-text-muted)]">Загружаю сделку и задачу…</p>}
                <TaskBriefSection brief={d?.brief ?? undefined} dealProducts={d?.dealProducts} dealAmount={deal?.amount ?? null}
                  omit={d?.dealCard ? [
                    ...(d.dealCard.address || d.dealCard.pickup ? ['Адрес'] : []),
                    ...(d.dealCard.deliveryAt ? ['Дата поставки'] : []),
                    ...(d.dealCard.purpose ? ['Для каких целей'] : []),
                  ] : []}
                  hideCallCenter={!!d?.dealCard?.comment}
                  loading={details.isLoading} error={details.error ? (details.error as Error).message : null}
                  taskUrl={taskUrl(task.id)} taskId={task.id} dealUrl={dealUrl(task.dealId)} dealId={task.dealId} clientUrl={clientUrl} />
                {customer}
                {d && <CardNoteField card={noteCard} canEdit={d.viewer.canManage} saveUrl={`/api/repeat-kanban/task/${task.id}/note`} onSaved={() => { void details.refetch(); onNoteSaved?.(); }} />}
                {d && (
                  <ParticipantsField taskId={task.id} auditors={d.auditors} me={me} canManage={d.viewer.canManage && !closed}
                    onChanged={() => void details.refetch()}
                    onSave={async auditors => { await postRepeat(card, { action: 'task_auditors', taskId: task.id, dealId: task.dealId, auditors }); return {}; }} />
                )}
              </div>
            </>}
            chat={<>
              {rel && (
                <RelatedChat key={rel.id} rel={rel} dataUrl={relUrl} me={me} lastSeenAt={lastSeenAt} inject={relInject}
                  fileHref={f => (f.id ? `/api/repeat-kanban/task/${task.id}/file/${f.id}?rel=${rel.id}` : null)}
                  onSend={async (text, attachments) => {
                    const j = await postRepeat(card, { action: 'task_comment', taskId: task.id, dealId: task.dealId, relatedTaskId: rel.id, text, attachments });
                    return Array.isArray(j.warnings) ? j.warnings as string[] : undefined;
                  }}
                  className="h-[70dvh] lg:h-auto lg:min-h-0 lg:flex-1" />
              )}
              {/* Чат задачи повторки не размонтируем — недописанное сообщение остаётся. */}
              <div className={rel ? 'hidden' : 'contents'}>
                <section className="flex h-[70dvh] min-h-0 min-w-0 flex-col rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] lg:h-auto lg:min-h-0 lg:flex-1">
                  {details.error && <p className="px-3 pt-2 text-[var(--color-negative)]">{(details.error as Error).message}</p>}
                  <TaskThread messages={chat} viewerId={me} roles={roles} lastSeenAt={lastSeenAt} loading={details.isLoading} emphasize={emphasize} thinDivider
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
                    <ThreadComposer mentions={mentions} people={people} canAddAuditor={!!d?.viewer.canManage} inject={inject}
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
            </>}
            calls={
              <CallsAndAi hasClient contactId={d?.contacts.contactId ?? contactId} companyId={d?.contacts.companyId ?? companyId} mock={false}
                aiCheckLabel="Проверка звонка"
                calls={<CallsTab taskId={task.id} contactId={d?.contacts.contactId ?? contactId} companyId={d?.contacts.companyId ?? companyId}
                  listUrl={`/api/repeat-kanban/task/${task.id}/calls`} transcribeBody={{ repeatTaskId: task.id }} since={task.createdAt} />}
                extra={[{ key: 'tasks', label: `Задачи клиента${related.length ? ` · ${related.length + 1}` : ''}`, node: (
                  <RelatedList main={{ label: `Задача повторки № ${task.id}`, person: task.responsibleName, url: taskUrl(task.id), state: mainState }} related={related}
                    onPick={k => { setActive(k); setPane('work'); setSeg('chat'); }} />
                ) }]}
                aiCheck={checkState ? (
                  <div className="max-w-[800px]"><TaskCheckPanel taskId={task.id} state={checkState} labels={CHECK_LABELS}
                    onAsk={items => { setInject({ text: `По звонку не увидел — ответь, пожалуйста:\n${items.map((x, i) => `${i + 1}. ${x}`).join('\n')}`, key: Date.now() }); setActive('main'); setPane('work'); setSeg('chat'); }} /></div>
                ) : null} />
            }
            client={<ClientSummaryPanel contactId={contactId} companyId={companyId} fallbackName={name} enabled onOpenFull={tab => setFullClient(tab ?? 'overview')} />} />
        </div>
      </SlidePanel>
      {fullClient !== null && (
        <CustomerCardLoader contactId={contactId} companyId={companyId} initialTab={fullClient} zIndex={70} onClose={() => setFullClient(null)} />
      )}
      {/* Решение по задаче (принять / закрыть сделку / отложить / вернуть / откатить) — модалкой, как формы действий больших. */}
      <Modal open={decide !== null} onOpenChange={o => { if (!o) setDecide(null); }} title={`${decide === 'reassign' ? 'Сменить менеджера' : decide && RETURN_MODES.includes(decide) ? 'На доработку' : 'Решение по задаче'} · ${name}`} desktopWidth="sm:max-w-2xl">
        {decide !== null && (
          <TaskDecision key={decide} card={card} note={note} renderReassign={renderReassign} initialMode={decide}
            onDone={i => { setDecide(null); setInfo(i ?? 'Готово — решение ушло в задачу.'); onChanged(true); refresh(); }} />
        )}
      </Modal>
      <ConfirmDialog open={redial !== null} title="Вернуть на доработку: звони, спрашивай?" pending={redialBusy}
        confirmLabel="Вернуть менеджеру" onCancel={() => setRedial(null)} onConfirm={() => void doRedial()}
        description={<div className="flex flex-col gap-2 text-[13px]"><p>Срок — сейчас: задача сразу станет просроченной. В чат задачи от вашего имени уйдёт:</p><p className="whitespace-pre-line rounded-md bg-[var(--color-bg-hover)] px-3 py-2">{redial?.text}</p></div>} />
    </>
  );
}

/** «Дело на» дальше 14 дней от сегодня — сигнал РОПу «зачем так далеко» (собрание 07.12, п. 9). */
function farActivity(deal: RepeatTaskDetails['deal']): boolean {
  const at = deal?.nextActivity?.at;
  return !!at && Date.parse(at) - Date.now() > 14 * 86_400_000;
}

const LTV_OPEN_KEY = 'repeat-ltv-open';
const readOpen = () => { try { return localStorage.getItem(LTV_OPEN_KEY) === '1'; } catch { return false; } };

/** «Отгрузок: N · LTV …» — раскрывается списком отгрузок прямо в блоке «Заказчик» (собрание 07.12, п. 4: «нажимаешь,
 *  раскрывается»). Данные — те же, что у вкладки «Покупки» карточки клиента (useClientHistory), свежие сверху, до 10. */
function ShipmentsToggle({ card, onAll }: { card: KanbanCard; onAll: () => void }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { setOpen(readOpen()); }, []);
  const toggle = () => { const v = !open; setOpen(v); try { localStorage.setItem(LTV_OPEN_KEY, v ? '1' : '0'); } catch { /* приватный режим */ } };
  const qs = card.clientType === 'company' ? `companyId=${card.clientId}` : `contactId=${card.clientId}`;
  const h = useClientHistory(qs, open && card.purchases > 0);
  const list = [...(h.data?.purchases ?? [])].reverse();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <button type="button" onClick={toggle} aria-expanded={open} disabled={card.purchases === 0}
        className="inline-flex min-h-11 min-w-0 items-center gap-1.5 self-start rounded-md text-left hover:text-[var(--color-accent)] disabled:hover:text-inherit sm:min-h-8">
        <span><span className="text-[var(--color-text-muted)]">Отгрузок: </span><b className="font-medium">{card.purchases}</b>
          <span className="text-[var(--color-text-muted)]"> · LTV </span><b className="font-medium">{rub.format(card.sumDelivered)} ₽</b></span>
        {card.purchases > 0 && <ChevronDown size={14} className={`shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />}
      </button>
      {open && (
        <div className="flex min-w-0 flex-col gap-0.5 rounded-md bg-[var(--color-bg-hover)] p-1.5">
          {h.isLoading && <span className="text-[var(--color-text-muted)]">Загружаю отгрузки…</span>}
          {h.error && <span className="text-[var(--color-negative)]">Отгрузки не загрузились</span>}
          {list.slice(0, 10).map(p => (
            <div key={p.dealId} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <span className="shrink-0 tabular-nums">{fmtDay(p.deliveredAt)}</span>
              <span className="min-w-0 flex-1 truncate text-[var(--color-text-secondary)]">{p.groups.map(g => g.name ?? 'Без группы').join(', ') || p.headGroup || '—'}</span>
              <b className="shrink-0 font-medium tabular-nums">{rub.format(p.amount)} ₽</b>
              <BxLink href={dealUrl(p.dealId)} title="Сделка в Битриксе">№ {p.dealId}</BxLink>
            </div>
          ))}
          {list.length > 0 && (
            <button type="button" onClick={onAll} className="inline-flex min-h-11 items-center self-start text-[12px] text-[var(--color-accent)] hover:underline sm:min-h-8">
              {list.length > 10 ? `Все покупки (${list.length}) →` : 'Подробнее во вкладке «Покупки» →'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
