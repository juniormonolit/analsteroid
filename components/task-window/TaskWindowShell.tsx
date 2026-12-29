'use client';
// Окно задачи целиком — одно на большие, повторку и Задачник (ТЗ 07.12 «единое окно» шаг 1, ТЗ 08.12 «единый канбан»
// этап 1). SlidePanel (≈80% ширины, на телефоне — весь экран; слева может быть приклеена карточка доски) + шапка в две
// строки по одной схеме + плашки + ряд действий + тело TaskWindowBody («Работа · Звонки и ИИ · Клиент»).
// Раздел передаёт только слоты: что в шапке, какие кнопки, что слева, чей чат.
//  • строка 1: сумма · заголовок (клиент или тема) · чипы (стадия, сделка ↗, статус, вердикт…) · срок · meta («с … · N дн.»);
//  • строка 2: клиент/телефон · «Исполнитель: Имя» КРУПНО (собрание 07.12, п. 1: «большие-большие имена») · кто ещё · «Ссылки».
//  • перед строкой 1 — «← Предыдущая» и «Недавние задачи» (этап 5, ./TaskNav + ./recent): раздел передаёт track.
import { useState, type ReactNode } from 'react';
import { Clock, Pencil } from 'lucide-react';
import { SlidePanel } from '@/components/ui/SlidePanel';
import { LinksMenu, TaskWindowBody, type TaskPane } from './TaskWindow';
import { TaskNav } from './TaskNav';
import type { TaskRef } from './recent';

export type TaskSeg = 'chat' | 'task';

/** Состояние окна: вкладка («Работа / Звонки и ИИ / Клиент») и на узком экране — «Чат | Задача». Снаружи — чтобы
 *  раздел мог переключать (ИИ-оценка → «спросить в чате», клик по клиенту → «Клиент»). */
export function useTaskWindowNav(initialSeg: TaskSeg = 'chat') {
  const [pane, setPane] = useState<TaskPane>('work');
  const [seg, setSeg] = useState<TaskSeg>(initialSeg);
  return { pane, setPane, seg, setSeg };
}
export type TaskWindowNav = ReturnType<typeof useTaskWindowNav>;

export function TaskWindowShell({ panelTitle, onClose, blockEsc, aside, nav, track, star, amount, heading, badges, deadline, meta, clientLine, executor, people, links,
  banner, actions, hideActions = false, strip, left, chat, callsPane, clientPane }: {
  /** Заголовок шторки (для скринридера и шапки SlidePanel). */
  panelTitle: string;
  onClose: () => void;
  /** Поверх открыто другое окно (карточка клиента, модалка) — Esc не закрывает шторку. */
  blockEsc?: boolean;
  /** Карточка доски, приклеенная слева (от 1280px). */
  aside?: ReactNode;
  nav: TaskWindowNav;
  /** Какая задача открыта — для «← Предыдущая» и «Недавних» (раздел, id, заголовок с экрана; без телефонов).
   *  null/нет — кнопок нет. */
  track?: TaskRef | null;
  /** Строка 1 после навигации — звёздочка «в избранное» доски (features/kanban-marks, 16.12). */
  star?: ReactNode;
  /** Строка 1 — сумма жирно (нет / 0 — не показываем). */
  amount?: string | null;
  /** Строка 1 — что за задача: клиент, тема, товарная группа. */
  heading?: ReactNode;
  /** Строка 1 — чипы: стадия, сделка ↗, статус, вердикт, «просрочена»… */
  badges?: ReactNode;
  /** Срок задачи (уже отформатирован); overdue — «просрочена:» красным. */
  deadline?: { text: string; overdue: boolean; /** Перенести срок — дата в шапке становится кнопкой. */ onEdit?: () => void } | null;
  /** Строка 1 после срока: «· с 08.12 · 3 дн.», «дело на», перенос срока. */
  meta?: ReactNode;
  /** Строка 2 — клиент ↗, телефон. */
  clientLine?: ReactNode;
  /** Строка 2 — исполнитель крупно; role — «· РОП», «· тренер». */
  executor?: { name: string; role?: string | null } | null;
  /** Строка 2 после исполнителя — по сделке, менеджер, поставил… */
  people?: ReactNode;
  /** «Ссылки» в конце строки 2: копировать ссылку на окно + ссылки в Битрикс. null — меню нет. */
  links?: { copyUrl: string; links: { href: string; label: string }[] } | null;
  /** Плашки под шапкой («закрыта без ответа», «не ушла в Битрикс», «вернули на доработку»). */
  banner?: ReactNode;
  /** Ряд действий (ActionBar) — первым в левой колонке. */
  actions?: ReactNode;
  /** Скрыть ряд действий, не размонтируя (открыта связанная задача — черновики форм живут). */
  hideActions?: boolean;
  strip?: ReactNode;
  left: ReactNode;
  chat: ReactNode;
  /** «Звонки и ИИ»; нет — вкладки нет. */
  callsPane?: ReactNode;
  /** «Клиент»; нет — вкладки нет. */
  clientPane?: ReactNode;
}) {
  return (
    <SlidePanel title={panelTitle} onClose={onClose} blockEsc={blockEsc} aside={aside}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col text-[13px] text-[var(--color-text)]">
        <div className="flex min-w-0 flex-col gap-1.5 border-b border-[var(--color-border)] px-4 py-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
            {track && <TaskNav current={track} />}
            {star}
            {amount && <span className="text-[17px] font-bold tabular-nums">{amount}</span>}
            {heading}
            {badges}
            {deadline?.onEdit ? (
              <button type="button" onClick={deadline.onEdit} title="Перенести срок задачи"
                className={`tap-target inline-flex items-center gap-1 rounded border border-dashed border-current px-1.5 py-0.5 text-[12.5px] hover:bg-[var(--color-bg-hover)] ${deadline.overdue ? 'font-semibold text-[var(--color-negative)]' : 'font-medium text-[var(--color-text)]'}`}>
                <Clock size={12} aria-hidden />{deadline.overdue ? 'просрочена: ' : 'срок '}{deadline.text}<Pencil size={11} aria-hidden />
              </button>
            ) : deadline && (
              <span className={`inline-flex items-center gap-0.5 text-[12.5px] ${deadline.overdue ? 'font-semibold text-[var(--color-negative)]' : 'font-medium text-[var(--color-text)]'}`} title="Срок задачи">
                <Clock size={12} aria-hidden />{deadline.overdue ? 'просрочена: ' : 'срок '}{deadline.text}
              </span>
            )}
            {meta}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px] text-[var(--color-text-secondary)]">
            {clientLine}
            {executor && (
              <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1">
                <span className="whitespace-nowrap">Исполнитель{executor.role ? ` · ${executor.role}` : ''}:</span>
                <b className="min-w-0 break-words text-[17px] font-semibold text-[var(--color-text)]">{executor.name}</b>
              </span>
            )}
            {people}
            {links && <span className="ml-auto"><LinksMenu copyUrl={links.copyUrl} links={links.links} /></span>}
          </div>
          {banner}
        </div>
        <TaskWindowBody pane={nav.pane} onPane={nav.setPane} seg={nav.seg} onSeg={nav.setSeg} strip={strip}
          left={<>
            {actions && <div className={hideActions ? 'hidden' : 'contents'}>{actions}</div>}
            {left}
          </>}
          chat={chat} calls={callsPane} client={clientPane} />
      </div>
    </SlidePanel>
  );
}
