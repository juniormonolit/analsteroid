'use client';
// «Сегодня» повторки (аудит 21.10: одна лента того, что РОПу решить сегодня) — на общем KanbanBoard (ТЗ 08.12 «единый
// канбан», этап 3): секция = колонка; пустые стандартные не показываем; свои колонки — общей группой справа с плиткой
// «+ Своя колонка» (одна реализация с БЧ и Задачником). Телефон — «одна колонка + чипы».
import { useState } from 'react';
import { X } from 'lucide-react';
import { KanbanBoard, type DragAttempt, type KanbanColumn } from '@/components/kanban/KanbanBoard';
import { KanbanNotice } from '@/components/kanban/KanbanPage';
import type { KanbanCard, TodaySection } from '../../engine/board';
import { AutoBrakButton } from '../AutoBrak';
import { customColumnParts } from '../CustomColumns';
import { noReplyOf } from '../taskState';
import { rub } from './format';
import { CardFor, type CardHandlers } from './RepeatCard';
import { useBoardExtras } from './context';

/** Встроенные секции «Сегодня» с автобраком — как TODAY_BRAK_KEYS в engine/autoBrak.ts (там — проверка на сервере). */
const TODAY_BRAK = new Set(['review', 'overdue', 'closing']);
const TONE: Record<string, string> = { control: '#e69138', overdue: 'var(--color-negative)', hide_request: '#bf9000', wrong_funnel: 'var(--color-negative)', review: '#e69138', closing: 'var(--color-accent)' };
/** Своих колонок — не больше 5 (как на сервере). */
const MAX_OWN = 5;

export function TodayBoard({ sections, h, custom, onDragAttempt }: {
  sections: TodaySection[];
  /** Попытка перетащить карточку — подсказка (dragAttemptText в RepeatBoardView). */
  onDragAttempt?: (a: DragAttempt) => void;
  h: CardHandlers;
  custom: {
    hidden: number[]; onAdd: () => void; onEdit: (s: TodaySection) => void; onChanged: () => void;
    ask: (title: string, text: string, run: () => Promise<void>) => void; fail: (msg: string) => void;
  } | null;
}) {
  const { notes, notesReady, gone } = useBoardExtras();
  const [noReplyOnly, setNoReplyOnly] = useState(false);
  const filled = sections.filter(s => s.total > 0 || s.custom);
  const std = filled.filter(s => !s.custom);
  const mine = custom ? filled.filter(s => s.custom) : [];
  const ownCount = sections.filter(s => s.custom?.own).length;
  // Автобрак секции (13.11): встроенные — `today:<key>` (только TODAY_BRAK_KEYS), свои — `custom:<id>`.
  const abKey = (sec: TodaySection) => (sec.custom ? sec.key : TODAY_BRAK.has(sec.key) ? `today:${sec.key}` : null);
  const abBtn = (sec: TodaySection) => { const k = abKey(sec); return k && h.onAutoBrak ? <AutoBrakButton hidden={h.brakHidden[k] ?? 0} onClick={() => h.onAutoBrak!(k, sec.title)} /> : null; };
  // «Ждут приёмки»: решённые в окне задачи — сразу прочь (п. 10), быстрый фильтр «без ответа» (п. 5).
  const isNoReply = (c: KanbanCard) => noReplyOf(c, { note: notes[String(c.task?.id ?? '')] ?? null, loaded: notesReady }) === true;
  const live = (sec: TodaySection) => (sec.key === 'control' ? sec.cards.filter(c => !c.task || !gone.has(c.task.id)) : sec.cards);
  const more = (sec: TodaySection) => (sec.total > sec.cards.length ? `Показаны первые ${sec.cards.length} из ${rub.format(sec.total)} — остальные на доске через «Фильтры»` : null);

  const columns: KanbanColumn<KanbanCard>[] = std.map(sec => {
    const list = live(sec);
    const n = sec.key === 'control' && notesReady ? list.filter(isNoReply).length : 0;
    return {
      key: sec.key,
      title: sec.title,
      hint: sec.hint,
      color: TONE[sec.key] ?? 'var(--color-accent)',
      items: sec.key === 'control' && noReplyOnly ? list.filter(isNoReply) : list,
      count: sec.total,
      headerExtra: abBtn(sec),
      headerSub: sec.key === 'control' && notesReady && (n > 0 || noReplyOnly) ? (
        <button type="button" aria-pressed={noReplyOnly} onClick={() => setNoReplyOnly(v => !v)}
          title="Сданы без единого сообщения исполнителя в чате задачи"
          className={`mt-1 inline-flex min-h-9 items-center gap-1 rounded-full border px-2.5 text-[12px] font-semibold ${noReplyOnly ? 'border-[var(--color-negative)] bg-[var(--color-negative)] text-[var(--color-text-inverse)]' : 'border-[var(--color-negative)] text-[var(--color-negative)] hover:bg-[var(--color-negative-soft)]'}`}>
          без ответа · {n}{noReplyOnly && <X size={12} aria-hidden />}
        </button>
      ) : null,
      more: more(sec),
    };
  });
  const customCols: KanbanColumn<KanbanCard>[] = custom ? mine.map(sec => {
    const p = customColumnParts(sec, { hidden: custom.hidden, onEdit: () => custom.onEdit(sec), onChanged: custom.onChanged, ask: custom.ask, fail: custom.fail });
    return {
      key: sec.key, title: sec.title, hint: p.hint, color: 'var(--color-accent)', items: sec.cards, count: sec.total,
      headerExtra: <>{p.extra}{abBtn(sec)}</>, headerSub: p.sub, menu: p.menu, emptyText: 'Сейчас никто не подходит.', more: more(sec),
    };
  }) : [];
  const alertsOf = new Map<string, Record<string, string>>(mine.map(s => [s.key, s.custom?.alerts ?? {}]));

  if (!filled.length && !custom) return <div className="px-4 pt-3 sm:px-6"><KanbanNotice>На сегодня решать нечего — всё разобрано.</KanbanNotice></div>;
  return (
    <KanbanBoard<KanbanCard, string>
      columns={columns}
      custom={custom ? { columns: customCols, onAdd: custom.onAdd, addDisabled: ownCount >= MAX_OWN, addHint: 'Своя колонка: заказчики по вашим условиям' } : null}
      itemKey={c => c.clientKey}
      width="wide"
      ariaLabel="Что решить сегодня"
      onDragAttempt={onDragAttempt}
      renderCard={(c, ctx) => {
        // Тревога своей колонки (Fable): флаг — у секции, не у карточки (карточка бывает в нескольких секциях).
        const why = alertsOf.get(ctx.column)?.[c.clientKey];
        return why ? (
          <div className="flex flex-col gap-1 rounded-lg ring-2 ring-[#cc0000]">
            <span className="rounded-t-lg bg-[#f4cccc] px-2 py-0.5 text-[11px] font-bold text-[#990000]">{why}</span>
            <CardFor c={c} h={h} />
          </div>
        ) : <CardFor c={c} h={h} />;
      }} />
  );
}
