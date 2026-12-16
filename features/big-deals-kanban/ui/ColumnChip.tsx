'use client';
// Колонка задачи в шапке окна — чипом со списком (собрание 14.12, Сергей: «⋯ → Перенести в колонку» неудобно). Нажал
// чип «Проверить ▾» → список колонок общей сетки (тот же, что был в «Перенести в колонку»: все колонки, кроме текущей),
// выбрал — задача переехала (POST action move). Закрывающие колонки («Не продано») — с прежним подтверждением.
// Список — Popover (правило 4: на телефоне Radix сам прижимает к краям). Без права управлять — чип без списка.
// Только колонки ПРОЕКТА задачи (16.12, «А колонка есть»: чип показывал все 13 колонок общей сетки, а в 5 из 6 проектов
// БЧ части стадий нет — «Нет ответа от логиста», «Подтверждённая бронь» и др. есть только в «Большие сделки ОС»; выбор
// такой колонки давал ошибку). Каких колонок нет в проекте — подпись внизу списка.
import { useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { Popover } from '@/components/ui/Popover';
import { AUTO_COMPLETE_COLUMNS, BIG_COLUMNS, BIG_DEALS_GROUPS, type BigColumnKey } from '../engine/config';
import type { BigTaskCard } from '../engine/types';
import { columnsForGroup } from '../engine/columns';
import { postBigAction } from './TaskDrawerShared';
import { ConfirmCloseModal } from './MassCloseModal';

export function ColumnChip({ card, canMove, mock = false, onChanged, allowed }: {
  card: BigTaskCard; canMove: boolean; mock?: boolean; onChanged: (card?: BigTaskCard) => void;
  /** Колонки, стадии которых есть в проекте задачи (BigColumnData.groupIds с доски). Нет — все (доска ещё не пришла). */
  allowed?: readonly BigColumnKey[] | null;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [pending, setPending] = useState<BigColumnKey | null>(null);
  const cur = BIG_COLUMNS.find(c => c.key === card.column);
  const title = cur?.title ?? card.stageTitle;
  const closed = card.state === 'done';
  const { shown, missing } = columnsForGroup(allowed, card.column);
  const project = BIG_DEALS_GROUPS.find(g => g.id === card.groupId)?.name ?? 'этом проекте';

  const move = async (column: BigColumnKey) => {
    setBusy(true); setErr(null);
    try {
      if (mock) { await new Promise(r => setTimeout(r, 300)); onChanged({ ...card, column, stageTitle: BIG_COLUMNS.find(c => c.key === column)?.title ?? card.stageTitle, daysInColumn: 0 }); }
      else { const r = await postBigAction({ taskId: card.id, type: 'move', column }); onChanged(r.card); }
      setOpen(false);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); setOpen(true); }
    finally { setBusy(false); setPending(null); }
  };
  const pick = (column: BigColumnKey) => {
    if (column === card.column || busy) return;
    if (AUTO_COMPLETE_COLUMNS.has(column) && !closed) { setOpen(false); setPending(column); }
    else void move(column);
  };

  const chip = (
    <span className="inline-flex min-w-0 items-center gap-1.5 rounded border border-[var(--color-border)] px-2 py-0.5 text-[12.5px] font-semibold text-[var(--color-text)]">
      <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: `#${cur?.color ?? '6b7280'}` }} />
      <span className="min-w-0 truncate">{title}</span>
      {canMove && <ChevronDown size={12} className="shrink-0 opacity-70" aria-hidden />}
    </span>
  );
  if (!canMove) return <span className="inline-flex min-h-8 min-w-0 items-center" title={`Колонка канбана · ${card.daysInColumn} дн.`}>{chip}</span>;

  return (
    <>
      <Popover open={open} onOpenChange={o => { setOpen(o); if (!o) setErr(null); }} align="start" className="w-72 max-w-[calc(100vw-16px)] p-1"
        trigger={
          <button type="button" title="Колонка канбана — нажмите, чтобы перенести задачу" aria-label={`Колонка «${title}», перенести`}
            className="inline-flex min-h-8 min-w-0 max-w-full items-center rounded text-left hover:opacity-80">{chip}</button>
        }>
        <div className="px-2 pb-1 pt-1.5 text-[11.5px] text-[var(--color-text-muted)]">Перенести в колонку</div>
        <div className="max-h-[60dvh] overflow-y-auto overflow-x-hidden">
          {shown.map(c => {
            const on = c.key === card.column;
            const closes = AUTO_COMPLETE_COLUMNS.has(c.key) && !closed;
            return (
              <button key={c.key} type="button" disabled={busy} onClick={() => pick(c.key)} aria-current={on ? 'true' : undefined}
                className={`flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-sm disabled:opacity-60 ${on ? 'bg-[var(--color-accent-soft)] font-medium' : 'hover:bg-[var(--color-bg-hover)]'}`}>
                <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: `#${c.color}` }} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[var(--color-text)]">{c.title}</span>
                  {(closes || c.hint) && <span className={`block truncate text-[11px] ${closes ? 'text-[var(--color-negative)]' : 'text-[var(--color-text-muted)]'}`}>{closes ? 'закроет задачу' : c.hint}</span>}
                </span>
                {on && <Check size={14} className="shrink-0 text-[var(--color-accent)]" aria-label="текущая" />}
              </button>
            );
          })}
        </div>
        {missing.length > 0 && (
          <p className="border-t border-[var(--color-border)] px-2 pb-1 pt-1.5 text-[11.5px] text-[var(--color-text-muted)]">
            В проекте «{project}» нет колонок: {missing.map(c => c.title).join(', ')}. Они есть в других проектах больших чеков.
          </p>
        )}
        {busy && <p className="px-2 py-1 text-[12px] text-[var(--color-text-muted)]">Переношу…</p>}
        {err && <p className="px-2 py-1 text-[12px] text-[var(--color-negative)]">{err}</p>}
      </Popover>
      {pending && (
        <ConfirmCloseModal count={1} busy={busy} onCancel={() => setPending(null)}
          title={`Перенести в «${BIG_COLUMNS.find(c => c.key === pending)?.title}» и закрыть?`}
          onConfirm={() => void move(pending)} />
      )}
    </>
  );
}

