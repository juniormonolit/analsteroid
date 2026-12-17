'use client';
// Фильтры канбана больших чеков. Всё состояние — в URL (useUrlState) и уходит в GET доски одним набором BigFilters.
// С 08.12 (ТЗ «единый канбан», этап 4) кнопка «Фильтры · N» и её панель — общие (components/kanban/KanbanPage):
// на компьютере — Popover, на телефоне — одна кнопка, под которой раскрываются быстрые фильтры, менеджер, группы,
// проекты и эти поля. Здесь — хук URL-состояния и поля (BigFilterFields).
import { useMemo } from 'react';
import { boolParam, enumParam, listParam, stringParam, useUrlState, useUrlStateBatch } from '@/lib/hooks/useUrlState';
import { SearchSelect } from '@/components/ui/SearchSelect';
import { SearchMultiSelect } from '@/components/ui/SearchMultiSelect';
import type { BigFilters, BigSort, BigTaskState } from '../engine/types';
import { DEAL_OPTIONS, SORT_OPTIONS, SORTS, STATE_OPTIONS } from './filters';

import { DaysInput, FIELD, Field, MoneyInput } from '@/components/kanban/FilterFields';
// Поля фильтров переехали в components/kanban/FilterFields (ТЗ 08.12, этап 1) — реэкспорт, чтобы не ломать импорты.
export { DaysInput, FIELD, Field, MoneyInput };
export const PICK = 'inline-flex min-h-11 w-full min-w-0 items-center justify-start gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 text-sm text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]';

const productsParam = {
  ...listParam([]),
  // Через «|»: в названиях товарных групп бывают запятые («Бордюры (поребрики, бортовые камни)»).
  parse: (raw: string) => (raw === '' ? [] : raw.split('|').filter(Boolean)),
  serialize: (v: string[]) => { const d = [...new Set(v)]; return d.length ? d.join('|') : null; },
};
const posInt = (s: string) => { const n = Number(s); return Number.isFinite(n) && n > 0 ? Math.round(n) : null; };
const isDay = (s: string) => (/^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);

/** Все фильтры доски в URL. Ключи URL = ключи API (filtersToParams). */
export function useBigFilters() {
  const [groupSel, setGroupSel] = useUrlState('group', listParam([]));
  const [manager, setManager] = useUrlState('manager', stringParam(''));
  const [products, setProducts] = useUrlState('product', productsParam);
  const [q, setQ] = useUrlState('q', stringParam(''));
  const [smin, setSmin] = useUrlState('smin', stringParam(''));
  const [smax, setSmax] = useUrlState('smax', stringParam(''));
  const [cfrom, setCfrom] = useUrlState('cfrom', stringParam(''));
  const [cto, setCto] = useUrlState('cto', stringParam(''));
  const [states, setStates] = useUrlState('states', listParam([]));
  const [idle, setIdle] = useUrlState('idle', stringParam(''));
  const [stuck, setStuck] = useUrlState('stuck', boolParam(false));
  const [noCalls, setNoCalls] = useUrlState('nocalls', boolParam(false));
  const [deal, setDeal] = useUrlState('deal', stringParam(''));
  const [sort, setSort] = useUrlState('sort', enumParam(SORTS, 'default'));
  // Кнопка «Ждёт контроля» на доске (владелец 18.11): статус «ждёт контроля» БЕЗ колонок «Не продано» — там тысячи старых отказов.
  const [ctl, setCtl] = useUrlState('ctl', boolParam(false));
  // Кнопка «Нераспределённые» (РОП Осипов 19.11): открытые задачи, где менеджер не назначен (висят на РОПе/директоре).
  const [unas, setUnas] = useUrlState('unas', boolParam(false));
  // Кнопка «Новое» (владелец 25.11): только карточки, где есть новое с прошлого открытия.
  const [fresh, setFresh] = useUrlState('fresh', boolParam(false));
  // Кнопки «ЧЛ» / «ЮЛ» (владелец 17.12: «раздели на 2 кнопочки… список большой») — воронка сделки.
  const [clientRaw, setClient] = useUrlState('client', stringParam(''));
  const client = clientRaw === 'chl' || clientRaw === 'ul' ? clientRaw : null;
  const batch = useUrlStateBatch();

  const filters = useMemo<BigFilters>(() => ({
    groups: groupSel.map(Number).filter(n => n > 0),
    manager: manager || null,
    products,
    q: q || null,
    sumMin: posInt(smin), sumMax: posInt(smax),
    createdFrom: isDay(cfrom), createdTo: isDay(cto),
    states: ctl ? ['control'] as BigTaskState[] : states as BigTaskState[],
    hideLost: ctl || undefined,
    unassigned: unas || undefined,
    fresh: fresh || undefined,
    idleDaysMin: posInt(idle),
    stuck, noCalls,
    deal: deal === 'won' || deal === 'lost' || deal === 'open' ? deal : null,
    client,
  }), [groupSel, manager, products, q, smin, smax, cfrom, cto, states, idle, stuck, noCalls, deal, ctl, unas, fresh, client]);

  /** Сколько условий включено в панели «Фильтры» (проекты/менеджер/группы/поиск — на виду, не считаем). */
  const panelActive = [smin || smax, cfrom || cto, states.length, idle, stuck, noCalls, deal, sort !== 'default'].filter(Boolean).length;
  const anyActive = !!client || ctl || unas || fresh || panelActive > 0 || groupSel.length > 0 || !!manager || products.length > 0 || !!q;

  const resetPanel = () => batch({ smin: null, smax: null, cfrom: null, cto: null, states: null, idle: null, stuck: null, nocalls: null, deal: null, sort: null });
  const resetAll = () => batch({ client: null, ctl: null, unas: null, fresh: null, group: null, manager: null, product: null, q: null, smin: null, smax: null, cfrom: null, cto: null, states: null, idle: null, stuck: null, nocalls: null, deal: null, sort: null });

  return {
    filters, sort: sort as BigSort, panelActive, anyActive, resetPanel, resetAll,
    groupSel, setGroupSel, manager, setManager, products, setProducts, q, setQ,
    smin, setSmin, smax, setSmax, cfrom, setCfrom, cto, setCto, states, setStates, idle, setIdle,
    stuck, setStuck, noCalls, setNoCalls, deal, setDeal, setSort, ctl, setCtl, unas, setUnas, fresh, setFresh, client, setClient,
  };
}
export type BigFilterState = ReturnType<typeof useBigFilters>;

export function Check({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-[var(--color-text)]">
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} className="h-4 w-4 shrink-0 accent-[var(--color-accent)]" />
      <span className="min-w-0">{children}</span>
    </label>
  );
}

function DateRange({ from, to, onFrom, onTo }: { from: string; to: string; onFrom: (v: string) => void; onTo: (v: string) => void }) {
  return (
    <div className="grid min-w-0 grid-cols-2 gap-2">
      <input type="date" value={from} max={to || undefined} onChange={e => onFrom(e.target.value)} aria-label="Создана с" className={`${FIELD} ${from ? 'border-[var(--color-accent)]' : ''}`} />
      <input type="date" value={to} min={from || undefined} onChange={e => onTo(e.target.value)} aria-label="Создана по" className={`${FIELD} ${to ? 'border-[var(--color-accent)]' : ''}`} />
    </div>
  );
}

/**
 * Поля панели «Фильтры» (сортировка, сумма, дата, статус, сделка, простой, застрявшие, без звонков). Кнопка, поповер на
 * компьютере и раскрытие на телефоне — общие (components/kanban/KanbanPage, toolbar.filters; ТЗ 08.12, этап 4).
 */
export function BigFilterFields({ s }: { s: BigFilterState }) {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Field label="Сортировка карточек в колонках">
        <SearchSelect ariaLabel="Сортировка" value={s.sort} onChange={v => s.setSort(v as BigSort)} options={SORT_OPTIONS} className={PICK} />
      </Field>
      <Field label="Сумма сделки, ₽">
        <div className="grid min-w-0 grid-cols-2 gap-2">
          <MoneyInput live value={posInt(s.smin)} onChange={v => s.setSmin(v ? String(v) : '')} placeholder="от" label="Сумма от" />
          <MoneyInput live value={posInt(s.smax)} onChange={v => s.setSmax(v ? String(v) : '')} placeholder="до" label="Сумма до" />
        </div>
      </Field>
      <Field label="Задача создана">
        <DateRange from={s.cfrom} to={s.cto} onFrom={s.setCfrom} onTo={s.setCto} />
      </Field>
      <Field label="Статус задачи">
        <SearchMultiSelect ariaLabel="Статус задачи" allLabel="Любой" unitLabel="статусов" searchPlaceholder="Поиск"
          options={STATE_OPTIONS} value={s.states} onChange={s.setStates} className={PICK} />
      </Field>
      <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
        <Field label="Сделка">
          <SearchSelect ariaLabel="Сделка" value={s.deal} onChange={s.setDeal} options={DEAL_OPTIONS} className={PICK} />
        </Field>
        <Field label="Не менялась, дней ≥">
          <DaysInput value={posInt(s.idle)} onChange={v => s.setIdle(v ? String(v) : '')} label="Не менялась дней" />
        </Field>
      </div>
      <div className="flex min-w-0 flex-col">
        <Check checked={s.stuck} onChange={s.setStuck}>Застряли — дольше нормы в колонке</Check>
        <Check checked={s.noCalls} onChange={s.setNoCalls}>Звонков после постановки не было</Check>
      </div>
    </div>
  );
}

