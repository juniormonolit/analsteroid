'use client';

// «Товары КЦ в сделке» (миграция 325): отметка в строке сделки разбивки и ячейка метрики отчёта.
// Правило совпадения — lib/reports/kcGoods.ts (classifyKcGoods / kcGoodsMatchSql).

import type { KcGoodsDealMark } from '@/lib/reports/kcGoodsMarks';
import { positionsWord, shortMoney } from '@/lib/reports/kcGoods';

const CHIP = 'inline-flex items-center gap-1 rounded-full px-1.5 py-px text-[11px] leading-4 whitespace-nowrap';

/** «КЦ: Щебень» + чип «есть · 2 позиции, 312 тыс.» / «нет · в сделке: Песок, Перевозка» / «товаров нет». */
export function KcGoodsDealCell({ mark }: { mark: KcGoodsDealMark | null | undefined }) {
  if (!mark) return <span className="text-[var(--color-text-muted)]">—</span>;
  const kc = mark.kcName ?? 'без категории';
  let chip: React.ReactNode;
  let title: string;
  if (mark.status === 'match') {
    const text = `есть · ${positionsWord(mark.matchedCount)}${mark.matchedSum > 0 ? `, ${shortMoney(mark.matchedSum)}` : ''}`;
    title = `В сделке есть товар категории «${kc}»: ${text.slice(6)}`;
    chip = <span className={`${CHIP} max-w-[220px]`} style={{ background: 'color-mix(in srgb, var(--color-positive) 14%, transparent)', color: 'var(--color-positive)' }}><span className="truncate">{text}</span></span>;
  } else if (mark.status === 'no_products') {
    title = 'Список товаров сделки пуст — не считается ни совпадением, ни расхождением';
    chip = <span className={`${CHIP} bg-[var(--color-bg-hover)] text-[var(--color-text-muted)]`}>товаров нет</span>;
  } else {
    const groups = mark.otherGroups.join(', ');
    title = mark.status === 'no_category'
      ? `У сделки не указана категория КЦ. В сделке: ${groups}`
      : mark.categoryUnmapped
        ? `Для категории «${kc}» не настроено соответствие товарных групп («Товары КЦ: соответствия»). В сделке: ${groups}`
        : `Нет товара категории «${kc}». В сделке: ${groups}`;
    chip = (
      <span className={`${CHIP} max-w-[260px]`} style={{ background: 'color-mix(in srgb, var(--color-negative) 12%, transparent)', color: 'var(--color-negative)' }}>
        <span className="truncate">нет · в сделке: {groups}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 min-w-0" title={title}>
      <span className="text-[var(--color-text-muted)] truncate max-w-[180px]">КЦ: {kc}{mark.categoryUnmapped ? ' (не сопоставлена)' : ''}</span>
      {chip}
    </span>
  );
}

/** Несовпадение — для фильтра «только несовпадения»: товары есть, а товара категории нет. */
export function isKcMismatch(mark: KcGoodsDealMark | null | undefined): boolean {
  return !!mark && (mark.status === 'mismatch' || mark.status === 'no_category');
}

/** Ячейка отчёта «Товары КЦ в сделке»: «38 из 47 · 81%» + полоска, ниже серым «5 без товаров». */
export function KcGoodsMetricCell({ match, base, empty, compact }: {
  match: number | null | undefined; base: number | null | undefined; empty: number | null | undefined;
  /** Плотная таблица — без второй строки (подпись уходит в title). */
  compact?: boolean;
}) {
  const b = Number(base ?? 0);
  const m = Number(match ?? 0);
  const e = Number(empty ?? 0);
  const pct = b > 0 ? Math.round((m / b) * 100) : null;
  const title = `${m} из ${b} сделок с товарами — с товаром КЦ-категории${e > 0 ? `; ещё ${e} без товаров` : ''}`;
  if (b === 0 && e === 0) return <span className="text-[var(--color-text-muted)]">—</span>;
  return (
    <span className="inline-flex flex-col items-end leading-tight" title={title}>
      <span className="whitespace-nowrap tabular-nums">
        {b > 0 ? <>{m.toLocaleString('ru-RU')} <span className="text-[var(--color-text-muted)]">из</span> {b.toLocaleString('ru-RU')} · {pct}%</> : <span className="text-[var(--color-text-muted)]">нет товаров</span>}
      </span>
      {b > 0 && (
        <span className="mt-0.5 block h-1 w-14 rounded-full bg-[var(--color-border)] overflow-hidden" aria-hidden>
          <span className="block h-full rounded-full" style={{ width: `${pct}%`, background: (pct ?? 0) >= 80 ? 'var(--color-positive)' : (pct ?? 0) >= 50 ? 'var(--color-warning)' : 'var(--color-negative)' }} />
        </span>
      )}
      {!compact && e > 0 && <span className="text-[10px] text-[var(--color-text-muted)] whitespace-nowrap">{e.toLocaleString('ru-RU')} без товаров</span>}
    </span>
  );
}
