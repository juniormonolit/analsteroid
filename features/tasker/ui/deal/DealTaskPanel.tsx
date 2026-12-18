'use client';
// Окно задачи ПО СДЕЛКЕ в Задачнике — на общем каркасе окна задачи больших и повторки (ТЗ 07.12 «единое окно»,
// tz/2026-12-07_unify-task-windows.md, шаг 3; раньше — Drawer, собранный руками, Попов 02.12). Каркас — TaskerWindow:
// шапка — сумма, сделка ↗, задача ↗, статус, вердикт, срок, «с … · N дн.» | «Исполнитель: менеджер» крупно, клиент, РОП,
// «Ссылки» (кнопка «Задача в Битриксе» ушла в ↗, Осипов 07.12). Ряд действий сверху: «Принять» (первичная, когда ждёт
// контроля), «На доработку», «Сдать на проверку» / «Завершить» — формы в Modal. Слева — на доработку, ответ менеджера,
// что сделать, сделка (при постановке / на проверке), что сделано, кто и когда, переносы срока; справа — чат задачи.
// «Принять» — закрыть (комментарий по желанию), «На доработку» (07.12, бывш. «Возобновить»; комментарий необязателен,
// новый срок по желанию); у менеджера — «Сдать на проверку» — PATCH /api/tasker/tasks/:id {review}; чат — /api/tasker/tasks/:id/chat.
// С 08.12 (ТЗ «единый канбан», этап 2) — как у больших чеков: слева приклеена карточка доски; блок «Сделка» — свежая сделка
// из Битрикса (DealSection, GET /api/tasker/tasks/:id/deal), снимок «при постановке → на проверке» остаётся отдельным блоком
// ниже; вкладки «Звонки и ИИ» (все разговоры клиента, расшифровка) и «Клиент»; в шапке — «дело на»; заметка к карточке.
// С 09.12 (владелец: менеджер продал, а в окне стадия при постановке «Созвонился и озвучил цены») — чип стадии в шапке
// = стадия СЕЙЧАС с историей по нажатию (StageBadge, как у больших); в блоке снимков — «Сейчас: было → стало» и лента
// смен стадии с постановки (StageTrail, последняя сверху); история — GET /api/tasker/tasks/:id/stages (crm.stagehistory.list).
// С 15.12 — задача «Укажите адрес объекта» (БЧ газобетон, t.objectAddress): «Завершить» только с полем «Адрес объекта»
// (подставлен адрес из сделки, «Париж» — самовывоз, отказ), комментарий необязателен; сервер проверяет то же (patch.ts).
import { TemplatesButton } from '@/components/templates/TemplatesPicker';
import { bigTemplateCtx } from '@/features/big-deals-kanban/ui/TaskThread';
import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageSquareReply } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { useStoredDraft } from '@/lib/hooks/useStoredDraft';
import { DeadlineField, mskInputToIso } from '@/components/task-window/DeadlineField';
import { money } from '@/features/big-deals-kanban/ui/format';
import type { TaskerDealChatResponse } from '@/features/tasker/engine/dealChat';
import { TASKER_VERDICT_LABELS, type TaskerTask } from '../../types';
import { DealSnapshotCard } from '../create/DealTaskDrawer';
import { VERDICT_CLS, cleanName, executorOf, fmtD, fmtDT, isOverdue, moveTargets, type MoveTarget } from '../shared/format';
import { TASKS_KEY, patchTask } from '../shared/api';
import { DeadlineHistory, ReturnedNote } from '../shared/TaskControl';
import { useTaskWindowNav } from '@/components/task-window/TaskWindowShell';
import { CallsAndAi, RelatedChat, RelatedSide, type RelData } from '@/components/task-window/TaskWindow';
import { NextActivityLine } from '@/components/kanban/NextActivity';
import { DealSection } from '@/features/big-deals-kanban/ui/DealSection';
import { StageBadge, StageTrail, useStageSteps } from '@/features/big-deals-kanban/ui/StageHistory';
import type { BigDealInfo, BigRelatedTask } from '@/features/big-deals-kanban/engine/types';
import { CallsTab } from '@/features/big-deals-kanban/ui/CallsTab';
import { ClientSummaryPanel } from '@/features/client-module/ui/ClientSummaryPanel';
import type { ClientCardTab } from '@/features/client-module/ui/ClientModuleWidget';
import { CustomerCardLoader } from '@/features/customers/ui/CustomerCardLoader';
import type { TaskerDealWindow } from '@/features/tasker/engine/dealWindow';
import { TaskCard } from '../shared/TaskCard';
import { TaskNote } from '../shared/TaskNote';
import { validateObjectAddress } from '@/features/big-deals-kanban/gasbeton/rules';
import { Chip, Row, TaskerChatPane, TaskerWindow, h3Cls as h3, plainBtn, primaryBtn as primary, secondaryBtn as secondary, useTaskerChat } from '../shared/TaskerWindow';

const input = 'w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 py-2 text-base leading-snug text-[var(--color-text)] outline-none focus:border-[var(--color-accent)] sm:text-sm';

type Mode = null | 'accept' | 'return' | 'done';
/** Черновики трёх форм — свой текст у каждого действия. */
type Draft = { accept: string; return: string; done: string; deadline: string; address?: string };
const EMPTY: Draft = { accept: '', return: '', done: '', deadline: '' };

/** Ответ менеджера: последний «Результат» задачи от него, иначе его последнее сообщение в чате. */
function managerAnswer(t: TaskerTask, d: TaskerDealChatResponse | undefined): { text: string; at: string; kind: 'result' | 'chat' } | null {
  if (!d) return null;
  const m = String(t.manager.id);
  const res = [...d.results].reverse().find(r => r.authorId === m);
  if (res) return { text: res.text, at: res.at, kind: 'result' };
  const msg = [...d.messages].reverse().find(x => !x.system && x.authorId === m && x.text.trim());
  return msg ? { text: msg.text, at: msg.at, kind: 'chat' } : null;
}

export function DealTaskPanel({ task: t, mock, onClose, onStatus, busy: boardBusy, lastSeenAt = null, canAssign = false }: {
  task: TaskerTask;
  mock: boolean;
  onClose: () => void;
  onStatus: (t: TaskerTask, s: MoveTarget, doneNote?: string) => void | Promise<boolean>;
  busy?: boolean;
  lastSeenAt?: string | null;
  /** Может ставить задачи — пишет заметку к карточке. */
  canAssign?: boolean;
}) {
  const qc = useQueryClient();
  const nav = useTaskWindowNav('task');
  // Сделка «сейчас» из Битрикса + заказчик (для звонков и карточки клиента). В моке — нет.
  const dealQ = useQuery<TaskerDealWindow>({
    queryKey: ['tasker-deal-window', t.id],
    queryFn: async () => {
      const r = await fetch(`/api/tasker/tasks/${t.id}/deal`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return j as TaskerDealWindow;
    },
    enabled: !mock,
    staleTime: 60_000,
  });
  const dw = dealQ.data ?? null;
  // Все задачи сделки вкладками над чатом, как в окне БЧ (встреча владельца 17.12: «пускай будет всё в одном»):
  // задача БЧ / повторки, запросы логисту, «есть дешевле»… Только чтение — писать в них в Битриксе.
  const related = useMemo<BigRelatedTask[]>(() => (mock ? mockRelated(t) : dw?.related ?? []), [mock, t, dw?.related]);
  const [active, setActive] = useState<number | 'main'>('main');
  const rel = active === 'main' ? null : related.find(r => r.id === active) ?? null;
  const relUrl = rel ? `/api/tasker/tasks/${t.id}/related?rel=${rel.id}` : '';
  const relMock = mock && rel ? MOCK_REL[rel.id] : undefined;
  const ref = { contactId: dw?.contactId ?? t.dealLive?.contactId ?? null, companyId: dw?.companyId ?? t.dealLive?.companyId ?? null };
  const hasClient = !!(ref.contactId || ref.companyId);
  const [fullClient, setFullClient] = useState<ClientCardTab | null>(null);
  const chat = useTaskerChat(t, mock);
  const [mode, setMode] = useState<Mode>(null);
  // Черновик формы — на задачу и действие: закрыли окно / перезагрузилась вкладка — текст не пропал (ТЗ 07.12, шаг 4).
  const [draft, setDraft] = useStoredDraft<Draft>(`tasker:${t.id}:deal`, EMPTY, d => !d.accept.trim() && !d.return.trim() && !d.done.trim() && !d.deadline && d.address === undefined);
  const comment = mode ? draft[mode] : '';
  const { deadline } = draft;
  // Задача «Укажите адрес объекта»: поле адреса (черновик; пусто — адрес из сделки при постановке).
  const addressTask = !!t.objectAddress;
  const address = draft.address ?? t.objectAddress?.prefill ?? '';
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const review = t.status === 'review';
  const closed = t.status === 'done' || t.status === 'measuring' || t.status === 'result';
  const canAccept = !!t.canReview && review;
  const canReturn = !!t.canReview && (review || closed);
  // «Завершить» самому (РОП/постановщик закрывает задачу, не дожидаясь менеджера) — прежний путь с отчётом.
  const canComplete = !review && moveTargets(t).includes('done');
  const answer = useMemo(() => managerAnswer(t, chat.data), [t, chat.data]);
  const executor = executorOf(t);
  const overdue = isOverdue(t);

  const open = (m: Mode) => { setMode(m); setErr(null); };
  const submit = async () => {
    if (!mode) return;
    const text = comment.trim();
    if (mode === 'done' && addressTask) {
      const v = validateObjectAddress(address);
      if (!v.ok) { setErr(v.error); return; }
      setBusy(true); setErr(null);
      try {
        if (!mock) await patchTask(t.id, { status: 'done', objectAddress: v.address, ...(text ? { doneNote: text } : {}) });
        setDraft(d => ({ ...d, done: '', address: undefined })); setMode(null);
        qc.invalidateQueries({ queryKey: [TASKS_KEY] });
        void chat.refetch();
      } catch (e) {
        setErr(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
      return;
    }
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
      setDraft(d => ({ ...d, [mode]: '', ...(mode === 'return' ? { deadline: '' } : {}) })); setMode(null);
      qc.invalidateQueries({ queryKey: [TASKS_KEY] });
      void chat.refetch();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const dealTitle = t.deal?.title || `Сделка #${t.dealId ?? '?'}`;
  // Сделка СЕЙЧАС для чипа стадии и ленты: из Битрикса (окно), до ответа — sa.deals с доски; в моке — собранная из задачи.
  const infoNow: BigDealInfo | null = dw?.info ?? (t.dealId && (mock || t.dealLive?.stage) ? {
    id: t.dealId, title: dealTitle, amount: t.dealLive?.amount ?? t.deal?.amount ?? 0, stageId: '',
    stageName: t.dealLive?.stage ?? (mock ? 'Продано' : '—'), closed: t.dealLive?.closed ?? (mock ? 'won' : null),
    assigned: null, nextActivity: t.dealLive?.nextActivity ?? null, url: t.deal?.url ?? '',
    contactId: t.dealLive?.contactId ?? null, companyId: t.dealLive?.companyId ?? null,
  } : null);
  const stagesUrl = `/api/tasker/tasks/${t.id}/stages`;
  const stepsQ = useStageSteps({ deal: infoNow ?? { id: t.dealId ?? 0, title: dealTitle, amount: 0, stageId: '', stageName: '—', closed: null, assigned: null, url: '', contactId: null, companyId: null },
    taskId: t.id, mock, stagesUrl, enabled: !!t.dealId });
  const stageThen = t.deal?.stage ?? null;
  const stageNow = infoNow && infoNow.stageName !== '—' ? infoNow.stageName : null;
  const stageMoved = !!(stageNow && stageThen && stageNow !== stageThen);
  const dealUrl = t.deal?.url ?? t.dealResult?.url ?? null;
  const stage = t.dealResult ?? t.deal ?? null;
  // Сумма в шапке — сделки сейчас (Битрикс → sa.deals), иначе снимок.
  const amountNow = dw?.info.amount || t.dealLive?.amount || stage?.amount || null;

  // Ряд действий одной строкой (как у больших и повторки): первичное первым. Редких действий у задачи по сделке нет — «⋯» не рисуем.
  const actions = (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {canAccept && <button type="button" className={primary} disabled={busy || boardBusy} onClick={() => open('accept')} title="Работа принята — задача закроется в Битриксе">Принять</button>}
      {canReturn && <button type="button" className={canAccept ? secondary : primary} disabled={busy || boardBusy} onClick={() => open('return')} title="Вернуть менеджеру на доработку">На доработку</button>}
      {canComplete && addressTask && <button type="button" className={primary} disabled={busy || boardBusy} onClick={() => open('done')} title="Указать адрес объекта — без него задачу не закрыть">Указать адрес и завершить</button>}
      {canComplete && !addressTask && (t.submitsForReview
        ? <button type="button" className={primary} disabled={busy || boardBusy} onClick={() => open('done')} title="Отметить результат — задача уйдёт РОПу на проверку">Сдать на проверку</button>
        : <button type="button" className={secondary} disabled={busy || boardBusy} onClick={() => open('done')} title="Закрыть задачу самому, не дожидаясь менеджера">Завершить</button>)}
      {review && !t.canReview && <span className="text-[12.5px] text-[var(--color-text-muted)]">Менеджер завершил задачу — ждёт контроля постановщиком или РОПом. Написать — в чате.</span>}
      {!review && !canComplete && !canReturn && <span className="text-[12px] text-[var(--color-text-muted)]">Действий по задаче у вас нет — написать можно в чате.</span>}
    </div>
  );

  const left = (
    <>
      {rel && <RelatedSide rel={rel} dataUrl={relUrl} mockData={relMock} />}
      <div className={rel ? 'hidden' : 'contents'}>
      <ReturnedNote t={t} />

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
      </section>

      {t.body.trim() && (
        <section aria-label="Что сделать" className="min-w-0">
          <h3 className={`${h3} mb-2`}>Что сделать</h3>
          <p className="whitespace-pre-line break-words rounded-lg bg-[var(--color-bg-surface)] p-3">{t.body}</p>
        </section>
      )}

      {/* Сделка сейчас — те же поля, что у больших чеков (адрес, поставка, цели, комментарий…). */}
      {dw?.card ? <DealSection deal={dw.card} info={dw.info} clientUrl={null} />
        : dealQ.isLoading && !mock ? <div className="h-16 animate-pulse rounded-lg bg-[var(--color-bg-hover)]" aria-label="Загружаю сделку" />
        : dealQ.error ? <p className="text-xs text-[var(--color-text-muted)]">Сделку из Битрикса не получили: {(dealQ.error as Error).message}</p> : null}

      <section aria-label="Сделка: при постановке, сейчас и на проверке" className="flex min-w-0 flex-col gap-2">
        <h3 className={h3}>Сделка: при постановке · сейчас · на проверке</h3>
        {t.deal ? <DealSnapshotCard s={t.deal} note={<span className="text-[11px] text-[var(--color-text-muted)]">снимок при постановке, {fmtD(t.deal.at)}</span>} />
          : <p className="text-[var(--color-text-muted)]">Снимка сделки нет (#{t.dealId ?? '?'})</p>}
        {/* Сейчас: стадия из Битрикса/базы сделок — чтобы снимок при постановке не принимали за текущую стадию. */}
        {stageNow && (
          <div className={`flex min-w-0 flex-col gap-2 rounded-xl border p-3 ${stageMoved ? 'border-[var(--color-accent)] bg-[var(--color-accent-soft)]' : 'border-[var(--color-border)] bg-[var(--color-bg-surface)]'}`}>
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-[13px]">
              <span className="font-semibold">Сейчас:</span>
              {stageMoved && <><span className="break-words text-[var(--color-text-muted)] line-through decoration-1">{stageThen}</span><span aria-hidden className="text-[var(--color-text-muted)]">→</span></>}
              <b className={`break-words ${infoNow?.closed === 'won' ? 'text-[var(--color-positive)]' : infoNow?.closed === 'lost' ? 'text-[var(--color-negative)]' : 'text-[var(--color-text)]'}`}>{stageNow}</b>
              {!stageMoved && stageThen && <span className="text-[11.5px] text-[var(--color-text-muted)]">стадия с постановки не менялась</span>}
            </div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">Смены стадии с постановки</div>
            {stepsQ.isLoading ? <div className="h-8 animate-pulse rounded bg-[var(--color-bg-hover)]" aria-label="Загружаю историю стадий" />
              : stepsQ.isError ? (
                <p className="flex flex-wrap items-center gap-2 text-[12.5px] text-[var(--color-text-muted)]">
                  {(stepsQ.error as Error).message}
                  <button type="button" onClick={() => void stepsQ.refetch()} className="tap-target underline">Повторить</button>
                </p>
              ) : <StageTrail steps={stepsQ.data?.steps ?? []} since={t.createdAt} />}
          </div>
        )}
        {t.dealResult ? (
          <DealSnapshotCard s={t.dealResult} note={<span className="text-[11px] text-[var(--color-text-muted)]">снимок на проверке, {fmtD(t.dealResult.at)}</span>} />
        ) : (
          <p className="text-xs text-[var(--color-text-muted)]">К сроку ({fmtD(t.deadline)}) Задачник сам проверит сделку: сменила стадию, продана, проиграна или без движения.</p>
        )}
      </section>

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

      <TaskNote t={t} canEdit={canAssign} mock={mock} />
      <DeadlineHistory t={t} mock={mock} />
      </div>
    </>
  );

  return (
    <>
      <TaskerWindow t={t} onClose={onClose} blockEsc={mode !== null || fullClient !== null}
        nav={nav}
        aside={<TaskCard task={t} onOpen={() => {}} />}
        meta={<NextActivityLine deal={dw?.info ?? t.dealLive} className="text-[12px]" />}
        callsPane={
          <CallsAndAi hasClient={hasClient} contactId={ref.contactId} companyId={ref.companyId} mock={mock} aiCheck={null}
            calls={<CallsTab taskId={t.id} contactId={ref.contactId} companyId={ref.companyId} mock={mock}
              listUrl={`/api/tasker/tasks/${t.id}/calls`} transcribeBody={{ taskerTaskId: t.id }} since={t.createdAt} />} />
        }
        clientPane={hasClient ? (
          <ClientSummaryPanel contactId={ref.companyId ? null : ref.contactId} companyId={ref.companyId}
            fallbackName={stage?.client ?? null} enabled onOpenFull={tab => setFullClient(tab ?? 'overview')} />
        ) : (
          <p className="text-[var(--color-text-muted)]">{dealQ.isLoading && !mock ? 'Ищу заказчика сделки…' : 'У сделки нет заказчика — карточку клиента не открыть.'}</p>
        )}
        panelTitle={`${dealTitle} · ${cleanName(t.manager.name)}`}
        stripLabel="Задача по сделке"
        lead={<>
          {amountNow != null && amountNow > 0 && <span className="text-[17px] font-bold tabular-nums" title={dw || t.dealLive?.amount != null ? 'Сумма сделки сейчас' : 'Сумма сделки при постановке'}>{money(amountNow)}</span>}
          <span className="min-w-0 truncate font-semibold" title={dealTitle}>{dealTitle}</span>
          {dealUrl && (
            <a href={dealUrl} target="_blank" rel="noreferrer" title="Сделка в Битриксе"
              className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded px-1.5 text-[11.5px] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)]">
              Сделка № {t.dealId}<span aria-hidden>↗</span>
            </a>
          )}
          {/* Стадия СЕЙЧАС (как у больших): по нажатию — история стадий. Нет сделки «сейчас» — снимок с пометкой. */}
          {infoNow ? <StageBadge deal={infoNow} taskId={t.id} mock={mock} stagesUrl={stagesUrl} />
            : stage?.stage && <Chip cls={stage.stageType === 'lost' ? 'bg-[var(--color-negative-soft)] text-[var(--color-negative)]' : stage.stageType === 'sold' || stage.stageType === 'shipped' ? 'bg-[var(--color-positive)]/15 text-[var(--color-positive)]' : 'bg-[var(--color-bg-hover)] text-[var(--color-text)]'} title={`Стадия сделки${t.dealResult ? ' на проверке' : ' при постановке'}`}>{stage.stage}{t.dealResult ? ' · на проверке' : ' · при постановке'}</Chip>}
        </>}
        chips={t.verdict && <Chip cls={VERDICT_CLS[t.verdict]} title="Автопроверка сделки к сроку">{TASKER_VERDICT_LABELS[t.verdict]}</Chip>}
        people={<>
          {stage?.client && <span className="min-w-0 truncate">Клиент: <b className="font-medium text-[var(--color-text)]">{stage.client}</b></span>}
          {t.rop && executor?.person.id !== t.rop.id && <span className="min-w-0 truncate">РОП: {cleanName(t.rop.name)}</span>}
          <span className="min-w-0 truncate">Поставил: {cleanName(t.creator.name)}</span>
        </>}
        links={[
          ...(dealUrl ? [{ href: dealUrl, label: `Сделка № ${t.dealId} в Битриксе` }] : []),
          // Задача логистике (17.12): исходная задача БЧ / повторки и её карточка в Монолитике.
          ...(t.deal?.source ? [
            { href: t.deal.source.bitrixUrl, label: `${t.deal.source.board === 'big' ? 'Задача БЧ' : 'Задача повторки'} № ${t.deal.source.taskId} в Битриксе` },
            { href: t.deal.source.appPath, label: `Карточка ${t.deal.source.board === 'big' ? 'БЧ' : 'повторки'} в Монолитике` },
          ] : []),
        ]}
        actions={actions}
        tabs={{ related, active, onPick: setActive, lastSeenAt }}
        left={left}
        chat={<>
          {rel && <RelatedChat key={rel.id} rel={rel} dataUrl={relUrl} mockData={relMock} me={chat.data?.me ?? null} lastSeenAt={lastSeenAt} inject={null}
            className="h-[70dvh] lg:h-auto lg:min-h-0 lg:flex-1" />}
          {/* Чат этой задачи не размонтируем — недописанное сообщение остаётся. */}
          <div className={rel ? 'hidden' : 'contents'}>
            <TaskerChatPane t={t} mock={mock} chat={chat} lastSeenAt={lastSeenAt} emphasizeId={String(t.manager.id)} emphasizeLabel="ответ менеджера" />
          </div>
        </>} />

      {fullClient !== null && hasClient && (
        <CustomerCardLoader contactId={ref.contactId} companyId={ref.companyId} initialTab={fullClient} zIndex={70} onClose={() => setFullClient(null)} />
      )}

      <Modal open={mode !== null} onOpenChange={o => { if (!o && !busy) { setMode(null); setErr(null); } }}
        title={mode === 'accept' ? 'Принять работу' : mode === 'return' ? 'Вернуть на доработку' : addressTask ? 'Адрес объекта' : t.submitsForReview ? 'Сдать на проверку' : 'Завершить задачу'} desktopWidth="sm:max-w-xl">
        <div className="flex min-w-0 flex-col gap-3 text-[13px]">
          <p className="text-[12px] text-[var(--color-text-muted)]">
            {mode === 'done' && addressTask ? 'Адрес нужен для объектной цены на газобетон. После него задача закроется, а отдел «Газобетон» получит задачу сопроводить сделку. «Париж» — это самовывоз, не объект: нужен настоящий адрес.'
              : mode === 'accept' ? 'Работа принята — задача перейдёт в «Завершена» и закроется в Битриксе, комментарий уйдёт в задачу.'
              : mode === 'return' ? `Задача уйдёт менеджеру (${cleanName(t.manager.name)}) «На доработку», комментарий — в задачу. С новым сроком Задачник заново проверит сделку к нему.`
              : t.submitsForReview ? 'Результат уйдёт комментарием в задачу, она перейдёт в «Ждёт контроля». Закрывает задачу РОП — примет или вернёт на доработку.'
              : 'Закрыть задачу самому, не дожидаясь менеджера: что сделано — уйдёт комментарием в задачу.'}
          </p>
          {mode === 'done' && addressTask && (
            <label className="flex min-w-0 flex-col gap-1">
              <span className="text-[12px] font-medium text-[var(--color-text)]">Адрес объекта <span className="text-[var(--color-negative)]">*</span></span>
              <input value={address} onChange={e => { const v = e.target.value; setDraft(d => ({ ...d, address: v })); setErr(null); }} autoFocus
                placeholder="Город, улица, дом (или участок) объекта" aria-label="Адрес объекта" aria-required className={`${input} min-h-11`} />
              {t.objectAddress?.prefill && <span className="text-[11px] text-[var(--color-text-muted)]">Подставлен адрес из сделки — проверьте, тот ли это объект.</span>}
            </label>
          )}
          <TemplatesButton ctx={bigTemplateCtx(infoNow, t.executorBitrixId)} mock={mock} onInsert={x => { if (mode) setDraft(d => ({ ...d, [mode]: (d[mode] ?? '').trim() ? `${(d[mode] ?? '').trimEnd()}\n${x}` : x })); }} />
          <textarea value={comment} onChange={e => { const v = e.target.value; if (mode) setDraft(d => ({ ...d, [mode]: v })); }} rows={mode === 'done' && addressTask ? 2 : 4} autoFocus={!(mode === 'done' && addressTask)}
            placeholder={mode === 'done' && addressTask ? 'Комментарий (необязательно)' : mode === 'accept' ? 'Комментарий менеджеру (необязательно)' : mode === 'return' ? 'Что доделать (необязательно)' : t.submitsForReview ? 'Результат: что сделали по сделке (обязательно)' : 'Что сделано (обязательно)'}
            aria-label="Комментарий" className={`${input} min-h-[96px] resize-y`} />
          {mode === 'return' && (
            <DeadlineField label={`Новый срок (необязательно, сейчас ${fmtDT(t.deadline)})`} value={deadline} onChange={v => setDraft(d => ({ ...d, deadline: v }))} />
          )}
          {err && <p role="alert" className="text-[var(--color-negative)]">{err}</p>}
          <div className="flex min-w-0 flex-wrap justify-end gap-2">
            <button type="button" className={plainBtn} disabled={busy} onClick={() => { setMode(null); setErr(null); }}>Отмена</button>
            <button type="button" className={primary} disabled={busy || (mode === 'done' && (addressTask ? !address.trim() : !comment.trim()))} onClick={() => void submit()}>
              {busy ? 'Отправляю…' : mode === 'done' && addressTask ? 'Сохранить адрес и завершить' : mode === 'accept' ? 'Принять и закрыть' : mode === 'return' ? 'На доработку' : t.submitsForReview ? 'Сдать на проверку' : 'Завершить'}
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
}

// Мок (?mock=1): задачи сделки, как их увидит окно на «Тротуарная плитка» — задача БЧ, «есть дешевле», запрос логисту.
function mockRelated(t: TaskerTask): BigRelatedTask[] {
  const at = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  const who = (id: string, name: string) => ({ id, name });
  return [
    { id: 910001, title: `Большая сделка: ${t.deal?.title ?? 'сделка'}`, groupName: 'Задача БЧ', state: 'in_progress', responsible: who(String(t.manager.id), cleanName(t.manager.name)), changedAt: at(2), url: '#' },
    { id: 910002, title: 'Есть дешевле: плитка 1 сорт', groupName: 'Логисты', state: 'control', responsible: who('7', 'Балацырь Анна'), changedAt: at(20), url: '#' },
    { id: 910003, title: 'Запрос логисту: доставка на объект', groupName: 'Логисты', state: 'done', responsible: who('8', 'Петров Олег'), changedAt: at(50), url: '#' },
  ];
}
const MOCK_REL: Record<number, RelData> = {
  910001: { chat: [{ id: 1, authorId: '5', author: 'Осипов', at: new Date(Date.now() - 7200_000).toISOString(), text: 'Клиент ждёт доставку до пятницы — уточни у логистов.', system: false }], description: '', descriptionBb: '[B]Сумма:[/B] 907 314 ₽\n[B]Товар:[/B] тротуарная плитка' },
  910002: { chat: [{ id: 2, authorId: '7', author: 'Балацырь Анна', at: new Date(Date.now() - 72000_000).toISOString(), text: 'Нашли поставщика на 6% дешевле, 1 сорт.', system: false }], description: '', descriptionBb: '[B]Цена конкурента:[/B] 830 руб/м2\n[B]Комментарий:[/B] есть дешевле' },
  910003: { chat: [], description: '', descriptionBb: '[B]Адрес:[/B] Московская обл.\n[B]Оплата:[/B] безнал' },
};
