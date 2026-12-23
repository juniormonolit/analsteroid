'use client';
// Окно задачи-запроса логисту v2 (спека LOGIST_REQUESTS_SPEC.md, «v2 (04.12)») — ОДНО для всех: доска логиста
// (/logist-kanban), вкладка «Запросы» сделки (/bx/deal-requests) и «Запросы логистам» в ЛК. Что можно сделать, решает
// сервер (task.can, движок engine/tasks/mapper.ts canOf) — здесь только кнопки по can.
//
// С 10.12 (владелец: «карточка запроса должна открываться как в других канбанах на всю страницу. Чаты справа, инфа
// слева») — общее полноэкранное окно components/task-window, как у повторки, больших чеков и Задачника:
//  • шапка TaskWindowShell: «← Предыдущая» / «Недавние» (если раздел передал navSection), товарная группа · объём,
//    статус, цикл, сделка ↗, срок | заказчик, логист крупно (исполнитель), менеджер, проект, «Ссылки»;
//  • ряд действий ActionBar строго по can: взять, ответить результатом, вопрос менеджеру, принять, вернуть,
//    переназначить; формы — Modal;
//  • слева логисту (встреча 23.12, Осипов: «у нас есть товар, снизу комментарий, больше ничего не надо») — «Продукция из
//    товаров» со сравнением с ценой конкурента, комментарий менеджера, условия (населённый пункт, цели, оплата), слот
//    «Поставщики и закупки» (SuppliersSlot — только логисту), прочие таблицы, результаты, «Описание целиком». Блоков
//    «Сделка», «Запрос», «Циклы» у логиста нет: ссылки на задачу и сделку, срок и цикл — в шапке;
//    менеджеру — сделка и запрос сверху (аудит 19.12, п. 2.4); справа — чат задачи (TaskChatPane) с метками «Результат»;
//  • над полем ответа — режим «Сообщение / Вопрос менеджеру / Ответить результатом» и шаблоны логистов (TemplatePicker);
//    результат — с подтверждением «задача будет завершена». 409 no_token — плашка «откройте Монолитику из Битрикса»;
//    504 unsure — карточка перечитывается; noop / warnings — плашкой под шапкой.
// До 1024px (телефон, планшет, узкая вкладка сделки в iframe Битрикса) — «Чат | Задача» переключателем (общий
// TaskWindowBody), по умолчанию чат; «Ответить результатом» / «Вопрос менеджеру» в ряду действий сами переключают на чат.
import { useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ExternalLink, Info, RotateCcw, X } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { SearchSelect } from '@/components/ui/SearchSelect';
import { useAppMode } from '@/lib/hooks/useAppMode';
import type { BigChatMessage } from '@/features/big-deals-kanban/engine/taskDetails';
import type { MentionTarget } from '@/components/task-window/TaskThread';
import { TaskChatPane } from '@/components/task-window/TaskChatPane';
import { ActionBar, primaryBtn, type ActionItem } from '@/components/task-window/ActionBar';
import { TaskWindowShell, useTaskWindowNav } from '@/components/task-window/TaskWindowShell';
import { BxLink, Section } from '@/components/task-window/Section';
import { TASK_SECTIONS, type TaskSection } from '@/components/task-window/recent';
import type {
  LogistActionResponse, LogistPerson, LogistTask, LogistTaskAction, LogistTaskDetailsResponse,
} from '../../engine/tasks/contract';
import { TemplatePicker } from '../templates/TemplatePicker';
import { LogistV2Error, UPLOAD_URL, V2, postTaskAction, qk, useRefreshLogist, v2Fetch } from './api';
import { SECTION_LABEL, colTone, fmtDT, fmtDate, headline, money, overdueOf, portalOf, statusChip, templateContext } from './format';
import { REQUEST_KIND_LABEL } from '../../engine/tasks/contract';
import { SuppliersSlot } from './SuppliersSlot';
import { AnswerForm, answerKey } from './AnswerForm';
import type { AnswerStatusResponse } from '../../engine/answer/contract';
import { competitorSummary, logistBrief, parseMoney, type CompetitorEdit, type DescProductRow, type DescTable } from '../../engine/tasks/description';

type Mode = 'message' | 'ask' | 'answer';
type Notice = { tone: 'ok' | 'info' | 'warn' | 'error'; text: string } | null;

const MODE_LABEL: Record<Mode, string> = { message: 'Сообщение', ask: 'Вопрос менеджеру', answer: 'Ответить результатом' };
const MODE_HINT: Record<Mode, string> = {
  message: 'Обычное сообщение в чат задачи от вашего имени — статус задачи не меняется.',
  ask: 'Вопрос менеджеру: задача остаётся у вас в работе, статус и срок не меняются. Менеджер увидит вопрос в чате.',
  answer: 'Ответ уйдёт в чат задачи, будет помечен результатом, и задача завершится — менеджер примет её или вернёт.',
};
const MODE_PLACEHOLDER: Record<Mode, string> = {
  message: 'Сообщение в чат задачи — от вашего имени. @ — отметить',
  ask: 'Что уточнить у менеджера — уйдёт в чат задачи',
  answer: 'Ответ менеджеру: цена, срок, условия — станет результатом задачи',
};

// Кнопки форм — общие (components/task-window/ActionBar): первичное — заливка, остальное — акцентная рамка.
const BTN_PRIMARY = primaryBtn;
const BTN_GHOST = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 text-[13px] font-medium text-[var(--color-text)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50';
const NOTICE_CLS: Record<NonNullable<Notice>['tone'], string> = {
  ok: 'border-[var(--color-positive)] text-[var(--color-positive)]',
  info: 'border-[var(--color-border)] text-[var(--color-text-secondary)]',
  warn: 'border-[var(--color-warning)] text-[var(--color-warning)]',
  error: 'border-[var(--color-negative)] text-[var(--color-negative)] bg-[var(--color-negative-soft)]',
};

export function LogistTaskDrawer({ taskId, hint = null, logists = [], navSection = null, onClose, onChanged }: {
  taskId: number;
  /** Задача с доски/списка — шапка видна сразу, пока грузится карточка. */
  hint?: LogistTask | null;
  /** Логисты для «Переназначить» (варианты фильтра доски). Пусто — пункта нет. */
  logists?: LogistPerson[];
  /** Раздел для «← Предыдущая» / «Недавние» и ссылки на окно: доска — 'logist', ЛК — 'logist-my'. null — без них
   *  (вкладка сделки в iframe Битрикса: уводить узкую вкладку сделки на другие разделы незачем). */
  navSection?: Extract<TaskSection, 'logist' | 'logist-my'> | null;
  onClose: () => void;
  onChanged?: (task: LogistTask | null) => void;
}) {
  const refreshAll = useRefreshLogist();
  const details = useQuery<LogistTaskDetailsResponse, LogistV2Error>({
    queryKey: qk.task(taskId),
    queryFn: () => v2Fetch<LogistTaskDetailsResponse>(`${V2}/task/${taskId}`),
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    retry: (n, e) => n < 1 && !(e instanceof LogistV2Error && [403, 404].includes(e.status)),
  });
  const d = details.data;
  const task = d?.task ?? hint;
  const me = d?.viewer.bitrixId ?? null;

  // Ждёт приёмки у постановщика — сразу «Задача» (кнопки «Принять / Вернуть» и результаты слева), иначе чат.
  const nav = useTaskWindowNav(hint?.can.accept ? 'task' : 'chat');
  const [notice, setNotice] = useState<Notice>(null);
  const [noToken, setNoToken] = useState(false);
  const [dialog, setDialog] = useState<null | 'accept' | 'return' | 'reassign' | 'competitor'>(null);
  const [busy, setBusy] = useState(false);
  const [modeRaw, setMode] = useState<Mode>('message');
  const [confirmOpen, setConfirmOpen] = useState(false);
  // Подтверждение ответа-результата: отправка ждёт решения в окне.
  const confirmRes = useRef<((ok: boolean) => void) | null>(null);
  const settle = (ok: boolean) => { confirmRes.current?.(ok); confirmRes.current = null; setConfirmOpen(false); };

  // «Ответить на запрос» (17.12, по инструкции коллег): наша форма при LOGIST_ANSWER_FORM, иначе — задача в Битриксе,
  // где стоит кнопка коллег. Только логисту / руководителю снабжения, только у запросов со сделкой (права — на сервере).
  const answerAllowed = !!d && (d.viewer.isLogist || d.viewer.isLogistLead) && (task?.section ?? 'request') === 'request' && !!task?.deal;
  const answerStatus = useQuery<AnswerStatusResponse, LogistV2Error>({
    queryKey: answerKey(taskId, 'status'), queryFn: () => v2Fetch<AnswerStatusResponse>(`${V2}/task/${taskId}/answer/status`),
    enabled: answerAllowed, staleTime: 5 * 60_000, retry: false,
  });
  const [answerOpen, setAnswerOpen] = useState(false);

  const after = (r: LogistActionResponse, okText: string) => {
    setNoToken(false);
    if (r.noop) setNotice({ tone: 'info', text: `Ничего не изменили: ${r.noop}. Карточка обновлена.` });
    else if (r.warnings?.length) setNotice({ tone: 'warn', text: `${okText} ${r.warnings.join(' ')}` });
    else setNotice({ tone: 'ok', text: okText });
    refreshAll();
    onChanged?.(r.task);
  };
  const fail = (e: unknown): string => {
    if (e instanceof LogistV2Error) {
      if (e.code === 'no_token') { setNoToken(true); return 'Не отправлено — нужен вход через Битрикс (см. выше).'; }
      if (e.code === 'unsure') refreshAll();
      return e.message;
    }
    return e instanceof Error ? e.message : String(e);
  };
  const run = async (action: LogistTaskAction, okText: string): Promise<boolean> => {
    setBusy(true); setNotice(null);
    try { after(await postTaskAction(taskId, action), okText); return true; }
    catch (e) { setNotice({ tone: 'error', text: fail(e) }); return false; }
    finally { setBusy(false); }
  };

  // Колонки «Свои / Дебиторка / Курьеры / Коррекция» (17.12) — не запросы: без сделки-товаров, поставщиков и циклов.
  const isReq = (task?.section ?? 'request') === 'request';
  // Без товарной группы: она тут же крупно в шапке (heading) — на телефоне заголовок шёл дважды подряд (аудит 19.12, п. 2.2).
  const panelTitle = task ? `${isReq ? 'Запрос логисту' : `${SECTION_LABEL[task.section]} · задача`} № ${task.id}` : `Задача № ${taskId}`;

  if (!task) {
    // Нет ни подсказки с доски, ни ответа сервера (прямая ссылка, задача не видна) — то же окно, без шапки.
    return (
      <TaskWindowShell panelTitle={panelTitle} onClose={onClose} nav={nav}
        left={<p className="text-[var(--color-text-muted)]">Задача откроется, когда загрузится.</p>}
        chat={(
          <div className="p-1 text-sm">
            {details.error
              ? <p className="text-[var(--color-negative)]">{details.error.status === 403 ? 'Эта задача вам не видна.' : details.error.status === 404 ? 'Задача не найдена — возможно, её удалили в Битриксе.' : details.error.message}</p>
              : <p className="text-[var(--color-text-muted)]">Загружаю задачу из Битрикса…</p>}
          </div>
        )} />
    );
  }

  const t = task;
  const c = t.can;
  const modes: Mode[] = ['message', ...(c.ask ? ['ask' as const] : []), ...(c.answer ? ['answer' as const] : [])];
  const mode: Mode = modes.includes(modeRaw) ? modeRaw : 'message';
  const toChat = (m: Mode) => { setMode(m); nav.setPane('work'); nav.setSeg('chat'); };
  // Колонка «Цена конкурента» есть в таблице товаров описания (у задач, поставленных руками, её нет).
  const canPrice = !!d?.products.some(p => p.kind === 'product') && !!d?.fields.some(f => f.table?.head.some(h => /конкурент/i.test(h)));
  const canReassign = c.reassign && logists.some(l => l.id !== t.logist?.id);
  const closed = t.bxStatus === 5 || t.bxStatus === 7;
  const days = Math.max(0, Math.floor((Date.now() - Date.parse(t.createdAt)) / 86_400_000));
  const st = statusChip(t.bxStatus);
  // Сумма в шапке подписана (аудит 19.12, п. 2.6): сумма товаров запроса, а если её нет — сумма сделки с пометкой.
  const headSum = t.goodsSum != null ? { label: 'товары', value: money(t.goodsSum), hint: 'Сумма товаров запроса' }
    : t.deal?.amount ? { label: 'сделка', value: money(t.deal.amount), hint: 'Сумма сделки (у запроса нет таблицы товаров)' } : null;

  // Ряд действий: первичное — то, чего от смотрящего ждут сейчас (менеджеру — принять, логисту — взять / ответить).
  const actionItems: ActionItem[] = [
    { key: 'accept', label: <><CheckCircle2 size={15} aria-hidden /> Принять ответ</>, primary: true, hidden: !c.accept,
      onClick: () => setDialog('accept'), title: 'Ответ устраивает — задача закроется' },
    { key: 'return', label: 'Вернуть на доработку', hidden: !c.return, onClick: () => setDialog('return'),
      title: 'Ответ не подходит — задача вернётся логисту, начнётся новый цикл' },
    { key: 'take', label: t.logist ? 'Взять себе' : 'Взять в работу', primary: !t.logist && !c.accept, hidden: !c.take,
      onClick: () => void run({ type: 'take' }, 'Задача ваша и в работе.'),
      title: t.logist ? `Сейчас на: ${t.logist.name}. Задача перейдёт на вас` : 'Стать исполнителем и начать работу' },
    { key: 'answer', label: <><CheckCircle2 size={15} aria-hidden /> Ответить результатом</>, primary: !c.take && !c.accept, hidden: !c.answer,
      onClick: () => toChat('answer'), title: 'Ответ уйдёт в чат результатом, задача завершится — менеджер примет или вернёт' },
    { key: 'ask', label: isReq ? 'Вопрос менеджеру' : 'Вопрос постановщику', hidden: !c.ask, onClick: () => toChat('ask'),
      title: `Уточнить у ${isReq ? 'менеджера' : 'постановщика'} в чате — статус и срок не меняются` },
    { key: 'bx-answer', label: 'Ответить на запрос', hidden: !answerAllowed || closed,
      onClick: () => {
        if (answerStatus.data?.formEnabled) { setAnswerOpen(true); return; }
        const portal = portalOf(t.url);
        const who = t.logist?.id ?? me;
        window.open(portal && who ? `${portal}/company/personal/user/${who}/tasks/task/view/${t.id}/` : t.url, '_blank', 'noopener');
      },
      title: answerStatus.data?.formEnabled ? 'Цены по позициям → комментарий в задачу и сделку, товары сделки, дело менеджеру, база ответов'
        : 'Откроет задачу в Битриксе — там кнопка «Ответить на запрос» сервиса ответов' },
    { key: 'competitor', label: 'Цена конкурента', hidden: !c.competitor || !canPrice, onClick: () => setDialog('competitor'),
      title: 'Вписать или изменить цену конкурента по позициям — логист увидит сравнение' },
    { key: 'reassign', label: 'Переназначить', hidden: !canReassign, onClick: () => setDialog('reassign'),
      title: t.logist ? `Сейчас: ${t.logist.name}. Выбрать другого логиста` : 'Назначить логиста' },
  ];
  const nothing = !actionItems.some(a => !a.hidden);
  const actions = (
    <ActionBar actions={actionItems} busy={busy}
      note={<>
        {busy && <span className="text-[12px] text-[var(--color-text-muted)]">Отправляю в Битрикс…</span>}
        {!busy && nothing && !closed && <span className="text-[12.5px] text-[var(--color-text-muted)]">Действий по задаче для вас нет — написать можно в чате.</span>}
        {!busy && nothing && closed && <span className="text-[12.5px] text-[var(--color-text-muted)]">Задача закрыта — переписка и результаты остаются для чтения.</span>}
      </>} />
  );

  const links = [{ href: t.url, label: `Задача № ${t.id} в Битриксе` }, ...(t.deal ? [{ href: t.deal.url, label: `Сделка № ${t.deal.id} в Битриксе` }] : [])];
  const copyUrl = `${TASK_SECTIONS[navSection ?? 'logist'].path}?task=${t.id}`;

  return (
    <>
      <TaskWindowShell panelTitle={panelTitle} onClose={onClose} blockEsc={dialog !== null || confirmOpen || answerOpen}
        nav={nav} track={navSection ? { section: navSection, id: t.id, title: headline(t) } : null}
        amount={null}
        heading={<>
          {headSum && (
            <span className="inline-flex items-baseline gap-1 whitespace-nowrap" title={headSum.hint}>
              <span className="text-[11.5px] text-[var(--color-text-muted)]">{headSum.label}</span>
              <span className="text-[17px] font-bold tabular-nums">{headSum.value}</span>
            </span>
          )}
          <span className="min-w-0 break-words text-[15px] font-semibold">{headline(t)}</span>
        </>}
        badges={<>
          {t.title.pickup && <span className="rounded bg-[var(--color-bg-hover)] px-1.5 py-0.5 text-[11.5px] font-medium" title="«Париж» в адресе — самовывоз">самовывоз</span>}
          {/* Статус — словом и цветом колонки доски (аудит 19.12, п. 1.4). */}
          <span className="rounded px-1.5 py-0.5 text-[12px] font-semibold" title={st.hint}
            style={{ color: st.tone, background: `color-mix(in srgb, ${st.tone} 14%, transparent)` }}>{st.text}</span>
          {t.waitingManager && <span className="rounded bg-[var(--color-accent-soft)] px-1.5 py-0.5 text-[12px] font-medium text-[var(--color-accent)]" title="Логист спросил в чате — ждёт ответа менеджера">вопрос менеджеру</span>}
          {t.cycles.n > 1 && (
            <span className="inline-flex items-center gap-0.5 text-[12px] font-medium text-[var(--color-negative)]" title="Цикл = 1 + возвраты на доработку">
              <RotateCcw size={12} aria-hidden />цикл {t.cycles.n}
            </span>
          )}
{/* На телефоне задача ↗ и сделка ↗ — в «Ссылках»: шапка короче. */}
          <span className="hidden sm:contents"><BxLink href={t.url} title="Задача в Битриксе">Задача № {t.id}</BxLink></span>
          {t.deal && <span className="hidden sm:contents"><BxLink href={t.deal.url} title="Сделка в Битриксе">Сделка № {t.deal.id}</BxLink></span>}
        </>}
        deadline={t.deadlineAt && !closed ? { text: fmtDT(t.deadlineAt), overdue: t.overdue } : null}
        // На телефоне не показываем: дата постановки — в блоке «Запрос», шапка на строку короче (аудит 19.12, п. 2.2).
        meta={<span className="hidden text-[12.5px] font-medium text-[var(--color-text)] sm:inline" title={`Задача поставлена ${fmtDT(t.createdAt)}`}>
          · поставлена {fmtDate(t.createdAt).slice(0, 5)}{closed ? '' : ` · в работе ${days} дн.`}
        </span>}
        clientLine={isReq || t.client ? <span className="min-w-0 truncate">Заказчик: <b className="font-medium text-[var(--color-text)]">{t.client ?? t.deal?.title ?? '—'}</b></span> : null}
        executor={isReq ? { name: t.logist?.name ?? 'логист не назначен', role: 'логист' } : { name: t.logist?.name ?? 'не назначен', role: null }}
        people={<>
          <span className="min-w-0 truncate">{isReq ? 'Менеджер' : 'Постановщик'}: <b className="font-medium text-[var(--color-text)]">{t.manager?.name ?? '—'}</b></span>
          {/* Проект — в блоке «Запрос»; на телефоне в шапке не повторяем. */}
          <span className="hidden min-w-0 truncate sm:inline">{t.project.name}{t.project.region ? ` · ${t.project.region}` : ''}</span>
        </>}
        links={{ copyUrl, links }}
        banner={(noToken || notice || (details.error && d)) ? (
          <div className="flex min-w-0 flex-col gap-1.5">
            {noToken && <NoTokenBanner taskUrl={t.url} onHide={() => setNoToken(false)} />}
            {notice && (
              <div role={notice.tone === 'error' ? 'alert' : 'status'} className={`flex min-w-0 items-start gap-2 rounded-lg border px-3 py-2 text-[12.5px] ${NOTICE_CLS[notice.tone]}`}>
                <span className="min-w-0 flex-1 break-words">{notice.text}</span>
                <button type="button" onClick={() => setNotice(null)} aria-label="Скрыть" className="tap-target shrink-0 rounded p-0.5 hover:bg-[var(--color-bg-hover)]"><X size={14} /></button>
              </div>
            )}
            {details.error && d && <p className="text-[12px] text-[var(--color-warning)]">Не удалось обновить карточку: {details.error.message}</p>}
          </div>
        ) : null}
        actions={actions}
        left={<Context task={t} d={d} loading={details.isLoading} onCompetitor={c.competitor ? () => setDialog('competitor') : null} slot={isReq ? <SuppliersSlot task={t} viewer={d?.viewer ?? null} products={d?.products} /> : null} />}
        chat={<ChatPane task={t} d={d} me={me} loading={details.isLoading} mode={mode} modes={modes} setMode={setMode}
          askConfirm={() => new Promise<boolean>(res => { confirmRes.current = res; setConfirmOpen(true); })}
          onSent={after} onFail={fail} />} />
      {answerAllowed && answerOpen && <AnswerForm taskId={t.id} open={answerOpen} onClose={() => setAnswerOpen(false)} />}
      {dialog === 'competitor' && d && (
        <CompetitorDialog products={d.products} busy={busy} error={notice?.tone === 'error' ? notice.text : null} onClose={() => setDialog(null)}
          onSubmit={async prices => { if (await run({ type: 'competitor', prices }, 'Цена конкурента записана в задачу.')) setDialog(null); }} />
      )}
      <ActionDialogs task={t} kind={dialog === 'competitor' ? null : dialog} logists={logists} busy={busy} onClose={() => setDialog(null)}
        onSubmit={async a => {
          const ok = await run(a, a.type === 'accept' ? 'Ответ принят, задача закрыта.' : a.type === 'return' ? 'Задача возвращена логисту на доработку.' : 'Задача переназначена.');
          if (ok) setDialog(null);
        }} />
      <Modal open={confirmOpen} onOpenChange={o => { if (!o) settle(false); }} title="Ответить результатом?" desktopWidth="sm:max-w-md">
        <div className="flex min-w-0 flex-col gap-3 text-[13px]">
          <p>Сообщение уйдёт в чат задачи и будет <b>помечено результатом</b>, а <b>задача будет завершена</b> — менеджер получит её на контроль и примет или вернёт на доработку.</p>
          <p className="text-[var(--color-text-muted)]">Отменить завершение из Монолитики нельзя — только возобновить задачу в Битриксе.</p>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" onClick={() => settle(false)} className={BTN_GHOST}>Отмена</button>
            <button type="button" autoFocus onClick={() => settle(true)} className={BTN_PRIMARY}><CheckCircle2 size={15} aria-hidden /> Ответить и завершить</button>
          </div>
        </div>
      </Modal>
    </>
  );
}

const TEXTAREA = 'min-h-24 w-full min-w-0 resize-y rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-base text-[var(--color-text)] outline-none focus:border-[var(--color-border-focus)] sm:text-sm';

function ActionDialogs({ task: t, kind, logists, busy, onClose, onSubmit }: {
  task: LogistTask; kind: null | 'accept' | 'return' | 'reassign'; logists: LogistPerson[]; busy: boolean;
  onClose: () => void; onSubmit: (a: LogistTaskAction) => Promise<void>;
}) {
  const [text, setText] = useState('');
  const [who, setWho] = useState('');
  const close = () => { onClose(); };
  const meta = kind === 'accept'
    ? { title: 'Принять ответ логиста?', body: 'Задача закроется в Битриксе как принятая. Комментарий — по желанию, уйдёт в чат задачи.', ok: 'Принять и закрыть', need: false, ph: 'Комментарий логисту (необязательно)' }
    : kind === 'return'
      ? { title: 'Вернуть на доработку', body: 'Задача вернётся логисту в работу, начнётся новый цикл. Напишите, что не так, — логист увидит это в чате задачи.', ok: 'Вернуть логисту', need: true, ph: 'Что не так в ответе: цена, срок, не тот товар…' }
      : { title: 'Переназначить запрос', body: `Сейчас исполнитель: ${t.logist?.name ?? 'не назначен'}. Новый логист получит уведомление в чате задачи.`, ok: 'Переназначить', need: false, ph: 'Комментарий новому логисту (необязательно)' };
  const can = !busy && (!meta.need || !!text.trim()) && (kind !== 'reassign' || !!who);
  const submit = async () => {
    if (!can || !kind) return;
    const txt = text.trim() || undefined;
    const a: LogistTaskAction = kind === 'reassign' ? { type: 'reassign', logistId: who, text: txt } : kind === 'return' ? { type: 'return', text: txt } : { type: 'accept', text: txt };
    await onSubmit(a);
    setText(''); setWho('');
  };
  return (
    <Modal open={kind !== null} onOpenChange={o => { if (!o) close(); }} title={meta.title} desktopWidth="sm:max-w-md">
      <form className="flex min-w-0 flex-col gap-3" onSubmit={e => { e.preventDefault(); void submit(); }}>
        <p className="text-[13px] text-[var(--color-text-secondary)]">{meta.body}</p>
        {kind === 'reassign' && (
          <SearchSelect ariaLabel="Новый логист" placeholder="Выберите логиста" searchPlaceholder="Поиск логиста" value={who} onChange={setWho}
            options={logists.filter(l => l.id !== t.logist?.id).map(l => ({ value: l.id, label: l.name }))}
            className="min-h-11 w-full min-w-0" />
        )}
        <textarea value={text} onChange={e => setText(e.target.value)} placeholder={meta.ph} className={TEXTAREA} aria-label="Комментарий" />
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={close} className={BTN_GHOST}>Отмена</button>
          <button type="submit" disabled={!can} className={BTN_PRIMARY}>{busy ? 'Отправляю…' : meta.ok}</button>
        </div>
      </form>
    </Modal>
  );
}

// ── цена конкурента (вписывает менеджер, владелец 23.12) ─────────────────────

function CompetitorDialog({ products, busy, error, onClose, onSubmit }: {
  products: DescProductRow[]; busy: boolean; error: string | null; onClose: () => void; onSubmit: (prices: CompetitorEdit[]) => Promise<void>;
}) {
  // Номер строки — среди товаров, как считает сервер (setCompetitorPrices).
  const [goods] = useState(() => products.filter(p => p.kind === 'product'));
  const [vals, setVals] = useState(() => goods.map(p => (p.competitorPrice ? String(p.competitorPrice).replace('.', ',') : '')));
  const parsed = vals.map(v => (v.trim() ? parseMoney(v) : null));
  const bad = vals.map((v, i) => !!v.trim() && !(parsed[i] != null && parsed[i]! > 0));
  const edits = goods.flatMap((p, i) => ((p.competitorPrice || null) !== parsed[i] ? [{ index: i, name: p.name, price: parsed[i] }] : []));
  const can = !busy && edits.length > 0 && !bad.some(Boolean);
  return (
    <Modal open onOpenChange={o => { if (!o) onClose(); }} title="Цена конкурента" desktopWidth="sm:max-w-lg">
      <form className="flex min-w-0 flex-col gap-3" onSubmit={e => { e.preventDefault(); if (can) void onSubmit(edits); }}>
        <p className="text-[13px] text-[var(--color-text-secondary)]">За единицу товара, в рублях. Запишется в задачу Битрикса, логисту уйдёт сообщение в чат. Пустое поле — цены нет.</p>
        <ul className="flex min-w-0 flex-col gap-3">
          {goods.map((p, i) => (
            <li key={i} className="min-w-0">
              <label className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
                <span className="min-w-0 flex-1 break-words text-[13px]">{p.name}
                  <span className="block text-[12px] text-[var(--color-text-muted)]">{p.qtyText}{p.price ? ` · наша цена ${p.price.toLocaleString('ru-RU')} ₽` : ''}</span>
                </span>
                <input inputMode="decimal" value={vals[i]} placeholder="нет цены" aria-invalid={bad[i]} aria-label={`Цена конкурента: ${p.name}`}
                  onChange={e => setVals(v => v.map((x, j) => (j === i ? e.target.value : x)))}
                  className={`min-h-11 w-full rounded-lg border bg-[var(--color-bg)] px-3 text-base text-[var(--color-text)] outline-none focus:border-[var(--color-border-focus)] sm:w-36 sm:text-sm ${bad[i] ? 'border-[var(--color-negative)]' : 'border-[var(--color-border)]'}`} />
              </label>
              {bad[i] && <p className="mt-1 text-[12px] text-[var(--color-negative)]">Нужно число больше нуля</p>}
            </li>
          ))}
        </ul>
        {error && <p role="alert" className="text-[12.5px] text-[var(--color-negative)]">{error}</p>}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={onClose} className={BTN_GHOST}>Отмена</button>
          <button type="submit" disabled={!can} className={BTN_PRIMARY}>{busy ? 'Сохраняю…' : 'Сохранить'}</button>
        </div>
      </form>
    </Modal>
  );
}

// ── нет входа через Битрикс (409 no_token) ─────────────────────────────────

function NoTokenBanner({ taskUrl, onHide }: { taskUrl: string; onHide: () => void }) {
  const { isBitrixIframe } = useAppMode();
  const portal = portalOf(taskUrl);
  return (
    <div role="alert" className="flex min-w-0 items-start gap-2 rounded-lg border border-[var(--color-warning)] px-3 py-2.5 text-[12.5px] text-[var(--color-text)]">
      <AlertTriangle size={16} className="mt-0.5 shrink-0 text-[var(--color-warning)]" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <b className="font-semibold">Откройте Монолитику из Битрикса — ответ не отправлен</b>
        <span className="text-[var(--color-text-secondary)]">
          Ответ-результат пишется только от вашего имени: иначе автором в Битриксе станет админ и сломается учёт ответов логистов.
          {isBitrixIframe
            ? ' Битрикс не передал ваш вход — закройте Монолитику и откройте её снова из левого меню портала, потом повторите.'
            : ' Откройте любой пункт Монолитики в левом меню портала Битрикса, вернитесь сюда и повторите.'}
          {' '}Текст ответа останется в поле, пока карточка открыта.
        </span>
        {!isBitrixIframe && portal && (
          <a href={portal} target="_blank" rel="noreferrer" className={`${BTN_GHOST} self-start`}>
            <ExternalLink size={14} aria-hidden /> Открыть Битрикс
          </a>
        )}
      </div>
      <button type="button" onClick={onHide} aria-label="Скрыть" className="tap-target shrink-0 rounded p-0.5 hover:bg-[var(--color-bg-hover)]"><X size={14} /></button>
    </div>
  );
}

// ── контекст слева ──────────────────────────────────────────────────────────

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 gap-2 py-0.5">
      <dt className="w-32 shrink-0 text-[var(--color-text-muted)]">{label}</dt>
      <dd className="min-w-0 flex-1 break-words">{children}</dd>
    </div>
  );
}

function Context({ task: t, d, loading, slot, onCompetitor }: {
  task: LogistTask; d: LogistTaskDetailsResponse | undefined; loading: boolean; slot?: React.ReactNode;
  /** Менеджер вписывает цену конкурента; null — нельзя (не постановщик, запрос закрыт). */
  onCompetitor: (() => void) | null;
}) {
  const [full, setFull] = useState(false);
  const deal = t.deal;
  const isReq = t.section === 'request';
  // Логисту — только нужное для ответа, в порядке Осипова (23.12): товары → комментарий менеджера → условия →
  // «Поставщики и закупки» → услуги → результаты. Менеджеру (ЛК, вкладка сделки) — как было: сделка и запрос сверху.
  const logistFirst = !!d && (d.viewer.isLogist || d.viewer.isLogistLead);
  // Таблицы из описания («Продукция из товаров», «Доставка и услуги») — отдельными блоками (10.12: раньше склеивались
  // в строку «ТоварКол-воНаша цена…»).
  const tableFields = d?.fields.filter(f => f.table) ?? [];
  const isGoods = (label: string) => /продукц|товар/i.test(label);
  const tablesOf = (goods: boolean) => tableFields.filter(f => isGoods(f.label) === goods).map((f, i) => {
    const canPrice = goods && i === 0 && !!onCompetitor && !!d?.products.some(p => p.kind === 'product') && f.table!.head.some(h => /конкурент/i.test(h));
    return (
      <Section key={`${f.label}:${i}`} title={f.label}>
        <DescTableView table={f.table!} />
        {goods && i === 0 && <CompetitorLine products={d!.products} />}
        {canPrice && (
          <button type="button" onClick={onCompetitor!} className={`${BTN_GHOST} mt-2`}>
            {d!.products.some(p => p.kind === 'product' && p.competitorPrice) ? 'Изменить цену конкурента' : 'Указать цену конкурента'}
          </button>
        )}
      </Section>
    );
  });
  const fullText = d?.description ? (
    <div className="mt-1.5">
      <button type="button" onClick={() => setFull(v => !v)} aria-expanded={full}
        className="min-h-11 rounded px-1 text-[12.5px] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)] sm:min-h-8">
        {full ? 'Скрыть описание целиком' : 'Описание целиком'}
      </button>
      {full && <p className="mt-1 whitespace-pre-wrap break-words rounded-md bg-[var(--color-bg-hover)] px-3 py-2">{d.description}</p>}
    </div>
  ) : null;
  const results = (d?.results.length ?? 0) > 0 ? (
    <Section title={`Результаты · ${d!.results.length}`}>
      <ol className="flex min-w-0 flex-col gap-2">
        {d!.results.map((r, i) => (
          <li key={i} className="min-w-0 rounded-md border-l-2 border-[var(--color-positive)] bg-[var(--color-bg-hover)] px-3 py-1.5">
            <div className="text-[11.5px] text-[var(--color-text-muted)]">{r.at ? fmtDT(r.at) : ''}</div>
            <div className="min-w-0 whitespace-pre-wrap break-words">{r.text}</div>
          </li>
        ))}
      </ol>
    </Section>
  ) : null;

  if (isReq && logistFirst && d) {
    const { comment, terms } = logistBrief(d.fields);
    // Полей БП нет (задачу поставили руками) — её текст и есть комментарий.
    const text = comment ?? (d.fields.length ? null : d.description || null);
    return (
      <>
        {tablesOf(true)}
        <Section title={comment || d.fields.length ? 'Комментарий менеджера' : 'Текст задачи'}>
          {text
            ? <p className="min-w-0 whitespace-pre-wrap break-words text-[15px] font-medium leading-snug">{text}</p>
            : <p className="text-[var(--color-text-muted)]">Менеджер ничего не написал.</p>}
          {terms.length > 0 && (
            <dl className="mt-2 flex min-w-0 flex-col border-t border-[var(--color-border)] pt-1.5">
              {terms.map((f, i) => <Row key={i} label={f.label}><span className="whitespace-pre-wrap">{f.value}</span></Row>)}
            </dl>
          )}
          {d.fields.length > 0 && fullText}
        </Section>
        {slot}
        {tablesOf(false)}
        {results}
      </>
    );
  }

  return (
    <>
      {!isReq && (
        <Section title="Задача" extra={<BxLink href={t.url}>Задача № {t.id}</BxLink>}>
          <dl className="flex min-w-0 flex-col">
            <Row label="Название">{t.title.raw || '—'}</Row>
            <Row label="Колонка">{SECTION_LABEL[t.section]}</Row>
            <Row label="Проект">{t.project.name}</Row>
            <Row label="Постановщик">{t.manager?.name ?? '—'}</Row>
            <Row label="Исполнитель">{t.logist?.name ?? '—'}</Row>
            <Row label="Статус">{statusChip(t.bxStatus).text}</Row>
            <Row label="Создана">{fmtDT(t.createdAt)}</Row>
            <Row label="Крайний срок">{t.deadlineAt ? <span className={overdueOf(t) ? 'font-semibold text-[var(--color-negative)]' : ''}>{fmtDT(t.deadlineAt)}{overdueOf(t) ? ` — просрочена (${overdueOf(t)})` : ''}</span> : 'не задан'}</Row>
            {t.closedAt && <Row label="Закрыта">{fmtDT(t.closedAt)}</Row>}
            {deal && <Row label="Сделка"><BxLink href={deal.url}>№ {deal.id}{deal.title ? ` · ${deal.title}` : ''}</BxLink></Row>}
          </dl>
        </Section>
      )}
      {isReq && <>
      <Section title="Сделка" extra={deal ? <BxLink href={deal.url}>№ {deal.id}</BxLink> : undefined}>
        {deal ? (
          <dl className="flex min-w-0 flex-col">
            {/* Заказчик, менеджер и логист — в шапке окна, здесь не повторяем (аудит 19.12, п. 2.4). */}
            {deal.title && t.client && deal.title !== t.client && <Row label="Сделка">{deal.title}</Row>}
            <Row label="Сумма сделки">{money(deal.amount)}</Row>
            {deal.stageName && <Row label="Стадия">{deal.stageName}</Row>}
            {deal.outcome && <Row label="Исход"><span className={deal.outcome === 'sold' ? 'text-[var(--color-positive)]' : 'text-[var(--color-negative)]'}>{deal.outcome === 'sold' ? 'продана' : 'забракована'}{deal.outcomeAt ? ` · ${fmtDT(deal.outcomeAt)}` : ''}</span></Row>}
          </dl>
        ) : <p className="text-[var(--color-text-muted)]">Задача не привязана к сделке.{t.client ? ` Заказчик: ${t.client}.` : ''}</p>}
      </Section>

      <Section title="Запрос" extra={<BxLink href={t.url}>Задача № {t.id}</BxLink>}>
        <dl className="flex min-w-0 flex-col">
          {t.title.free ? (
            <Row label="Заголовок">{t.title.raw}</Row>
          ) : (
            <>
              <Row label="Товарная группа">{t.title.productGroup ?? '—'}</Row>
              <Row label="Объём">{t.title.volume ?? '—'}</Row>
              {/* «Париж» в адресе — служебная пометка самовывоза, пользователю его не показываем. */}
              <Row label="Адрес">{t.title.pickup ? <b className="font-medium">Самовывоз</b> : t.title.address ?? '—'}</Row>
            </>
          )}
          <Row label="Проект">{t.project.name}{t.project.region ? ` · ${t.project.region}` : ''}</Row>
          {t.requestKind && <Row label="Тип запроса">{REQUEST_KIND_LABEL[t.requestKind]}</Row>}
          {t.goodsSum != null && <Row label="Сумма товаров">{money(t.goodsSum)}</Row>}
          <Row label="Поставлена">{fmtDT(t.createdAt)}</Row>
          <Row label="Срок">{t.deadlineAt ? <span className={t.overdue ? 'font-semibold text-[var(--color-negative)]' : ''}>{fmtDT(t.deadlineAt)}{t.overdue ? ' — просрочена' : ''}</span> : 'не задан'}</Row>
          {t.closedAt && <Row label="Закрыта">{fmtDT(t.closedAt)}</Row>}
        </dl>
      </Section>

      {/* Менеджеру — таблицы под запросом; слот «Поставщики и закупки» ему ничего не рисует (SuppliersSlot). */}
      {tablesOf(true)}{tablesOf(false)}{slot}

      <Section title="Циклы">
        <dl className="flex min-w-0 flex-col">
          <Row label="Текущий цикл">{t.cycles.n}{t.cycles.returns ? ` · возвратов: ${t.cycles.returns}` : ''}</Row>
          <Row label="Первый ответ">{t.cycles.firstAnswerAt ? fmtDT(t.cycles.firstAnswerAt) : 'ещё не было'}</Row>
          {t.cycles.lastAnswerAt && t.cycles.lastAnswerAt !== t.cycles.firstAnswerAt && <Row label="Последний ответ">{fmtDT(t.cycles.lastAnswerAt)}</Row>}
        </dl>
      </Section>
      </>}

      {results}

      <Section title="Из описания задачи">
        {loading && !d && <p className="text-[var(--color-text-muted)]">Загружаю описание…</p>}
        {d && d.fields.some(f => !f.table) && (
          <dl className="flex min-w-0 flex-col">
            {d.fields.filter(f => !f.table).map((f, i) => <Row key={i} label={f.label}><span className="whitespace-pre-wrap">{f.value}</span></Row>)}
          </dl>
        )}
        {fullText}
        {d && !d.fields.length && !d.description && <p className="text-[var(--color-text-muted)]">Описания нет.</p>}
      </Section>
    </>
  );
}

/** «Если она дешевле — входящая цена от конкурентов и сравнение» (Осипов, 23.12). Цен конкурента нет — ничего. */
function CompetitorLine({ products }: { products: DescProductRow[] }) {
  const c = competitorSummary(products);
  if (!c) return null;
  const same = Math.abs(c.diff) < 0.5;
  const pct = Math.abs(c.pct).toLocaleString('ru-RU', { maximumFractionDigits: 1 });
  return (
    <p className="mt-1.5 flex min-w-0 flex-wrap items-baseline gap-x-2 rounded-md bg-[var(--color-bg-hover)] px-2 py-1.5 tabular-nums">
      <span>Конкурент: <b className="font-semibold">{money(c.theirs)}</b></span>
      <span className="text-[var(--color-text-muted)]">мы: {money(c.ours)}</span>
      <span className={`font-medium ${same ? '' : c.diff > 0 ? 'text-[var(--color-negative)]' : 'text-[var(--color-positive)]'}`}>
        {same ? 'цены равны' : c.diff > 0 ? `он дешевле на ${money(c.diff)} (${pct}%)` : `мы дешевле на ${money(-c.diff)} (${pct}%)`}
      </span>
      {c.rows < c.of && <span className="text-[11.5px] text-[var(--color-text-muted)]">по {c.rows} из {c.of} позиций — у остальных цены конкурента нет</span>}
    </p>
  );
}

/** Таблица из описания: шапка — первая строка, первая колонка (товар) переносится, остальные — в строку и вправо.
 *  Широкая — листается внутри scroll-x, страницу не раздвигает (правило 2 CLAUDE.md). */
function DescTableView({ table }: { table: DescTable }) {
  return (
    <div className="scroll-x -mx-1 px-1">
      <table className="w-full min-w-[480px] border-collapse text-[12.5px]">
        <thead>
          <tr className="border-b border-[var(--color-border)] text-left text-[11.5px] text-[var(--color-text-muted)]">
            {table.head.map((h, i) => <th key={i} scope="col" className={`py-1 pr-2 font-medium ${i ? 'whitespace-nowrap text-right' : ''}`}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((r, ri) => (
            <tr key={ri} className="border-b border-[var(--color-border)] last:border-0 align-top">
              {table.head.map((_, ci) => (
                <td key={ci} className={`py-1.5 pr-2 ${ci ? 'whitespace-nowrap text-right tabular-nums' : 'min-w-[10rem] break-words font-medium'} ${/^(не указан|—|-)/i.test(r[ci] ?? '') ? 'text-[var(--color-text-muted)]' : ''}`}>{r[ci] ?? ''}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── чат справа ──────────────────────────────────────────────────────────────

function ChatPane({ task: t, d, me, loading, mode, modes, setMode, askConfirm, onSent, onFail }: {
  task: LogistTask; d: LogistTaskDetailsResponse | undefined; me: string | null; loading: boolean;
  mode: Mode; modes: Mode[]; setMode: (m: Mode) => void; askConfirm: () => Promise<boolean>;
  onSent: (r: LogistActionResponse, okText: string) => void; onFail: (e: unknown) => string;
}) {
  const [inject, setInject] = useState<{ text: string; key: number } | null>(null);
  const messages = useMemo<BigChatMessage[] | null>(() => (d ? d.chat.map(m => ({
    id: m.id, author: m.author, authorId: m.authorId, at: m.at, text: m.text, bb: m.bb, system: m.system, edited: m.edited,
    files: m.files?.map(f => ({ id: f.id, name: f.name, url: f.url })),
  })) : null), [d]);
  const marks = useMemo(() => Object.fromEntries((d?.chat ?? []).filter(m => m.isResult).map(m => [m.id, 'Результат'])), [d]);
  const roles: Record<string, string> = {};
  const mentions: MentionTarget[] = [];
  const add = (p: LogistPerson | null, role: string) => {
    if (!p?.id) return;
    roles[p.id] ??= role;
    if (p.id !== me && !mentions.some(x => x.id === p.id)) mentions.push({ id: p.id, name: p.name, role });
  };
  add(t.manager, 'менеджер');
  add(t.logist, 'логист');

  const send = async (text: string, attachments: string[]) => {
    if (mode === 'answer' && !(await askConfirm())) throw new Error('Не отправлено — ответ остался в поле.');
    const action: LogistTaskAction = mode === 'answer' ? { type: 'answer', text, attachments } : mode === 'ask' ? { type: 'ask', text, attachments } : { type: 'message', text, attachments };
    try {
      const r = await postTaskAction(t.id, action);
      onSent(r, mode === 'answer' ? 'Ответ записан результатом, задача завершена — ждёт контроля менеджера.' : mode === 'ask' ? 'Вопрос отправлен менеджеру.' : 'Сообщение отправлено.');
      if (mode !== 'message') setMode('message');
      return undefined;
    } catch (e) {
      throw new Error(onFail(e));
    }
  };
  const chatMissing = !!d && d.chatId == null && d.chat.length === 0;

  const top = modes.length > 1 ? (
    <>
      <div className="flex min-w-0 flex-wrap gap-1" role="radiogroup" aria-label="Что отправить">
        {modes.map(m => (
          <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)}
            className={`inline-flex min-h-11 items-center rounded-full border px-3 text-[12.5px] sm:min-h-9 ${mode === m
              ? m === 'answer' ? 'border-[var(--color-positive)] bg-[var(--color-positive)] font-semibold text-[var(--color-text-inverse)]' : 'border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-semibold text-[var(--color-accent)]'
              : 'border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]'}`}>
            {m === 'answer' && <CheckCircle2 size={13} className="mr-1" aria-hidden />}{m === 'ask' && t.section !== 'request' ? 'Вопрос постановщику' : MODE_LABEL[m]}
          </button>
        ))}
      </div>
      <p className="flex min-w-0 items-start gap-1 text-[11.5px] text-[var(--color-text-muted)]"><Info size={12} className="mt-px shrink-0" aria-hidden />{MODE_HINT[mode]}</p>
      {(mode === 'ask' || mode === 'answer') && (
        <TemplatePicker key={mode} kind={mode === 'ask' ? 'question' : 'result'} task={templateContext(t)}
          onPick={text => setInject({ text, key: Date.now() })} />
      )}
    </>
  ) : null;

  return (
    <TaskChatPane messages={messages} me={me} roles={roles} marks={marks} loading={loading && !d}
      emptyText={chatMissing ? 'У задачи нет чата (старый вид задачи) — переписка видна только в Битриксе.' : 'Сообщений пока нет'}
      fileHref={f => f.url ?? null}
      composerTop={top}
      composer={{
        compact: true, uploadUrl: UPLOAD_URL, mentions, inject, draftKey: `logist:${t.id}`,
        placeholder: MODE_PLACEHOLDER[mode], sendLabel: mode === 'answer' ? 'Ответить' : undefined,
        onSend: send,
      }} />
  );
}
