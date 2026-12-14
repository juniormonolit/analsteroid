'use client';
// Вкладка «Аналитика» канбана больших чеков (встреча 11.11: «сколько больших задач, продано, проебано, конверсия —
// подсветить низкую»). GET /api/big-deals-kanban/analytics?<фильтры доски>&from&to → BigAnalyticsResponse.
// Период — по дате создания задачи, по умолчанию 90 дней. Только для canManage.
// Собрание 14.12: шапка таблицы закреплена при прокрутке; числа «Задач / В работе / Продано / Не продано» кликабельны —
// окно со списком задач и сделок (как в аналитике повторки); период: декабрь не ставился — поле даты было привязано
// к адресу напрямую, адрес обновляется асинхронно, и при вводе месяца React тут же возвращал старое значение (плюс
// «с» ограничивался «по» через max). Теперь поле держит свой черновик (DateField), плюс «Этот / Прошлый месяц».
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, ExternalLink } from 'lucide-react';
import { stringParam, useUrlState, useUrlStateBatch } from '@/lib/hooks/useUrlState';
import { Modal } from '@/components/ui/Modal';
import type { BigAnalyticsBy, BigAnalyticsResponse, BigDrillCat, BigDrillRow, BigFilters, BigManagerStat } from '../engine/types';
import { FIELD } from './BigFiltersPanel';
import { filtersToParams } from './filters';
import { fmtD, money, moneyShort } from './format';
import { mockAnalytics, mockBoard } from './mockBoard';

const rub = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const pct = (v: number | null) => (v == null ? '—' : `${(v * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1 })}%`);
const ymd = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const monthStart = (d: string) => `${d.slice(0, 7)}-01`;
const monthEnd = (d: string) => { const [y, m] = d.split('-').map(Number); return ymd(new Date(y, m, 0)); };

/** Колонки с кликом → список задач ячейки. */
const DRILL: Partial<Record<Key, BigDrillCat>> = { tasks: 'tasks', open: 'open', sold: 'sold', lost: 'lost' };
const DRILL_TITLE: Record<BigDrillCat, string> = { tasks: 'все задачи', open: 'в работе', sold: 'продано', lost: 'не продано' };

type Key = 'name' | 'tasks' | 'open' | 'sold' | 'lost' | 'conversion' | 'soldSum' | 'callsPerTask';
const COLS: { key: Key; label: string; title?: string }[] = [
  { key: 'name', label: 'Менеджер' },
  { key: 'tasks', label: 'Задач', title: 'Больших задач, созданных за период' },
  { key: 'open', label: 'В работе' },
  { key: 'sold', label: 'Продано' },
  { key: 'lost', label: 'Не продано' },
  { key: 'conversion', label: 'Конверсия', title: 'Продано / (продано + не продано)' },
  { key: 'soldSum', label: 'Сумма продаж' },
  { key: 'callsPerTask', label: 'Звонков на задачу', title: 'Среднее звонков по сделке после постановки задачи' },
];
const val = (m: BigManagerStat, k: Key): number | string => (k === 'name' ? m.manager.name : (m[k] ?? -1));

export function BigAnalyticsView({ filters, mock }: { filters: BigFilters; mock: boolean }) {
  const def = useMemo(() => { const to = new Date(); const from = new Date(to.getTime() - 89 * 86_400_000); return { from: ymd(from), to: ymd(to) }; }, []);
  const [fromRaw, setFrom] = useUrlState('afrom', stringParam(''));
  const [toRaw, setTo] = useUrlState('ato', stringParam(''));
  // Разрез: исполнитель (кто хорошо выполняет) / постановщик (кто хорошо ставит задачи) — владелец 18.11.
  const [byRaw, setBy] = useUrlState('aby', stringParam(''));
  const batch = useUrlStateBatch();
  const by: BigAnalyticsBy = byRaw === 'creator' || byRaw === 'assigner' ? byRaw : 'responsible';
  const from = isDay(fromRaw) ? fromRaw : def.from;
  const to = isDay(toRaw) ? toRaw : def.to;
  const [sort, setSort] = useState<{ key: Key; desc: boolean }>({ key: 'tasks', desc: true });
  const today = ymd(new Date());
  // Даты не ограничивают друг друга (min/max): «с» позже «по» — двигаем «по» на конец того же месяца (не позже сегодня),
  // «по» раньше «с» — «с» на начало месяца. Иначе выбрать декабрь после ноября было нельзя (собрание 14.12).
  const pickFrom = (v: string) => {
    if (!isDay(v)) { setFrom(''); return; }
    batch(v > to ? { afrom: v, ato: monthEnd(v) > today ? today : monthEnd(v) } : { afrom: v });
  };
  const pickTo = (v: string) => {
    if (!isDay(v)) { setTo(''); return; }
    batch(v < from ? { ato: v, afrom: monthStart(v) } : { ato: v });
  };
  const thisMonth = { from: monthStart(today), to: today };
  const prevEnd = ymd(new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, 0));
  const prevMonth = { from: monthStart(prevEnd), to: prevEnd };
  const setPeriod = (p: { from: string; to: string }) => batch({ afrom: p.from, ato: p.to });
  const isPeriod = (p: { from: string; to: string }) => from === p.from && to === p.to;
  const [drill, setDrill] = useState<{ who: string; name: string; cat: BigDrillCat; count: number } | null>(null);

  // Действуют проекты, товарные группы и менеджер доски (остальные фильтры — про текущее состояние доски, не про период).
  const scope: BigFilters = { groups: filters.groups, products: filters.products, manager: filters.manager };
  const qs = filtersToParams(scope);
  qs.set('from', from); qs.set('to', to);
  if (by !== 'responsible') qs.set('by', by);
  const { data, error, isLoading, isFetching } = useQuery<BigAnalyticsResponse, Error>({
    queryKey: ['big-deals-kanban-analytics', mock ? 'mock' : '', qs.toString()],
    queryFn: async () => {
      if (mock) return mockAnalytics(from, to);
      const r = await fetch(`/api/big-deals-kanban/analytics?${qs}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return j as BigAnalyticsResponse;
    },
    staleTime: 60_000,
    // «Кто назначил»: история задач догружается в фоне — пока не всё, переспрашиваем каждые 5 с.
    refetchInterval: q => ((q.state.data?.pending ?? 0) > 0 ? 5_000 : false),
    placeholderData: prev => prev,
  });

  const rows = useMemo(() => {
    const list = [...(data?.managers ?? [])];
    list.sort((a, b) => {
      const x = val(a, sort.key), y = val(b, sort.key);
      const c = typeof x === 'string' ? x.localeCompare(String(y), 'ru') : x - (y as number);
      return sort.desc ? -c : c;
    });
    return list;
  }, [data, sort]);
  const avg = data?.avgConversion ?? null;
  const low = (m: BigManagerStat) => avg != null && m.conversion != null && m.conversion < avg;

  const cell = (m: BigManagerStat, k: Key, total = false) => {
    switch (k) {
      case 'name': return total ? 'Итого' : m.manager.name;
      case 'conversion': return pct(m.conversion);
      case 'soldSum': return m.soldSum ? money(m.soldSum) : '—';
      case 'callsPerTask': return m.callsPerTask == null ? '—' : m.callsPerTask.toLocaleString('ru-RU', { maximumFractionDigits: 1 });
      default: return rub.format(m[k]);
    }
  };

  /** Число со списком задач по клику (кроме нуля). */
  const drillCell = (m: BigManagerStat, k: Key, total = false) => {
    const cat = DRILL[k];
    const n = cat ? (m[k as BigDrillCat] as number) : 0;
    if (!cat || !n) return cell(m, k, total);
    return (
      <button type="button" title="Показать задачи и сделки"
        onClick={() => setDrill({ who: total ? 'all' : m.manager.id, name: total ? 'Итого' : m.manager.name, cat, count: n })}
        className="-mx-1 min-h-9 rounded px-1 tabular-nums decoration-dotted underline-offset-4 hover:bg-[var(--color-bg-hover)] hover:underline">
        {cell(m, k, total)}
      </button>
    );
  };

  return (
    <div className="flex min-w-0 flex-col gap-3 px-4 pb-6 pt-3 sm:min-h-0 sm:flex-1 sm:overflow-y-auto sm:px-6">
      <div className="flex min-w-0 flex-wrap items-end gap-2">
        <div role="group" aria-label="Разрез" className="flex max-w-full flex-wrap rounded-lg bg-[var(--color-bg-surface)] p-0.5">
          {([['responsible', 'По исполнителю'], ['creator', 'По постановщику'], ['assigner', 'Кто назначил']] as const).map(([k, label]) => (
            <button key={k} type="button" aria-pressed={by === k} onClick={() => setBy(k === 'responsible' ? '' : k)}
              title={k === 'creator' ? 'Кто ставит задачи и чем они заканчиваются' : k === 'assigner' ? 'Кто назначил исполнителя (по истории задачи; без переназначения — постановщик)' : 'Кто выполняет задачи и чем они заканчиваются'}
              className={`min-h-11 rounded-md px-3 text-sm ${by === k ? 'bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`}>{label}</button>
          ))}
        </div>
        <label className="flex min-w-0 flex-col gap-1 text-xs text-[var(--color-text-muted)]">Создана с
          <DateField value={from} onCommit={pickFrom} label="Создана с" />
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-xs text-[var(--color-text-muted)]">по
          <DateField value={to} onCommit={pickTo} label="Создана по" />
        </label>
        <div role="group" aria-label="Быстрый период" className="flex min-w-0 flex-wrap gap-1">
          {([['Этот месяц', thisMonth], ['Прошлый месяц', prevMonth]] as const).map(([label, p]) => (
            <button key={label} type="button" aria-pressed={isPeriod(p)} onClick={() => setPeriod(p)}
              className={`min-h-11 rounded-lg px-3 text-sm ${isPeriod(p) ? 'bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent)]' : 'text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]'}`}>{label}</button>
          ))}
          <button type="button" aria-pressed={!fromRaw && !toRaw} onClick={() => batch({ afrom: null, ato: null })}
            className={`min-h-11 rounded-lg px-3 text-sm ${!fromRaw && !toRaw ? 'bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent)]' : 'text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]'}`}>90 дней</button>
        </div>
        <p className="min-w-0 basis-full text-xs text-[var(--color-text-muted)] sm:basis-auto">
          По дате создания задачи. Действуют проекты, менеджер и товарные группы доски.
          {avg != null && <> Средняя конверсия — <b>{pct(avg)}</b>, ниже неё — <span className="text-[var(--color-negative)]">красным</span>.</>}
          {by === 'assigner' && data?.reassigned != null && <> Переназначены РОПом — {data.reassigned}, остальные назначены сразу при создании (засчитаны постановщику).</>}
          {by === 'assigner' && (data?.pending ?? 0) > 0 && <b> Собираю историю задач — ещё {data!.pending}, таблица дополнится сама.</b>}
          {isFetching && data && ' Обновляю…'}
        </p>
      </div>

      {error && <div className="rounded-lg bg-[var(--color-bg-surface)] p-4 text-sm text-[var(--color-negative)]">{error.message}</div>}
      {isLoading && !data && !error && <div className="rounded-lg bg-[var(--color-bg-surface)] p-4 text-sm text-[var(--color-text-muted)]">Считаю по менеджерам…</div>}
      {data && (rows.length === 0 ? (
        <div className="rounded-lg bg-[var(--color-bg-surface)] p-4 text-sm text-[var(--color-text-muted)]">За период больших задач нет.</div>
      ) : (
        // Шапка закреплена (собрание 14.12): таблица прокручивается внутри своей рамки, подписи столбцов остаются видны.
        <div className="scroll-x max-h-[calc(100dvh-140px)] overflow-y-auto rounded-xl border border-[var(--color-border)] sm:max-h-[70dvh]">
          <table className="w-full min-w-[760px] border-separate border-spacing-0 text-sm">
            <thead className="text-xs text-[var(--color-text-muted)]">
              <tr>
                {COLS.map(c => {
                  const on = sort.key === c.key;
                  return (
                    <th key={c.key} scope="col" title={c.title} className={`sticky top-0 border-b border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 py-1 font-medium ${c.key === 'name' ? 'left-0 z-[3] text-left' : 'z-[2] text-right'}`}>
                      <button type="button" onClick={() => setSort(s => ({ key: c.key, desc: s.key === c.key ? !s.desc : c.key !== 'name' }))}
                        className={`inline-flex min-h-11 items-center gap-0.5 ${on ? 'text-[var(--color-text)]' : ''}`}>
                        {c.key === 'name' ? (by === 'creator' ? 'Постановщик' : by === 'assigner' ? 'Назначил' : 'Исполнитель') : c.label}{on && (sort.desc ? <ArrowDown size={12} aria-hidden /> : <ArrowUp size={12} aria-hidden />)}
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map(m => (
                <tr key={m.manager.id}>
                  {COLS.map(c => (
                    <td key={c.key} className={`border-b border-[var(--color-border)] px-3 py-2 tabular-nums ${c.key === 'name' ? 'sticky left-0 z-[1] bg-[var(--color-bg)] text-left' : 'whitespace-nowrap text-right'} ${c.key === 'conversion' && low(m) ? 'font-semibold text-[var(--color-negative)]' : 'text-[var(--color-text)]'}`}>
                      {drillCell(m, c.key)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="font-semibold">
                {COLS.map(c => (
                  <td key={c.key} className={`sticky bottom-0 border-t-2 border-[var(--color-border-strong)] bg-[var(--color-bg-surface)] px-3 py-2 tabular-nums text-[var(--color-text)] ${c.key === 'name' ? 'left-0 z-[3] text-left' : 'z-[2] whitespace-nowrap text-right'}`}>
                    {drillCell(data.total, c.key, true)}
                  </td>
                ))}
              </tr>
            </tfoot>
          </table>
        </div>
      ))}
      {drill && <DrillModal drill={drill} baseQs={qs.toString()} mock={mock} by={by} onClose={() => setDrill(null)} />}
    </div>
  );
}

/**
 * Дата периода с собственным черновиком: значение из адреса приходит асинхронно, и прямая привязка откатывала ввод
 * посреди набора (месяц 11 → 12 тут же возвращался). В адрес уходит только целая дата с правдоподобным годом
 * (пока набирают год, браузер отдаёт 0002-…, 0020-…) — сразу или по уходу из поля.
 */
function DateField({ value, onCommit, label }: { value: string; onCommit: (v: string) => void; label: string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => { setDraft(value); }, [value]);
  const ok = (v: string) => isDay(v) && Number(v.slice(0, 4)) >= 2020 && Number(v.slice(0, 4)) <= 2100;
  return (
    <input type="date" value={draft} aria-label={label}
      onChange={e => { const v = e.target.value; setDraft(v); if (ok(v) && v !== value) onCommit(v); }}
      onBlur={() => { if (draft !== value) { if (ok(draft)) onCommit(draft); else setDraft(value); } }}
      className={`${FIELD} w-auto bg-[var(--color-bg-surface)]`} />
  );
}

const OUTCOME: Record<BigDrillRow['outcome'], { label: string; cls: string }> = {
  sold: { label: 'продано', cls: 'bg-[var(--color-positive)]/15 text-[var(--color-positive)]' },
  lost: { label: 'не продано', cls: 'bg-[var(--color-negative-soft)] text-[var(--color-negative)]' },
  open: { label: 'в работе', cls: 'bg-[var(--color-bg-hover)] text-[var(--color-text-secondary)]' },
};

/** Моки: задачи моковой доски вместо выборки сервера. */
function mockDrill(cat: BigDrillCat): BigDrillRow[] {
  const seen = new Set<number>();
  const rows: BigDrillRow[] = [];
  for (const col of mockBoard().columns) for (const c of col.cards) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    const outcome = c.column === 'sold' || c.deal?.closed === 'won' ? 'sold' : c.column.startsWith('lost') || c.deal?.closed === 'lost' ? 'lost' : 'open';
    if (cat !== 'tasks' && cat !== outcome) continue;
    rows.push({ id: c.id, url: c.url, title: c.title, productGroup: c.productGroup, client: c.client ?? null, responsible: c.responsible.name,
      groupShort: c.groupShort, stageTitle: c.stageTitle, createdAt: c.createdAt, amount: c.deal?.amount || c.taskAmount || 0, outcome,
      deal: c.deal ? { id: c.deal.id, url: c.deal.url, stageName: c.deal.stageName, closed: c.deal.closed ?? null } : null });
  }
  return rows;
}

/** Окно «какие задачи за числом» (собрание 14.12, как в аналитике повторки). Тот же запрос аналитики + drill. */
function DrillModal({ drill, baseQs, mock, by, onClose }: {
  drill: { who: string; name: string; cat: BigDrillCat; count: number }; baseQs: string; mock: boolean; by: BigAnalyticsBy; onClose: () => void;
}) {
  const qs = new URLSearchParams(baseQs);
  qs.set('drill', drill.who); qs.set('cat', drill.cat);
  const { data, error, isLoading } = useQuery<BigDrillRow[], Error>({
    queryKey: ['big-deals-kanban-analytics-drill', mock ? 'mock' : '', qs.toString()],
    queryFn: async () => {
      if (mock) return mockDrill(drill.cat);
      const r = await fetch(`/api/big-deals-kanban/analytics?${qs}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return (j as BigAnalyticsResponse).drill ?? [];
    },
    staleTime: 60_000,
  });
  const rows = data ?? [];
  const sum = rows.reduce((s, r) => s + r.amount, 0);
  const who = by === 'creator' ? 'постановщик' : by === 'assigner' ? 'назначил' : 'исполнитель';
  return (
    <Modal open onOpenChange={o => { if (!o) onClose(); }} title={`${drill.name} · ${DRILL_TITLE[drill.cat]}`} desktopWidth="sm:max-w-5xl">
      <div className="flex min-w-0 flex-col gap-3 text-sm">
        <p className="text-[var(--color-text-secondary)]">
          {data ? `${rub.format(rows.length)} задач${sum ? ` · сделки на ${moneyShort(sum)}` : ''}` : `${rub.format(drill.count)} задач`}
          {drill.who !== 'all' && <> · {who}: {drill.name}</>} · сначала крупные. Номера ведут в Битрикс.
        </p>
        {error && <p className="text-[var(--color-negative)]">{error.message}</p>}
        {isLoading && <p className="text-[var(--color-text-muted)]">Собираю задачи…</p>}
        {data && (
          <div className="scroll-x max-h-[65dvh] overflow-y-auto rounded-lg border border-[var(--color-border)]">
            <table className="w-full min-w-[820px] border-separate border-spacing-0 text-[12.5px]">
              <thead>
                <tr className="text-left text-[11.5px] text-[var(--color-text-muted)]">
                  {['Задача', 'Товарная группа · клиент', 'Исполнитель', 'Сделка', 'Сумма', 'Итог'].map((h, i) => (
                    <th key={h} className={`sticky top-0 z-[1] border-b border-[var(--color-border)] bg-[var(--color-bg-surface)] px-2 py-1.5 font-medium ${i === 4 ? 'text-right' : ''}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.id} className="align-top hover:bg-[var(--color-bg-hover)]">
                    <td className="border-b border-[var(--color-border)] px-2 py-1">
                      <a href={r.url} target="_blank" rel="noreferrer" className="inline-flex min-h-9 items-center gap-1 text-[var(--color-accent)] hover:underline">№ {r.id}<ExternalLink size={10} aria-hidden /></a>
                      <span className="block text-[11px] text-[var(--color-text-muted)]">{fmtD(r.createdAt)} · {r.groupShort}</span>
                    </td>
                    <td className="max-w-[260px] border-b border-[var(--color-border)] px-2 py-1">
                      <span className="block truncate font-medium text-[var(--color-text)]" title={r.title}>{r.productGroup ?? r.title}</span>
                      {r.client && <span className="block truncate text-[11px] text-[var(--color-text-muted)]">{r.client}</span>}
                    </td>
                    <td className="max-w-[160px] truncate border-b border-[var(--color-border)] px-2 py-1">{r.responsible}</td>
                    <td className="border-b border-[var(--color-border)] px-2 py-1">
                      {r.deal ? (
                        <a href={r.deal.url} target="_blank" rel="noreferrer" className="inline-flex min-h-9 flex-col justify-center text-[var(--color-accent)] hover:underline">
                          <span className="inline-flex items-center gap-1">№ {r.deal.id}<ExternalLink size={10} aria-hidden /></span>
                          <span className="block max-w-[200px] truncate text-[11px] text-[var(--color-text-muted)]">{r.deal.stageName}</span>
                        </a>
                      ) : <span className="text-[var(--color-text-muted)]">—</span>}
                    </td>
                    <td className="border-b border-[var(--color-border)] px-2 py-1 text-right tabular-nums">{r.amount ? money(r.amount) : '—'}</td>
                    <td className="border-b border-[var(--color-border)] px-2 py-1">
                      <span className={`rounded px-1.5 py-0.5 font-medium ${OUTCOME[r.outcome].cls}`}>{OUTCOME[r.outcome].label}</span>
                      <span className="block text-[11px] text-[var(--color-text-muted)]">колонка «{r.stageTitle}»</span>
                    </td>
                  </tr>
                ))}
                {!rows.length && <tr><td colSpan={6} className="px-3 py-4 text-[var(--color-text-muted)]">Пусто.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Modal>
  );
}
