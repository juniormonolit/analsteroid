'use client';
// Окно задачи Задачника на общем каркасе больших чеков и повторки (ТЗ ai_docs/fresh_docs/tz/2026-12-07_unify-task-windows.md,
// собрание 07.12: «единый формат… делаем большую шторку, как в повторке»; Осипов: «задача — перейти со стрелочкой, как везде,
// а не кнопка снизу»). Раскладка — big-deals-kanban/ui/TaskWindow.tsx (TaskWindowBody, TaskStrip, LinksMenu), шторка —
// SlidePanel, шапка — по образцу RepeatTaskDrawer: строка 1 — что за задача, ↗ в Битрикс, статус, срок, «с … · N дн.»;
// строка 2 — «Исполнитель: Имя» крупно, кто ещё, «Ссылки». Ряд действий — одной строкой сверху «Работы»: первичное
// первым, редкое — в «⋯», формы — в Modal. Справа — чат задачи Битрикса (TaskerChatPane, /api/tasker/tasks/:id/chat —
// тот же для задач по сделке, практики и теории). Слоты (левая колонка, кнопки, кто в шапке) — у DealTaskPanel и
// MetricTaskDrawer.
import { TemplatesPanel } from '@/components/templates/TemplatesPicker';
import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CloudOff } from 'lucide-react';
import { useAppMode } from '@/lib/hooks/useAppMode';
import { TaskStrip } from '@/components/task-window/TaskWindow';
import type { MentionTarget } from '@/components/task-window/TaskThread';
import { TaskChatPane } from '@/components/task-window/TaskChatPane';
import { TaskWindowShell, useTaskWindowNav } from '@/components/task-window/TaskWindowShell';
import { primaryBtn, secondaryBtn } from '@/components/task-window/ActionBar';
import type { BigChatMessage } from '@/features/big-deals-kanban/engine/taskDetails';
import type { BigRelatedTask } from '@/features/big-deals-kanban/engine/types';
import type { TaskerDealChatResponse } from '@/features/tasker/engine/dealChat';
import type { TaskerTask, TaskerTemplatesResponse } from '../../types';
import { BOARD_COLUMN_LABELS, STATUS_COLOR, boardColumn, cleanName, executorOf, fmtD, fmtDT, isOverdue } from './format';
import { PostponeBadge } from './TaskControl';
import { BxLink } from '@/components/task-window/Section';

// Кнопки ряда действий и «⋯» — общие для всех окон задачи (components/task-window/ActionBar, ТЗ 08.12, этап 1).
export { primaryBtn, secondaryBtn };
export { MoreMenu, ActionBar, type MoreItem, type ActionItem } from '@/components/task-window/ActionBar';
export const plainBtn = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--color-border)] px-4 text-sm hover:bg-[var(--color-bg-hover)] disabled:opacity-50';
export const h3Cls = 'text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]';

/** Строка «Ключ … значение» в блоках левой колонки. */
export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3 py-1.5">
      <span className="shrink-0 text-[var(--color-text-muted)]">{label}</span>
      <span className="min-w-0 text-right tabular-nums text-[var(--color-text)]">{children}</span>
    </div>
  );
}

/** Лента чата задачи Битрикса (общая для всех видов задач Задачника). */
export function useTaskerChat(t: TaskerTask, mock: boolean) {
  return useQuery<TaskerDealChatResponse>({
    queryKey: ['tasker-deal-chat', t.id, mock],
    enabled: mock || t.bitrixTaskId != null,
    queryFn: async () => {
      if (mock) {
        const ex = executorOf(t)?.person ?? t.manager;
        return {
          me: '1', results: [], messages: [
            { id: 1, authorId: String(t.creator.id), author: t.creator.name, at: t.createdAt, text: t.kind === 'deal' ? 'Позвони клиенту, уточни сроки и вышли счёт.' : 'Разберите с менеджером сделки по теме, отпишитесь, что нашли.', system: false },
            { id: 2, authorId: String(ex.id), author: ex.name, at: new Date(Date.now() - 3600_000).toISOString(), text: t.kind === 'deal' ? 'Созвонился: объект стоит до весны, счёт выслал, перезвоню 10.12.' : 'Разобрали 12 сделок, по 4 — нет ЛПР, ссылка на таблицу: https://example.ru/sheet', system: false },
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

/** Чат задачи справа: лента + ввод от имени смотрящего. Файлы в задачу пока не уходят (как было в DealTaskPanel). */
export function TaskerChatPane({ t, mock, chat, emphasizeId, emphasizeLabel, lastSeenAt = null }: {
  t: TaskerTask; mock: boolean; chat: ReturnType<typeof useTaskerChat>;
  /** Прошлое открытие задачи смотрящим — разделитель «новое с прошлого раза» (миграция 323). */
  lastSeenAt?: string | null;
  /** Чьи сообщения выделять (ответ исполнителя/менеджера). */
  emphasizeId?: string; emphasizeLabel?: string;
}) {
  const [mockSent, setMockSent] = useState<BigChatMessage[]>([]);
  const me = chat.data?.me ?? null;
  const messages = chat.data ? [...chat.data.messages, ...mockSent] : null;
  const ex = executorOf(t);
  const roles: Record<string, string> = {};
  const mentions: MentionTarget[] = [];
  const add = (id: number | string | undefined, name: string | undefined, role: string) => {
    if (id == null || !name) return;
    const k = String(id);
    roles[k] ??= role;
    if (k !== me && !mentions.some(m => m.id === k)) mentions.push({ id: k, name: cleanName(name), role });
  };
  if (ex) add(ex.person.id, ex.person.name, ex.role === 'менеджер' ? 'менеджер' : 'исполнитель');
  add(t.manager.id, t.manager.name, 'менеджер');
  add(t.creator.id, t.creator.name, 'постановщик');
  if (t.rop) add(t.rop.id, t.rop.name, 'РОП');
  const who = ex ? cleanName(ex.person.name) : cleanName(t.manager.name);
  return (
    <TaskChatPane messages={messages} me={me} roles={roles} loading={chat.isLoading} thinDivider lastSeenAt={lastSeenAt}
      notice={t.bitrixTaskId == null && !mock ? 'Чат появится, когда задача уйдёт в Битрикс.' : null}
      error={chat.error ? (chat.error as Error).message : null}
      emphasize={emphasizeId ? { [emphasizeId]: emphasizeLabel ?? 'ответ' } : undefined}
      emptyText="Сообщений пока нет — отпишитесь здесь, что сделали, приложите ссылки"
      onEdit={mock || chat.data?.legacy ? undefined : async (messageId, text) => {
        const r = await fetch(`/api/tasker/tasks/${t.id}/chat`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messageId, text }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
        await chat.refetch();
      }}
      composer={{
        compact: false, mock, mentions, draftKey: `tasker:${t.id}`,
        // «Шаблоны»: общая библиотека «Мои шаблоны» с тегами (18.12) и над ней — шаблоны Задачника по теме задачи
        // (у задачи по сделке — тема «Сделка»), ТЗ 08.12, этап 2.
        templates: (insert, close) => (
          <TemplatesPanel mock={mock} onInsert={insert} onClose={close} ctx={t.executorBitrixId ? { managerId: t.executorBitrixId } : null}
            extra={<TaskerComposerTemplates metricId={t.metricId} mock={mock} onInsert={x => { insert(x); close(); }} />} />
        ),
        placeholder: `Сообщение в задачу (${who}) — от вашего имени. @ — отметить`,
        onSend: async (text, attachments) => {
          if (mock) { setMockSent(m => [...m, { id: Date.now(), authorId: me ?? 'me', author: 'Вы', at: new Date().toISOString(), text, system: false }]); return; }
          if (text.trim()) {
            const r = await fetch(`/api/tasker/tasks/${t.id}/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
            const j = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
            await chat.refetch();
          }
          return attachments.length ? ['Файлы из Задачника в задачу пока не уходят — приложите их в чате задачи в Битриксе'] : undefined;
        },
      }} />
  );
}

/** «Шаблоны» в композере чата: тексты шаблонов Задачника по теме задачи (GET /api/tasker/templates?metricId). */
function TaskerComposerTemplates({ metricId, mock, onInsert }: { metricId: string; mock: boolean; onInsert: (text: string) => void }) {
  const q = useQuery<TaskerTemplatesResponse>({
    queryKey: ['tasker-templates', metricId, mock],
    queryFn: async () => {
      if (mock) return { templates: [{ id: 1, metricId, title: 'Разбор сделок', body: 'Разберите с менеджером 10 последних сделок по теме: где потеряли клиента, что сказать иначе.', sortOrder: 1 }] };
      const r = await fetch(`/api/tasker/templates?metricId=${encodeURIComponent(metricId)}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return j as TaskerTemplatesResponse;
    },
    staleTime: 10 * 60_000,
  });
  // Тихо пропадает, если по теме шаблонов нет или они не загрузились: ниже всё равно общая библиотека.
  const list = q.data?.templates ?? [];
  if (!list.length) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-[11.5px] text-[var(--color-text-muted)]">По теме задачи:</span>
      {list.map(x => (
        <button key={x.id} type="button" onClick={() => onInsert(stripTemplate(x.body))} title={stripTemplate(x.body)}
          className="flex min-h-11 min-w-0 flex-col items-start rounded-md px-2 py-1.5 text-left hover:bg-[var(--color-bg-hover)]">
          <span className="text-[13px] font-medium">{x.title}</span>
          <span className="line-clamp-2 min-w-0 text-[12px] text-[var(--color-text-muted)]">{stripTemplate(x.body)}</span>
        </button>
      ))}
    </div>
  );
}
/** Тело шаблона — обычным текстом: без BB-кодов и картинок (в чат задачи уходит текст). */
const stripTemplate = (b: string) => b.replace(/\[img[^\]]*\][^[]*\[\/img\]/gi, '').replace(/\[\/?[a-z]+(=[^\]]*)?\]/gi, '').trim();

/** Чип в строке 1 шапки. */
export function Chip({ cls, title, children }: { cls: string; title?: string; children: ReactNode }) {
  return <span className={`rounded px-1.5 py-0.5 text-[12px] font-medium ${cls}`} title={title}>{children}</span>;
}

/** Шторка окна задачи Задачника: шапка в две строки + плашки + «Работа» (слева блоки, справа чат). */
export function TaskerWindow({ t, panelTitle, lead, chips, people, links = [], banners, actions, left, chat, stripLabel, blockEsc, onClose, aside, callsPane, clientPane, meta, nav: navProp, tabs }: {
  t: TaskerTask;
  /** Карточка доски, приклеенная слева (от 1280 px) — как у больших и повторки (ТЗ 08.12, этап 2). */
  aside?: ReactNode;
  /** «Звонки и ИИ» / «Клиент» — у задач по сделке. */
  callsPane?: ReactNode;
  clientPane?: ReactNode;
  /** Добавка в строку 1 после «с … · N дн.» («дело на»). */
  meta?: ReactNode;
  /** Состояние вкладок снаружи (переключать «Клиент» по клику в шапке). */
  nav?: ReturnType<typeof useTaskWindowNav>;
  panelTitle: string;
  /** Начало строки 1: сумма, название (тема / сделка). */
  lead: ReactNode;
  /** Чипы строки 1 после статуса (тип, вердикт, «просрочена», «без отчёта»…). */
  chips?: ReactNode;
  /** Строка 2 после «Исполнитель:» — менеджер, РОП, поставил, клиент. */
  people?: ReactNode;
  /** Ссылки в «Ссылки» помимо задачи (сделка и т.п.). */
  links?: { href: string; label: string }[];
  banners?: ReactNode;
  actions: ReactNode;
  left: ReactNode;
  chat: ReactNode;
  /** Подпись вкладки над чатом. */
  stripLabel: string;
  /** Другие задачи сделки вкладками рядом с этой (как в окне БЧ, 17.12); выбрана не эта — ряд действий прячется. */
  tabs?: { related: BigRelatedTask[]; active: number | 'main'; onPick: (k: number | 'main') => void; lastSeenAt: string | null };
  blockEsc?: boolean;
  onClose: () => void;
}) {
  const ownNav = useTaskWindowNav('task');
  const nav = navProp ?? ownNav;
  // Внутри портала Битрикса задачу открываем в нём же (_top), иначе — новой вкладкой.
  const { isBitrixIframe } = useAppMode();
  const linkTarget = isBitrixIframe ? '_top' : '_blank';
  const col = boardColumn(t);
  const overdue = isOverdue(t);
  const ex = executorOf(t);
  const days = Math.max(0, Math.floor((Date.now() - Date.parse(t.createdAt)) / 86_400_000));
  const allLinks = [...(t.bitrixUrl ? [{ href: t.bitrixUrl, label: `Задача № ${t.bitrixTaskId ?? ''} в Битриксе` }] : []), ...links];
  return (
    <TaskWindowShell panelTitle={panelTitle} onClose={onClose} blockEsc={blockEsc} nav={nav} track={{ section: 'tasker', id: t.id, title: panelTitle }} aside={aside} callsPane={callsPane} clientPane={clientPane}
      heading={<>
        {lead}
        {/* «Открыть в Битриксе» — стрелкой в шапке, а не кнопкой внизу (Осипов 07.12, 53:28). */}
        <BxLink href={t.bitrixUrl} target={linkTarget} title="Задача в Битриксе">Задача № {t.bitrixTaskId}</BxLink>
      </>}
      badges={<>
        <span className="rounded px-1.5 py-0.5 text-[12px] font-semibold text-white" style={{ background: STATUS_COLOR[col] }} title="Статус задачи">{BOARD_COLUMN_LABELS[col]}</span>
        {chips}
      </>}
      deadline={{ text: fmtDT(t.deadline), overdue }}
      meta={<>
        <span className="text-[12px]"><PostponeBadge t={t} /></span>
        <span className="text-[12.5px] font-medium text-[var(--color-text)]" title={`Задача поставлена ${fmtDT(t.createdAt)}`}>· с {fmtD(t.createdAt)} · {days} дн.</span>
        {meta}
      </>}
      executor={ex ? { name: cleanName(ex.person.name), role: ex.role && ex.role !== 'менеджер' ? ex.role : null } : null}
      people={people}
      links={allLinks.length > 0 ? { copyUrl: `/tasker?task=${t.id}`, links: allLinks } : null}
      banner={<>
        {t.syncState !== 'synced' && (
          <div className="flex items-start gap-2 rounded-lg bg-[var(--color-negative-soft)] px-3 py-1.5 text-[12.5px] text-[var(--color-negative)]">
            <CloudOff size={14} className="mt-0.5 shrink-0" aria-hidden />
            <span className="min-w-0 break-words">{t.syncState === 'pending' ? 'Задача ещё отправляется в Битрикс.' : `Не ушла в Битрикс: ${t.syncError ?? 'ошибка'}`}</span>
          </div>
        )}
        {banners}
      </>}
      actions={actions}
      hideActions={!!tabs && tabs.active !== 'main'}
      strip={t.bitrixUrl ? <TaskStrip main={{ label: stripLabel, person: ex ? cleanName(ex.person.name) : null, url: t.bitrixUrl }}
        related={tabs?.related ?? []} active={tabs?.active ?? 'main'} onPick={tabs?.onPick ?? (() => {})} lastSeenAt={tabs?.lastSeenAt ?? null} /> : null}
      left={left}
      chat={chat} />
  );
}
