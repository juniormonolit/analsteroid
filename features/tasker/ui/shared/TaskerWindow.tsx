'use client';
// Окно задачи Задачника на общем каркасе больших чеков и повторки (ТЗ ai_docs/fresh_docs/tz/2026-12-07_unify-task-windows.md,
// собрание 07.12: «единый формат… делаем большую шторку, как в повторке»; Осипов: «задача — перейти со стрелочкой, как везде,
// а не кнопка снизу»). Раскладка — big-deals-kanban/ui/TaskWindow.tsx (TaskWindowBody, TaskStrip, LinksMenu), шторка —
// SlidePanel, шапка — по образцу RepeatTaskDrawer: строка 1 — что за задача, ↗ в Битрикс, статус, срок, «с … · N дн.»;
// строка 2 — «Исполнитель: Имя» крупно, кто ещё, «Ссылки». Ряд действий — одной строкой сверху «Работы»: первичное
// первым, редкое — в «⋯», формы — в Modal. Справа — чат задачи Битрикса (TaskerChatPane, /api/tasker/tasks/:id/chat —
// тот же для задач по сделке, практики и теории). Слоты (левая колонка, кнопки, кто в шапке) — у DealTaskPanel и
// MetricTaskDrawer.
import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Clock, CloudOff, MoreHorizontal } from 'lucide-react';
import { SlidePanel } from '@/components/ui/SlidePanel';
import { Popover } from '@/components/ui/Popover';
import { useAppMode } from '@/lib/hooks/useAppMode';
import { LinksMenu, TaskStrip, TaskWindowBody, type TaskPane } from '@/features/big-deals-kanban/ui/TaskWindow';
import { TaskThread, ThreadComposer, type MentionTarget } from '@/features/big-deals-kanban/ui/TaskThread';
import type { BigChatMessage } from '@/features/big-deals-kanban/engine/taskDetails';
import type { TaskerDealChatResponse } from '@/features/tasker/engine/dealChat';
import type { TaskerTask } from '../../types';
import { BOARD_COLUMN_LABELS, STATUS_COLOR, boardColumn, cleanName, executorOf, fmtD, fmtDT, isOverdue } from './format';
import { PostponeBadge } from './TaskControl';

// Кнопки ряда действий — те же, что у больших и повторки: первичная — заливка, остальные — акцентная рамка.
export const primaryBtn = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-4 text-[13px] font-semibold text-[var(--color-text-inverse)] shadow-sm hover:brightness-110 disabled:opacity-50';
export const secondaryBtn = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--color-accent)] bg-[var(--color-accent-soft)] px-3.5 text-[13px] font-medium text-[var(--color-accent)] hover:brightness-95 disabled:opacity-50';
export const plainBtn = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--color-border)] px-4 text-sm hover:bg-[var(--color-bg-hover)] disabled:opacity-50';
export const h3Cls = 'text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]';

/** Пункт меню «⋯». */
export interface MoreItem { label: string; onClick: () => void; disabled?: boolean; title?: string }

/** «⋯» — редкие действия (как у повторки). Пусто — кнопки нет. */
export function MoreMenu({ items }: { items: MoreItem[] }) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  const item = 'flex min-h-11 w-full items-center rounded px-2.5 text-left text-[13px] hover:bg-[var(--color-bg-hover)] disabled:opacity-50 sm:min-h-9';
  return (
    <Popover open={open} onOpenChange={setOpen} align="end" className="w-64 max-w-[calc(100vw-16px)] p-1"
      trigger={<button type="button" className={`${secondaryBtn} px-2.5`} aria-label="Ещё действия" title="Ещё действия"><MoreHorizontal size={16} /></button>}>
      <div className="flex flex-col">
        {items.map(m => (
          <button key={m.label} type="button" className={item} disabled={m.disabled} title={m.title} onClick={() => { setOpen(false); m.onClick(); }}>{m.label}</button>
        ))}
      </div>
    </Popover>
  );
}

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
export function TaskerChatPane({ t, mock, chat, emphasizeId, emphasizeLabel }: {
  t: TaskerTask; mock: boolean; chat: ReturnType<typeof useTaskerChat>;
  /** Чьи сообщения выделять (ответ исполнителя/менеджера). */
  emphasizeId?: string; emphasizeLabel?: string;
}) {
  const [mockSent, setMockSent] = useState<BigChatMessage[]>([]);
  const [warn, setWarn] = useState<string | null>(null);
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
    <section aria-label="Чат задачи" className="flex h-[70dvh] min-h-0 min-w-0 flex-col rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] lg:h-auto lg:min-h-0 lg:flex-1">
      {t.bitrixTaskId == null && !mock ? (
        <p className="p-3 text-[var(--color-text-muted)]">Чат появится, когда задача уйдёт в Битрикс.</p>
      ) : (
        <>
          {chat.error && <p className="px-3 pt-2 text-[var(--color-negative)]">{(chat.error as Error).message}</p>}
          <TaskThread messages={messages} viewerId={me} roles={roles} loading={chat.isLoading} thinDivider
            emphasize={emphasizeId ? { [emphasizeId]: emphasizeLabel ?? 'ответ' } : undefined}
            emptyText="Сообщений пока нет — отпишитесь здесь, что сделали, приложите ссылки" className="min-h-40 flex-1 px-3 py-2"
            onEdit={mock || chat.data?.legacy ? undefined : async (messageId, text) => {
              const r = await fetch(`/api/tasker/tasks/${t.id}/chat`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messageId, text }) });
              const j = await r.json().catch(() => ({}));
              if (!r.ok) { setWarn(j.error ?? `Ошибка ${r.status}`); return false; }
              setWarn(null);
              await chat.refetch();
              return true;
            }} />
          {warn && (
            <div role="alert" className="mx-3 mb-2 flex items-start justify-between gap-2 rounded-md bg-[var(--color-negative-soft)] px-2.5 py-1.5 text-[12px] text-[var(--color-negative)]">
              <span className="min-w-0 break-words">{warn}</span>
              <button type="button" onClick={() => setWarn(null)} aria-label="Скрыть" className="tap-target shrink-0">×</button>
            </div>
          )}
          <div className="border-t border-[var(--color-border)] p-2">
            <ThreadComposer compact mock={mock} mentions={mentions}
              placeholder={`Сообщение в задачу (${who}) — от вашего имени. @ — отметить`}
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
  );
}

/** Чип в строке 1 шапки. */
export function Chip({ cls, title, children }: { cls: string; title?: string; children: ReactNode }) {
  return <span className={`rounded px-1.5 py-0.5 text-[12px] font-medium ${cls}`} title={title}>{children}</span>;
}

/** Шторка окна задачи Задачника: шапка в две строки + плашки + «Работа» (слева блоки, справа чат). */
export function TaskerWindow({ t, panelTitle, lead, chips, people, links = [], banners, actions, left, chat, stripLabel, blockEsc, onClose }: {
  t: TaskerTask;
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
  blockEsc?: boolean;
  onClose: () => void;
}) {
  const [pane, setPane] = useState<TaskPane>('work');
  const [seg, setSeg] = useState<'chat' | 'task'>('task');
  // Внутри портала Битрикса задачу открываем в нём же (_top), иначе — новой вкладкой.
  const { isBitrixIframe } = useAppMode();
  const linkTarget = isBitrixIframe ? '_top' : '_blank';
  const col = boardColumn(t);
  const overdue = isOverdue(t);
  const ex = executorOf(t);
  const days = Math.max(0, Math.floor((Date.now() - Date.parse(t.createdAt)) / 86_400_000));
  const allLinks = [...(t.bitrixUrl ? [{ href: t.bitrixUrl, label: `Задача № ${t.bitrixTaskId ?? ''} в Битриксе` }] : []), ...links];
  return (
    <SlidePanel title={panelTitle} onClose={onClose} blockEsc={blockEsc}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col text-[13px] text-[var(--color-text)]">
        <div className="flex min-w-0 flex-col gap-1.5 border-b border-[var(--color-border)] px-4 py-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
            {lead}
            {/* «Открыть в Битриксе» — стрелкой в шапке, а не кнопкой внизу (Осипов 07.12, 53:28). */}
            {t.bitrixUrl && (
              <a href={t.bitrixUrl} target={linkTarget} rel="noreferrer" title="Задача в Битриксе"
                className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded px-1.5 text-[11.5px] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)]">
                Задача № {t.bitrixTaskId}<span aria-hidden>↗</span>
              </a>
            )}
            <span className="rounded px-1.5 py-0.5 text-[12px] font-semibold text-white" style={{ background: STATUS_COLOR[col] }} title="Статус задачи">{BOARD_COLUMN_LABELS[col]}</span>
            {chips}
            <span className={`inline-flex items-center gap-0.5 text-[12.5px] ${overdue ? 'font-semibold text-[var(--color-negative)]' : 'font-medium text-[var(--color-text)]'}`} title="Срок задачи">
              <Clock size={12} aria-hidden />{overdue ? 'просрочена: ' : 'срок '}{fmtDT(t.deadline)}
            </span>
            <span className="text-[12px]"><PostponeBadge t={t} /></span>
            <span className="text-[12.5px] font-medium text-[var(--color-text)]" title={`Задача поставлена ${fmtDT(t.createdAt)}`}>· с {fmtD(t.createdAt)} · {days} дн.</span>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px] text-[var(--color-text-secondary)]">
            {/* Исполнитель крупно — как в повторке (собрание 07.12, п. 1: «большие-большие имена»). */}
            {ex && (
              <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1"><span className="whitespace-nowrap">Исполнитель{ex.role && ex.role !== 'менеджер' ? ` · ${ex.role}` : ''}:</span>
                <b className="min-w-0 break-words text-[17px] font-semibold text-[var(--color-text)]">{cleanName(ex.person.name)}</b>
              </span>
            )}
            {people}
            {allLinks.length > 0 && <span className="ml-auto"><LinksMenu copyUrl={`/tasker?task=${t.id}`} links={allLinks} /></span>}
          </div>
          {t.syncState !== 'synced' && (
            <div className="flex items-start gap-2 rounded-lg bg-[var(--color-negative-soft)] px-3 py-1.5 text-[12.5px] text-[var(--color-negative)]">
              <CloudOff size={14} className="mt-0.5 shrink-0" aria-hidden />
              <span className="min-w-0 break-words">{t.syncState === 'pending' ? 'Задача ещё отправляется в Битрикс.' : `Не ушла в Битрикс: ${t.syncError ?? 'ошибка'}`}</span>
            </div>
          )}
          {banners}
        </div>
        <TaskWindowBody pane={pane} onPane={setPane} seg={seg} onSeg={setSeg}
          strip={t.bitrixUrl ? <TaskStrip main={{ label: stripLabel, person: ex ? cleanName(ex.person.name) : null, url: t.bitrixUrl }} related={[]} active="main" onPick={() => {}} lastSeenAt={null} /> : null}
          left={<>{actions}{left}</>}
          chat={chat} />
      </div>
    </SlidePanel>
  );
}
