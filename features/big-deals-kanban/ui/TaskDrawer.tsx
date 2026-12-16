'use client';
// Открытая карточка задачи канбана больших чеков (BIG_DEALS_KANBAN_SPEC.md; встреча 11.11, РОП Осипов: «каждый
// день проваливаться в каждую сделку и задачу в Битриксе» — здесь описание, сделка, звонки, чат и действия
// в одном окне). Данные доски — из card; описание, товары сделки и чат — GET /api/big-deals-kanban/task/{id};
// действия — POST /api/big-deals-kanban/action (engine/actions.ts). Modal: на десктопе окно, на телефоне bottom-sheet.
//
// Вкладки (собрание РОПов 18.11, заменили три колонки «всё на одном экране» — «глаза разбегаются»):
// Работа — сделка, товары, ИИ-оценка | действия сверху, чат снизу (телефон — действия и чат первыми);
// Звонки — все разговоры клиента расшифровкой (CallsTab); Задачи по сделке — с их чатом; Клиент — ClientSummaryPanel.
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { TaskWindowShell, useTaskWindowNav } from '@/components/task-window/TaskWindowShell';
import { PhoneLink } from '@/components/ui/PhoneLink';
import { LogistRequestButton } from '@/features/logist-kanban/form/LogistRequestForm';
import type { FormBxTask, RequestDetails } from '@/features/logist-kanban/engine/requests/contract';
import { CustomerCardLoader } from '@/features/customers/ui/CustomerCardLoader';
import { ClientSummaryPanel } from '@/features/client-module/ui/ClientSummaryPanel';
import type { ClientCardTab } from '@/features/client-module/ui/ClientModuleWidget';
import { TaskCheckPanel, useTaskChecks, type TaskCheckLabels } from '@/features/repeat-kanban/ui/TaskCheck';

/** ИИ-оценка по чек-листу большой сделки (промпт bigDealCheckSystem, владелец 18.11). */
const BIG_CHECK_LABELS: TaskCheckLabels = {
  title: 'ИИ-оценка сделки',
  empty: 'По сделке нет звонков с расшифровкой (за 14 дней до задачи и после) — оценивать нечего.',
  run: 'Оценить звонки',
};
import type { BigPerson, BigTaskCard } from '../engine/types';
import type { BigColumnKey } from '../engine/config';
import type { BigTaskDetails } from '../engine/taskDetails';
import { mergeRelated } from '../engine/related';
import { CallsTab } from './CallsTab';
import { StageBadge } from './StageHistory';
import { ColumnChip } from './ColumnChip';
import { BigTaskCardView } from './BigTaskCardView';
import { STATE_META, cardAmount, fmtDT, money } from './format';
import { CallsAndAi, RelatedChat, RelatedSide, TaskStrip, type RelData } from '@/components/task-window/TaskWindow';
import { TaskChat } from './TaskDrawerChat';
import { BxLink, postBigAction } from './TaskDrawerShared';
import { CardNoteField } from './CardNote';
import { TaskBriefSection } from './TaskBrief';
import { NextActivityLine } from './NextActivity';
import { DealSection } from './DealSection';
import { TaskActions } from './TaskDrawerActions';
import { ParticipantsField } from './ParticipantsField';
import { mockClientRef, mockTaskDetails, seedMockClient } from './mockClient';



export function TaskDrawer(props: { card: BigTaskCard; canManage: boolean; managers: BigPerson[]; onClose: () => void; onChanged: (card?: BigTaskCard) => void; mock?: boolean;
  /** Когда смотрящий открывал карточку в прошлый раз — разделитель «новое» в лентах (индикатор «новое», 25.11). */
  lastSeenAt?: string | null;
  /** Колонки проекта задачи (с доски) — список чипа колонки (16.12). */
  columnsOfGroup?: readonly BigColumnKey[] | null;
  /** Звёздочка «в избранное» доски (features/kanban-marks, 16.12). */
  star?: ReactNode;
}) {
  const { card, managers, onClose, onChanged, mock = false, lastSeenAt = null } = props;
  const qc = useQueryClient();
  const [fullClient, setFullClient] = useState<ClientCardTab | null>(null);
  // Телефон и планшет: внутри «Работы» — «Чат | Задача» (Fable 25.11), по умолчанию чат; две колонки — от 1024px.
  const nav = useTaskWindowNav('chat');
  const { setPane, setSeg } = nav;
  const [inject, setInject] = useState<{ text: string; key: number } | null>(null);
  const details = useQuery<BigTaskDetails>({
    queryKey: ['big-deals-task', card.id, mock ? 'mock' : ''],
    queryFn: async () => {
      if (mock) return mockTaskDetails(card);
      const r = await fetch(`/api/big-deals-kanban/task/${card.id}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return j as BigTaskDetails;
    },
    staleTime: 30_000,
  });
  // Право управлять ЭТОЙ задачей — от сервера (visibility.ts); пока грузится — роль с доски.
  const canManage = props.canManage && (details.data?.viewer?.canManage ?? true);
  const checks = useTaskChecks([card.id], canManage && !mock);
  const changed = (c?: BigTaskCard) => { void details.refetch(); onChanged(c); };
  const st = STATE_META[card.state];
  const amount = cardAmount(card);
  const d = details.data;
  const deal = card.deal;
  const ref = mock ? mockClientRef(card) : { contactId: deal?.contactId ?? null, companyId: deal?.companyId ?? null };
  useMemo(() => { if (mock) seedMockClient(qc, card); }, [mock, qc, card]);
  const hasClient = !!(ref.contactId || ref.companyId);
  const askItems = (items: string[]) => {
    setInject({ text: `По звонкам не увидел — ответь, пожалуйста:\n${items.map((x, i) => `${i + 1}. ${x}`).join('\n')}`, key: Date.now() });
    setSeg('chat');
  };
  const overdue = !!card.deadlineAt && card.state !== 'done' && Date.parse(card.deadlineAt) < Date.now();
  // Какая задача открыта во вкладках справа (владелец 25.11: «справа всегда чат, сверху вкладки как в браузере:
  // задача БЧ / другие связанные»; слева — инфа и действия ЭТОЙ задачи).
  const [active, setActive] = useState<number | 'main'>('main');
  // Задачи по сделке: с доски (индекс — изменённые за 14 дней) + живой список окна (все задачи сделки, 15.12) — свежие сверху.
  const related = useMemo(() => mergeRelated(card.related, d?.related), [card.related, d?.related]);
  const rel = active === 'main' ? null : related.find(r => r.id === active) ?? null;
  const [relInject, setRelInject] = useState<{ text: string; key: number } | null>(null);
  // «Отправить логисту» создал задачу в Битриксе (16.12) — открыть её вкладку, как только она придёт в список задач сделки.
  const [pendingRel, setPendingRel] = useState<number | null>(null);
  useEffect(() => {
    if (pendingRel && related.some(r => r.id === pendingRel)) { setActive(pendingRel); setPendingRel(null); }
  }, [pendingRel, related]);
  const onLogistSent = (r: RequestDetails, t?: FormBxTask) => {
    if (!t?.taskId) return;
    if (mock) {
      qc.setQueryData<BigTaskDetails>(['big-deals-task', card.id, 'mock'], old => old ? { ...old, related: [{
        id: t.taskId!, title: `${card.productGroup ?? 'Газобетон'} | запрос логисту №${r.id}`, groupName: r.queue?.name ?? 'Логистика',
        state: r.logist ? 'pending' : 'unread', responsible: r.logist ? { id: r.logist.bitrixId ?? '', name: r.logist.name ?? '' } : null,
        changedAt: new Date().toISOString(), url: '#',
      }, ...(old.related ?? [])] } : old);
    } else {
      void details.refetch();
    }
    setPendingRel(t.taskId);
  };
  const me = d?.viewer?.id ?? null;
  const portal = (() => { try { return new URL(card.url).origin; } catch { return null; } })();
  const clientUrl = portal && deal ? (deal.companyId ? `${portal}/crm/company/details/${deal.companyId}/` : deal.contactId ? `${portal}/crm/contact/details/${deal.contactId}/` : null) : null;

  const strip = (
    <TaskStrip main={{ label: 'Задача БЧ', person: card.responsible.name, url: card.url }} related={related} active={active} onPick={setActive} lastSeenAt={lastSeenAt}
      extra={card.deal ? <LogistRequestButton dealId={card.deal.id} mock={mock} onDone={onLogistSent} className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-md px-2.5 text-[12px] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)] sm:min-h-9" /> : null} />
  );
  const relUrl = rel ? `/api/big-deals-kanban/task/${card.id}/related?rel=${rel.id}` : '';
  const relMock = mock ? MOCK_REL : undefined;
  const relBtn = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-md border border-[var(--color-border)] px-3 text-[13px] hover:bg-[var(--color-bg-hover)]';

  return (
    <>
    {/* Слайд справа с приклеенной карточкой доски слева (владелец 25.11: «слайдом с приклеенной карточкой, как в
        повторных; хоть на 80% экрана»). Полная карточка клиента открывается поверх (z выше), слайд не прячется.
        Шапка в две строки — общая (TaskWindowShell): что и на сколько, стадия, статус, срок | клиент, телефон,
        исполнитель крупно, «Ссылки». */}
    <TaskWindowShell panelTitle={card.title} onClose={onClose} blockEsc={fullClient !== null} aside={<BigTaskCardView card={card} onOpen={() => {}} />}
      nav={nav} track={{ section: 'big', id: card.id, title: card.title }} star={props.star}
      amount={amount != null ? money(amount) : null}
      heading={card.productGroup && <span className="min-w-0 truncate font-semibold">{card.productGroup}</span>}
      badges={<>
        {/* Колонка канбана чипом со списком (собрание 14.12) — вместо «⋯ → Перенести в колонку…». */}
        <ColumnChip card={card} canMove={canManage} mock={mock} onChanged={changed} allowed={props.columnsOfGroup} />
        {deal && <StageBadge deal={deal} taskId={card.id} mock={mock} onChanged={changed} />}
        {deal && <BxLink href={deal.url} title="Сделка в Битриксе">Сделка № {deal.id}</BxLink>}
        <span className={`rounded px-1.5 py-0.5 text-[12px] font-medium ${st.cls}`} title={`Статус задачи · проект ${card.groupShort} · колонка «${card.stageTitle}»`}>{st.label}</span>
      </>}
      deadline={card.deadlineAt ? { text: fmtDT(card.deadlineAt), overdue } : null}
      meta={<>
        <span className={`text-[12px] ${card.stuck ? 'font-semibold text-[var(--color-negative)]' : 'text-[var(--color-text-muted)]'}`} title={`Колонка «${card.stageTitle}»`}>· {card.daysInColumn} дн. в колонке</span>
        {/* «Дело на» (Попов 07.12): на когда менеджер поставил ближайшее дело по сделке. */}
        <NextActivityLine deal={deal} className="text-[12px]" />
      </>}
      clientLine={<>
        {card.client && (clientUrl
          ? <a href={clientUrl} target="_blank" rel="noreferrer" title="Клиент в Битриксе" className="min-w-0 truncate">Клиент: <b className="font-medium text-[var(--color-accent)]">{card.client} ↗</b></a>
          : <span className="min-w-0 truncate">Клиент: <b className="font-medium text-[var(--color-text)]">{card.client}</b></span>)}
        {d?.phone && <PhoneLink phone={d.phone} />}
      </>}
      executor={{ name: card.responsible.name }}
      people={deal?.assigned && deal.assigned.id !== card.responsible.id ? <span className="min-w-0 truncate">По сделке: {deal.assigned.name}</span> : null}
      links={{ copyUrl: `/big-deals-kanban?task=${card.id}`, links: [
        { href: card.url, label: `Задача № ${card.id} в Битриксе` },
        ...(card.deal ? [{ href: card.deal.url, label: `Сделка № ${card.deal.id} в Битриксе` }] : []),
      ] }}
      /* Действия задачи БЧ при открытой связанной — скрыты, но смонтированы: черновик формы не теряется (ТЗ 26.11). */
      actions={canManage ? <TaskActions card={card} managers={managers} onChanged={changed} questions={d?.questions} mock={mock} /> : null}
      hideActions={!!rel}
      strip={strip}
          left={<>
            {rel && (
              <RelatedSide rel={rel} dataUrl={relUrl} mockData={relMock}
                buttons={card.deal ? <LogistRequestButton dealId={card.deal.id} mock={mock} className={relBtn} /> : null}
                onMention={() => { if (rel.responsible) { setRelInject({ text: `[USER=${rel.responsible.id}]${rel.responsible.name}[/USER], `, key: Date.now() }); setSeg('chat'); } }} />
            )}
            <div className={rel ? 'hidden' : 'contents'}>
              {d?.dealCard && deal && (
                <DealSection deal={d.dealCard} info={deal} clientUrl={clientUrl} phoneSlot={d.dealCard.phone ? <PhoneLink phone={d.dealCard.phone} /> : null} />
              )}
              <TaskBriefSection brief={d?.brief} dealProducts={d?.dealProducts} dealAmount={deal?.amount ?? null}
                omit={d?.dealCard ? [
                  ...(d.dealCard.address || d.dealCard.pickup ? ['Адрес'] : []),
                  ...(d.dealCard.deliveryAt ? ['Дата поставки'] : []),
                  ...(d.dealCard.purpose ? ['Для каких целей'] : []),
                ] : []}
                hideCallCenter={!!d?.dealCard?.comment}
                loading={details.isLoading} error={details.error ? (details.error as Error).message : null}
                taskUrl={card.url} taskId={card.id} dealUrl={deal?.url ?? null} dealId={deal?.id ?? null} clientUrl={clientUrl} />
            </div>
            <CardNoteField card={card} canEdit={canManage} onSaved={c => onChanged(c)} mock={mock} />
            {!rel && d && <ParticipantsField taskId={card.id} auditors={d.auditors ?? card.auditors} me={me} canManage={canManage && card.state !== 'done'} onChanged={changed} />}
          </>}
          chat={<>
            {rel && (
              <RelatedChat key={rel.id} rel={rel} dataUrl={relUrl} mockData={relMock} me={me} lastSeenAt={lastSeenAt} inject={relInject}
                fileHref={mock ? undefined : f => (f.id ? `/api/big-deals-kanban/task/${card.id}/file/${f.id}?rel=${rel.id}` : null)}
                onSend={async (text, attachments) => {
                  if (mock) return 'mock';
                  const r = await postBigAction({ type: 'related_comment', taskId: card.id, relatedTaskId: rel.id, text, attachments });
                  return r.warnings;
                }}
                onEdit={mock ? undefined : async (messageId, text) => { await postBigAction({ type: 'edit_comment', taskId: card.id, relatedTaskId: rel.id, messageId, text }); }}
                className="h-[70dvh] lg:h-auto lg:min-h-0 lg:flex-1" />
            )}
            {/* Чат задачи БЧ тоже не размонтируем — недописанное сообщение остаётся. */}
            <div className={rel ? 'hidden' : 'contents'}>
              <TaskChat card={card} messages={d?.chat ?? null} loading={details.isLoading} onSent={changed} questions={d?.questions}
                rop={d?.rop ?? null} inject={inject} me={me} lastSeenAt={lastSeenAt} mock={mock} title={null}
                participants={d ? [d.responsibleId, d.creatorId, ...(d.auditors ?? []), ...(d.accomplices ?? [])].filter((x): x is string => !!x) : undefined}
                canManage={canManage && card.state !== 'done'}
                className="h-[70dvh] lg:h-auto lg:min-h-0 lg:flex-1" />
            </div>
          </>}
          callsPane={
            <CallsAndAi hasClient={hasClient} contactId={ref.contactId} companyId={ref.companyId} mock={mock}
              calls={<CallsTab taskId={card.id} contactId={ref.contactId} companyId={ref.companyId} mock={mock} />}
              aiCheck={canManage && !mock ? (
                <TaskCheckPanel taskId={card.id} state={checks.data?.[String(card.id)]} labels={BIG_CHECK_LABELS} onAsk={items => { askItems(items); setActive('main'); setPane('work'); }} failed={checks.isError} onRetry={() => void checks.refetch()} />
              ) : null} />
          }
          clientPane={deal || hasClient ? (
            <ClientSummaryPanel contactId={ref.companyId ? null : ref.contactId} companyId={ref.companyId}
              fallbackName={card.client ?? null} enabled
              onOpenFull={hasClient ? tab => setFullClient(tab ?? 'overview') : undefined} />
          ) : (
            <p className="text-[var(--color-text-muted)]">{card.client ? `${card.client} — ` : ''}сделки нет, карточку клиента не открыть.</p>
          )} />
    {fullClient !== null && hasClient && (
      <CustomerCardLoader contactId={ref.contactId} companyId={ref.companyId} initialTab={fullClient} zIndex={70} onClose={() => setFullClient(null)} />
    )}
    </>
  );
}

const MOCK_REL_DESC = '[B]Менеджер:[/B] Игорь Гаврилов\n[B]Форма оплаты:[/B] Нал\n\n[B]Продукция из товаров:[/B]\n[TABLE][TR][TD][B]Товар[/B][/TD][TD][B]Кол-во[/B][/TD][TD][B]Наша цена[/B][/TD][TD][B]Цена конкурента[/B][/TD][/TR][TR][TD]Газобетон СК D400[/TD][TD]58.5 м3[/TD][TD]5100 руб[/TD][TD]4900 руб[/TD][/TR][/TABLE]\n\n[B]Комментарий:[/B] есть дешевле. 1 сорт';
const MOCK_REL: RelData = { chat: [{ id: 1, authorId: '7', author: 'Логист', at: new Date(Date.now() - 3600_000).toISOString(), text: 'Доставка 2 машинами, 48 000 ₽. Транзит дешевле на 6 000. Цены: https://docs.google.com/spreadsheets/d/1ZCvUIK1avLn4LhfBa/edit', system: false }], description: '', descriptionBb: MOCK_REL_DESC };
