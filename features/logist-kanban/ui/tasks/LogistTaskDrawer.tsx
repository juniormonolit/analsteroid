'use client';
// Карточка задачи-запроса логисту v2 (спека LOGIST_REQUESTS_SPEC.md, «v2 (04.12)») — ОДИН компонент для всех:
// доска логиста (/logist-kanban), вкладка «Запросы» сделки (/bx/deal-requests) и «Запросы логистам» в ЛК.
// Что можно сделать, решает сервер (task.can, движок engine/tasks/mapper.ts canOf) — здесь только кнопки по can.
//
// Шторка справа (components/ui/Drawer: десктоп — панель, телефон — весь экран). Слева контекст: сделка, заказчик,
// менеджер, разобранный заголовок (товарная группа / объём / адрес, «Париж» = самовывоз), срок, циклы, поля описания,
// результаты. Справа — чат задачи (общая лента TaskThread и поле ThreadComposer больших сделок): файлы, сообщения-
// результаты помечены. Режим поля: «Сообщение» / «Вопрос менеджеру» (статус не меняется) / «Ответить результатом»
// (сообщение → пометка результатом → завершение; подтверждение «задача будет завершена»). Шаблоны — TemplatePicker
// логистов (вид «вопрос» / «результат», данные задачи подставляются). Взять / принять / вернуть / переназначить — кнопками
// над чатом. 409 no_token — понятное «откройте Монолитику из Битрикса» со ссылкой на портал.
// Телефон и планшет (< 1024px): «Чат | Задача» переключателем, по умолчанию чат; от 1024px — две колонки.
import { useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Clock, CornerUpLeft, ExternalLink, Hand, Info, RotateCcw, UserRoundCog, X } from 'lucide-react';
import { Drawer } from '@/components/ui/Drawer';
import { Modal } from '@/components/ui/Modal';
import { SearchSelect } from '@/components/ui/SearchSelect';
import { useAppMode } from '@/lib/hooks/useAppMode';
import type { BigChatMessage } from '@/features/big-deals-kanban/engine/taskDetails';
import { TaskThread, ThreadComposer, type MentionTarget } from '@/features/big-deals-kanban/ui/TaskThread';
import { BxLink, Section } from '@/features/big-deals-kanban/ui/TaskDrawerShared';
import type {
  LogistActionResponse, LogistPerson, LogistTask, LogistTaskAction, LogistTaskDetailsResponse,
} from '../../engine/tasks/contract';
import { TemplatePicker } from '../templates/TemplatePicker';
import { LogistV2Error, UPLOAD_URL, V2, postTaskAction, qk, useRefreshLogist, v2Fetch } from './api';
import { BX_STATUS_LABEL, deadlineText, fmtDT, headline, money, portalOf, templateContext } from './format';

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

const BTN = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border px-3 text-[13px] font-medium transition-colors disabled:opacity-50';
const BTN_PRIMARY = `${BTN} border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-text-inverse)] hover:opacity-90`;
const BTN_GHOST = `${BTN} border-[var(--color-border)] bg-[var(--color-bg-surface)] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]`;
const NOTICE_CLS: Record<NonNullable<Notice>['tone'], string> = {
  ok: 'border-[var(--color-positive)] text-[var(--color-positive)]',
  info: 'border-[var(--color-border)] text-[var(--color-text-secondary)]',
  warn: 'border-[var(--color-warning)] text-[var(--color-warning)]',
  error: 'border-[var(--color-negative)] text-[var(--color-negative)] bg-[var(--color-negative-soft)]',
};

export function LogistTaskDrawer({ taskId, hint = null, logists = [], onClose, onChanged }: {
  taskId: number;
  /** Задача с доски/списка — шапка видна сразу, пока грузится карточка. */
  hint?: LogistTask | null;
  /** Логисты для «Переназначить» (варианты фильтра доски). Пусто — кнопки нет. */
  logists?: LogistPerson[];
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

  const [seg, setSeg] = useState<'chat' | 'task'>('chat');
  const [notice, setNotice] = useState<Notice>(null);
  const [noToken, setNoToken] = useState(false);
  const [dialog, setDialog] = useState<null | 'accept' | 'return' | 'reassign'>(null);
  const [busy, setBusy] = useState(false);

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

  const title = task ? `№ ${task.id} · ${headline(task)}` : `Задача № ${taskId}`;
  return (
    <Drawer open onOpenChange={o => { if (!o) onClose(); }} title={title} desktopWidth="sm:max-w-[1120px]"
      bodyClassName="flex flex-col overflow-hidden p-0">
      {!task ? (
        <div className="p-4 text-sm">
          {details.error
            ? <p className="text-[var(--color-negative)]">{details.error.status === 403 ? 'Эта задача вам не видна.' : details.error.status === 404 ? 'Задача не найдена — возможно, её удалили в Битриксе.' : details.error.message}</p>
            : <p className="text-[var(--color-text-muted)]">Загружаю задачу из Битрикса…</p>}
        </div>
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col text-[13px] text-[var(--color-text)]">
          <Header task={task} />
          <ActionBar task={task} busy={busy} logists={logists}
            onTake={() => void run({ type: 'take' }, 'Задача ваша и в работе.')}
            onOpen={setDialog} />
          {(noToken || notice || details.error) && (
            <div className="flex min-w-0 flex-col gap-1.5 px-4 pt-2">
              {noToken && <NoTokenBanner taskUrl={task.url} onHide={() => setNoToken(false)} />}
              {notice && (
                <div role={notice.tone === 'error' ? 'alert' : 'status'} className={`flex min-w-0 items-start gap-2 rounded-lg border px-3 py-2 text-[12.5px] ${NOTICE_CLS[notice.tone]}`}>
                  <span className="min-w-0 flex-1 break-words">{notice.text}</span>
                  <button type="button" onClick={() => setNotice(null)} aria-label="Скрыть" className="tap-target shrink-0 rounded p-0.5 hover:bg-[var(--color-bg-hover)]"><X size={14} /></button>
                </div>
              )}
              {details.error && d && <p className="text-[12px] text-[var(--color-warning)]">Не удалось обновить карточку: {details.error.message}</p>}
            </div>
          )}

          <div className="flex rounded-lg bg-[var(--color-bg-hover)] p-1 mx-4 mt-2 lg:hidden" role="tablist" aria-label="Чат или задача">
            {(['chat', 'task'] as const).map(k => (
              <button key={k} type="button" role="tab" aria-selected={seg === k} onClick={() => setSeg(k)}
                className={`min-h-11 flex-1 rounded-md text-[13px] font-medium ${seg === k ? 'bg-[var(--color-bg-surface)] shadow-sm' : 'text-[var(--color-text-secondary)]'}`}>
                {k === 'chat' ? `Чат${d?.chat.length ? ` · ${d.chat.filter(m => !m.system).length}` : ''}` : 'Задача'}
              </button>
            ))}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-3 lg:overflow-hidden">
            <div className="flex min-w-0 flex-col gap-3 lg:grid lg:h-full lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] lg:gap-4">
              <div className={`${seg === 'task' ? 'flex' : 'hidden'} min-w-0 flex-col gap-3 lg:flex lg:min-h-0 lg:overflow-y-auto lg:pr-1`}>
                <Context task={task} d={d} loading={details.isLoading} />
              </div>
              <div className={`${seg === 'chat' ? 'flex' : 'hidden'} min-w-0 flex-col lg:flex lg:min-h-0`}>
                <ChatPane task={task} d={d} me={me} loading={details.isLoading}
                  onSent={(r, okText) => after(r, okText)} onFail={fail}
                  className="h-[68dvh] lg:h-auto lg:min-h-0 lg:flex-1" />
              </div>
            </div>
          </div>
        </div>
      )}
      {task && (
        <ActionDialogs task={task} kind={dialog} logists={logists} busy={busy} onClose={() => setDialog(null)}
          onSubmit={async a => {
            const ok = await run(a, a.type === 'accept' ? 'Ответ принят, задача закрыта.' : a.type === 'return' ? 'Задача возвращена логисту на доработку.' : 'Задача переназначена.');
            if (ok) setDialog(null);
          }} />
      )}
    </Drawer>
  );
}

// ── шапка ───────────────────────────────────────────────────────────────────

function statusCls(s: LogistTask['bxStatus']): string {
  if (s === 4) return 'bg-[color-mix(in_srgb,var(--color-positive)_14%,transparent)] text-[var(--color-positive)]';
  if (s === 3) return 'bg-[color-mix(in_srgb,var(--color-warning)_16%,transparent)] text-[var(--color-warning)]';
  if (s === 5 || s === 7) return 'bg-[var(--color-bg-hover)] text-[var(--color-text-secondary)]';
  return 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]';
}

function Header({ task: t }: { task: LogistTask }) {
  const dl = deadlineText(t);
  return (
    <div className="flex min-w-0 flex-col gap-1.5 border-b border-[var(--color-border)] px-4 py-2.5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
        <span className={`rounded px-1.5 py-0.5 text-[12px] font-medium ${statusCls(t.bxStatus)}`} title="Статус задачи в Битриксе">{BX_STATUS_LABEL[t.bxStatus]}</span>
        <span className="min-w-0 break-words text-[15px] font-semibold">{headline(t)}</span>
        {t.title.pickup && <span className="rounded bg-[var(--color-bg-hover)] px-1.5 py-0.5 text-[11.5px] font-medium" title="«Париж» в адресе — самовывоз">самовывоз</span>}
        {dl && (
          <span className={`inline-flex items-center gap-0.5 text-[12px] ${dl.late ? 'font-semibold text-[var(--color-negative)]' : 'text-[var(--color-text-secondary)]'}`} title={`Срок задачи: ${fmtDT(t.deadlineAt)}`}>
            <Clock size={12} aria-hidden />{dl.text}
          </span>
        )}
        {t.cycles.n > 1 && (
          <span className="inline-flex items-center gap-0.5 text-[12px] text-[var(--color-negative)]" title="Цикл = 1 + возвраты на доработку">
            <RotateCcw size={12} aria-hidden />цикл {t.cycles.n}
          </span>
        )}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--color-text-secondary)]">
        <span className="min-w-0 truncate">Менеджер: <b className="font-medium text-[var(--color-text)]">{t.manager?.name ?? '—'}</b></span>
        <span className="min-w-0 truncate">Логист: <b className="font-medium text-[var(--color-text)]">{t.logist?.name ?? 'не назначен'}</b></span>
        <span className="min-w-0 truncate">{t.project.name}{t.project.region ? ` · ${t.project.region}` : ''}</span>
        <span className="flex flex-wrap items-center gap-1 sm:ml-auto">
          <BxLink href={t.url} title="Задача в Битриксе">Задача № {t.id}</BxLink>
          {t.deal && <BxLink href={t.deal.url} title="Сделка в Битриксе">Сделка № {t.deal.id}</BxLink>}
        </span>
      </div>
    </div>
  );
}

// ── действия над чатом ──────────────────────────────────────────────────────

function ActionBar({ task: t, busy, logists, onTake, onOpen }: {
  task: LogistTask; busy: boolean; logists: LogistPerson[]; onTake: () => void; onOpen: (k: 'accept' | 'return' | 'reassign') => void;
}) {
  const c = t.can;
  const canReassign = c.reassign && logists.some(l => l.id !== t.logist?.id);
  if (!c.take && !c.accept && !c.return && !canReassign) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 border-b border-[var(--color-border)] px-4 py-2">
      {c.accept && (
        <button type="button" disabled={busy} onClick={() => onOpen('accept')} className={BTN_PRIMARY} title="Ответ устраивает — задача закроется">
          <CheckCircle2 size={15} aria-hidden /> Принять ответ
        </button>
      )}
      {c.return && (
        <button type="button" disabled={busy} onClick={() => onOpen('return')} className={BTN_GHOST} title="Ответ не подходит — задача вернётся логисту, начнётся новый цикл">
          <CornerUpLeft size={15} aria-hidden /> Вернуть на доработку
        </button>
      )}
      {c.take && (
        <button type="button" disabled={busy} onClick={onTake} className={t.logist ? BTN_GHOST : BTN_PRIMARY}
          title={t.logist ? `Сейчас на: ${t.logist.name}. Задача перейдёт на вас` : 'Стать исполнителем и начать работу'}>
          <Hand size={15} aria-hidden /> {t.logist ? 'Взять себе' : 'Взять в работу'}
        </button>
      )}
      {canReassign && (
        <button type="button" disabled={busy} onClick={() => onOpen('reassign')} className={BTN_GHOST}>
          <UserRoundCog size={15} aria-hidden /> Переназначить
        </button>
      )}
      {busy && <span className="text-[12px] text-[var(--color-text-muted)]">Отправляю в Битрикс…</span>}
    </div>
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

function Context({ task: t, d, loading }: { task: LogistTask; d: LogistTaskDetailsResponse | undefined; loading: boolean }) {
  const [full, setFull] = useState(false);
  const deal = t.deal;
  return (
    <>
      <Section title="Сделка" extra={deal ? <BxLink href={deal.url}>№ {deal.id}</BxLink> : undefined}>
        {deal ? (
          <dl className="flex min-w-0 flex-col">
            <Row label="Заказчик">{t.client ?? deal.title ?? '—'}</Row>
            {deal.title && t.client && deal.title !== t.client && <Row label="Сделка">{deal.title}</Row>}
            <Row label="Сумма">{money(deal.amount)}</Row>
            {deal.stageName && <Row label="Стадия">{deal.stageName}</Row>}
            {deal.outcome && <Row label="Исход"><span className={deal.outcome === 'sold' ? 'text-[var(--color-positive)]' : 'text-[var(--color-negative)]'}>{deal.outcome === 'sold' ? 'продана' : 'забракована'}{deal.outcomeAt ? ` · ${fmtDT(deal.outcomeAt)}` : ''}</span></Row>}
            <Row label="Менеджер">{t.manager?.name ?? '—'}</Row>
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
              <Row label="Адрес">{t.title.pickup ? <span><b className="font-medium">Самовывоз</b> <span className="text-[var(--color-text-muted)]">({t.title.address})</span></span> : t.title.address ?? '—'}</Row>
            </>
          )}
          <Row label="Проект">{t.project.name}{t.project.region ? ` · ${t.project.region}` : ''}</Row>
          <Row label="Логист">{t.logist?.name ?? 'не назначен'}</Row>
          <Row label="Поставлена">{fmtDT(t.createdAt)}</Row>
          <Row label="Срок">{t.deadlineAt ? <span className={t.overdue ? 'font-semibold text-[var(--color-negative)]' : ''}>{fmtDT(t.deadlineAt)}{t.overdue ? ' — просрочена' : ''}</span> : 'не задан'}</Row>
          {t.closedAt && <Row label="Закрыта">{fmtDT(t.closedAt)}</Row>}
        </dl>
      </Section>

      <Section title="Циклы">
        <dl className="flex min-w-0 flex-col">
          <Row label="Текущий цикл">{t.cycles.n}{t.cycles.returns ? ` · возвратов: ${t.cycles.returns}` : ''}</Row>
          <Row label="Первый ответ">{t.cycles.firstAnswerAt ? fmtDT(t.cycles.firstAnswerAt) : 'ещё не было'}</Row>
          {t.cycles.lastAnswerAt && t.cycles.lastAnswerAt !== t.cycles.firstAnswerAt && <Row label="Последний ответ">{fmtDT(t.cycles.lastAnswerAt)}</Row>}
        </dl>
        {t.cycles.returns == null && <p className="mt-1 text-[11.5px] text-[var(--color-text-muted)]">История переходов ещё не собрана — возвраты появятся, когда подключится журнал событий.</p>}
      </Section>

      {(d?.results.length ?? 0) > 0 && (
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
      )}

      <Section title="Из описания задачи">
        {loading && !d && <p className="text-[var(--color-text-muted)]">Загружаю описание…</p>}
        {d && d.fields.length > 0 && (
          <dl className="flex min-w-0 flex-col">
            {d.fields.map((f, i) => <Row key={i} label={f.label}><span className="whitespace-pre-wrap">{f.value}</span></Row>)}
          </dl>
        )}
        {d && d.description && (
          <div className="mt-1.5">
            <button type="button" onClick={() => setFull(v => !v)} aria-expanded={full}
              className="min-h-11 rounded px-1 text-[12.5px] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)] sm:min-h-8">
              {full ? 'Скрыть описание целиком' : 'Описание целиком'}
            </button>
            {full && <p className="mt-1 whitespace-pre-wrap break-words rounded-md bg-[var(--color-bg-hover)] px-3 py-2">{d.description}</p>}
          </div>
        )}
        {d && !d.fields.length && !d.description && <p className="text-[var(--color-text-muted)]">Описания нет.</p>}
      </Section>
    </>
  );
}

// ── чат справа ──────────────────────────────────────────────────────────────

function ChatPane({ task: t, d, me, loading, onSent, onFail, className = '' }: {
  task: LogistTask; d: LogistTaskDetailsResponse | undefined; me: string | null; loading: boolean;
  onSent: (r: LogistActionResponse, okText: string) => void; onFail: (e: unknown) => string; className?: string;
}) {
  const modes: Mode[] = ['message', ...(t.can.ask ? ['ask' as const] : []), ...(t.can.answer ? ['answer' as const] : [])];
  const [modeRaw, setMode] = useState<Mode>('message');
  const mode: Mode = modes.includes(modeRaw) ? modeRaw : 'message';
  const [inject, setInject] = useState<{ text: string; key: number } | null>(null);
  // Подтверждение ответа-результата: onSend ждёт решения в окне.
  const [confirmOpen, setConfirmOpen] = useState(false);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const askConfirm = () => new Promise<boolean>(res => { resolver.current = res; setConfirmOpen(true); });
  const settle = (ok: boolean) => { resolver.current?.(ok); resolver.current = null; setConfirmOpen(false); };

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

  return (
    <section className={`flex min-h-0 min-w-0 flex-col rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] ${className}`}>
      <TaskThread messages={messages} viewerId={me} roles={roles} marks={marks} loading={loading && !d}
        emptyText={chatMissing ? 'У задачи нет чата (старый вид задачи) — переписка видна только в Битриксе.' : 'Сообщений пока нет'}
        fileHref={f => f.url ?? null} className="min-h-40 flex-1 px-3 py-2" />
      <div className="flex min-w-0 flex-col gap-1.5 border-t border-[var(--color-border)] p-2">
        {modes.length > 1 && (
          <div className="flex min-w-0 flex-wrap gap-1" role="radiogroup" aria-label="Что отправить">
            {modes.map(m => (
              <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)}
                className={`inline-flex min-h-11 items-center rounded-full border px-3 text-[12.5px] sm:min-h-9 ${mode === m
                  ? m === 'answer' ? 'border-[var(--color-positive)] bg-[var(--color-positive)] font-semibold text-[var(--color-text-inverse)]' : 'border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-semibold text-[var(--color-accent)]'
                  : 'border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]'}`}>
                {m === 'answer' && <CheckCircle2 size={13} className="mr-1" aria-hidden />}{MODE_LABEL[m]}
              </button>
            ))}
          </div>
        )}
        {modes.length > 1 && (
          <p className="flex min-w-0 items-start gap-1 text-[11.5px] text-[var(--color-text-muted)]"><Info size={12} className="mt-px shrink-0" aria-hidden />{MODE_HINT[mode]}</p>
        )}
        {(mode === 'ask' || mode === 'answer') && (
          <TemplatePicker key={mode} kind={mode === 'ask' ? 'question' : 'result'} task={templateContext(t)}
            onPick={text => setInject({ text, key: Date.now() })} />
        )}
        <ThreadComposer compact uploadUrl={UPLOAD_URL} mentions={mentions} inject={inject}
          placeholder={MODE_PLACEHOLDER[mode]} sendLabel={mode === 'answer' ? 'Ответить' : undefined}
          onSend={send} />
      </div>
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
    </section>
  );
}
