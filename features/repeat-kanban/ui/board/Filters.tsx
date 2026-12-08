'use client';
// Поля «Фильтров» доски повторки (ТЗ 08.12 «единый канбан», этап 3): раньше — своя панель в RepeatKanbanPage.tsx,
// теперь — содержимое общего тулбара KanbanPage (на sm+ поповер «Фильтры · N», на телефоне — под одной кнопкой).
// Поля — общие Field / MoneyInput (components/kanban/FilterFields), выбор — SearchSelect / SearchMultiSelect (правило 14).
import { useMemo, useState } from 'react';
import { CalendarDays, X } from 'lucide-react';
import { endOfDay, format, parseISO, startOfMonth } from 'date-fns';
import { Popover } from '@/components/ui/Popover';
import { DateRangePicker } from '@/features/reports/ui/DateRangePicker';
import { BTN_ACTIVE, BTN_IDLE } from '@/components/kanban/KanbanPage';
import { SearchMultiSelect } from '@/components/ui/SearchMultiSelect';
import { SearchSelect } from '@/components/ui/SearchSelect';
import { listParam, stringParam, useUrlState } from '@/lib/hooks/useUrlState';
import { Field, MoneyInput } from '@/components/kanban/FilterFields';
import { AI_CANDIDATE_MIN, CLIENT_TYPE_ORDER, CLIENT_TYPE_SHORT, GROUP_PERIODS, SHIP_BUCKETS } from '../../engine/config';
import type { RepeatBoard } from '../../engine/board';
import { NO_TAG } from '../../engine/tagColors';
import { fieldCls, rub } from './format';

const ymd = (d: Date) => format(d, 'yyyy-MM-dd');
const ruShort = (s: string) => s.split('-').reverse().join('.').replace(/\.20(\d\d)$/, '.$1');
/** Диапазон даты последней отгрузки: тот же DateRangePicker с пресетами, что в отчётах; пусто — любая. */
export function ShipDateFilter({ from, to, onChange, anyLabel = 'Последняя отгрузка: любая', title = 'Дата последней отгрузки' }: {
  from: string; to: string; onChange: (from: string, to: string) => void; anyLabel?: string; title?: string;
}) {
  const [open, setOpen] = useState(false);
  const set = !!from && !!to;
  const value = set ? { from: parseISO(from), to: endOfDay(parseISO(to)) } : { from: startOfMonth(new Date()), to: endOfDay(new Date()) };
  return (
    <div className="flex min-w-0 items-stretch gap-1">
      <Popover open={open} onOpenChange={setOpen} className="p-2" trigger={
        <button type="button" className={`${set ? BTN_ACTIVE : BTN_IDLE} w-full min-w-0 justify-start`}>
          <CalendarDays size={14} className="shrink-0" />
          <span className="truncate">{set ? (from === to ? ruShort(from) : `${ruShort(from)} — ${ruShort(to)}`) : anyLabel}</span>
        </button>
      }>
        <DateRangePicker value={value} title={title}
          onChange={r => { onChange(ymd(r.from), ymd(r.to)); setOpen(false); }} onClose={() => setOpen(false)} />
      </Popover>
      {set && (
        <button type="button" onClick={() => onChange('', '')} aria-label="Сбросить дату отгрузки" title="Сбросить"
          className="min-h-11 shrink-0 rounded-lg border border-[var(--color-border)] px-2 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]">
          <X size={14} />
        </button>
      )}
    </div>
  );
}

const TASK_FILTERS = [
  { value: 'none', label: 'Без задачи', hint: 'не ставили или прошлую приняли' },
  { value: 'unread', label: 'Не просмотрена', hint: 'менеджер ещё не открыл' },
  { value: 'work', label: 'В работе', hint: 'открыл или начал' },
  { value: 'overdue', label: 'Просрочена', hint: 'срок прошёл' },
  { value: 'control', label: 'Ждёт приёмки', hint: 'менеджер сдал, постановщик не принял' },
  { value: 'done', label: 'Принята', hint: 'постановщик принял' },
] as const;
const SORT_OPTIONS = [
  { value: 'default', label: 'Сортировка: тип клиента и потенциал' },
  { value: 'ltv', label: 'Сортировка: LTV — больше сверху' },
  { value: 'potential', label: 'Сортировка: потенциал — больше сверху' },
  { value: 'fresh', label: 'Сортировка: свежие отгрузки сверху' },
  { value: 'task', label: 'Сортировка: по задачам — что разобрать' },
  { value: 'ev', label: 'Сортировка: ожидаемые деньги (шанс × чек)' },
  { value: 'tag', label: 'Сортировка: по тегам — с тегами сверху' },
  { value: 'psum', label: 'Сортировка: сумма отгрузок за период — больше сверху' },
] as const;
const OUTCOME_OPTIONS = [
  { value: '', label: 'Последняя сделка: любая' },
  { value: 'won', label: 'Последняя сделка: успешная', hint: 'после последней отгрузки отказов не было' },
  { value: 'lost', label: 'Последняя сделка: проигранная', hint: 'повторная сделка после отгрузки закрыта в отказ' },
] as const;

/** Фильтры доски — в адресе, как раньше: тип, теги, ИИ, задачи, последняя сделка, отгрузки, суммы, даты, группы, «что
 *  предложить», сортировка; «Мои задачи» и показ автобрака. Отдел и менеджеры — в странице (отдел ещё и на аккаунте). */
export function useRepeatFilters() {
  const [type, setType] = useUrlState('type', stringParam(''));
  const [pg, setPg] = useUrlState('pg', stringParam(''));
  // Товарная группа: last — последняя отгрузка (пул), ever — отгружали когда-либо за период (вся доска).
  const [pgm, setPgm] = useUrlState('pgm', stringParam('last'));
  const [pgp, setPgp] = useUrlState('pgp', stringParam('1y'));
  const [pgf, setPgf] = useUrlState('pgf', stringParam(''));
  const [pgt, setPgt] = useUrlState('pgt', stringParam(''));
  const [taskF, setTaskF] = useUrlState('tasks', listParam([]));
  const [tagF, setTagF] = useUrlState('tags', listParam([]));
  const [aiF, setAiF] = useUrlState('ai', stringParam(''));
  const [offerF, setOfferF] = useUrlState('offer', stringParam(''));
  const [sort, setSort] = useUrlState('sort', stringParam('default'));
  const [outcome, setOutcome] = useUrlState('outcome', stringParam(''));
  const [shipsF, setShipsF] = useUrlState('ships', listParam([]));
  // «Мои задачи» (10.11, Будковский: «можно, чтобы были видны только мои задачи?»): постановщик, соисполнитель, наблюдатель.
  const [mine, setMine] = useUrlState('mine', stringParam(''));
  // «Показывать автобрак» (12.11 п. 4+7) — кандидаты правил с авто на доске.
  const [showAb, setShowAb] = useUrlState('showab', stringParam(''));
  // Сумма отгрузок за период (владелец 29.10): период (пусто — 12 месяцев) и границы в ₽.
  const [ssf, setSsf] = useUrlState('ssf', stringParam(''));
  const [sst, setSst] = useUrlState('sst', stringParam(''));
  const [smin, setSmin] = useUrlState('smin', stringParam(''));
  const [smax, setSmax] = useUrlState('smax', stringParam(''));
  // Дата последней отгрузки (владелец 23.10): диапазон YYYY-MM-DD, пикер с пресетами из отчётов.
  const [shf, setShf] = useUrlState('shf', stringParam(''));
  const [sht, setSht] = useUrlState('sht', stringParam(''));
  const ever = pgm === 'ever';
  const poolGroups = useMemo(() => pg.split('|').filter(Boolean), [pg]);
  const offerGroups = useMemo(() => offerF.split('|').filter(Boolean), [offerF]);
  const activeCount = Number(!!type) + Number(taskF.length > 0) + Number(tagF.length > 0) + Number(!!aiF) + Number(offerGroups.length > 0) + Number(!!outcome) + Number(!!shf) + Number(shipsF.length > 0) + Number(!!(smin || smax)) + Number(poolGroups.length > 0 || ever) + Number(sort !== 'default');
  const reset = () => { setType(''); setTaskF([]); setTagF([]); setAiF(''); setOfferF(''); setOutcome(''); setShf(''); setSht(''); setShipsF([]); setSmin(''); setSmax(''); setSsf(''); setSst(''); setPg(''); setPgm('last'); setPgp('1y'); setPgf(''); setPgt(''); setSort('default'); };
  /** Параметры запроса доски (как раньше в странице). */
  const params = (qs: URLSearchParams) => {
    if (type) qs.set('type', type);
    if (pg) qs.set('pg', pg);
    if (ever) {
      qs.set('pgm', 'ever'); qs.set('pgp', pgp);
      if (pgp === 'custom') { if (pgf) qs.set('pgf', pgf); if (pgt) qs.set('pgt', pgt); }
    }
    if (taskF.length) qs.set('tasks', taskF.join(','));
    if (tagF.length) qs.set('tags', tagF.join(','));
    if (aiF) qs.set('ai', aiF);
    if (offerF) qs.set('offer', offerF);
    if (sort !== 'default') qs.set('sort', sort);
    if (outcome) qs.set('outcome', outcome);
    if (shf && sht) { qs.set('shf', shf); qs.set('sht', sht); }
    if (shipsF.length) qs.set('ships', shipsF.join(','));
    if (mine === '1') qs.set('mine', '1');
    if (showAb === '1') qs.set('showab', '1');
    if (smin) qs.set('smin', smin);
    if (smax) qs.set('smax', smax);
    if ((smin || smax || sort === 'psum') && ssf && sst) { qs.set('ssf', ssf); qs.set('sst', sst); }
    return qs;
  };
  const key = [type, pg, pgm, pgp, pgf, pgt, taskF, tagF, aiF, offerF, sort, outcome, shipsF, mine, shf, sht, ssf, sst, smin, smax, showAb];
  return {
    type, setType, pg, setPg, pgm, setPgm, pgp, setPgp, pgf, setPgf, pgt, setPgt, taskF, setTaskF, tagF, setTagF, aiF, setAiF,
    offerF, setOfferF, sort, setSort, outcome, setOutcome, shipsF, setShipsF, mine, setMine, showAb, setShowAb,
    ssf, setSsf, sst, setSst, smin, setSmin, smax, setSmax, shf, setShf, sht, setSht,
    ever, poolGroups, offerGroups, activeCount, reset, params, key,
  };
}
export type RepeatFilters = ReturnType<typeof useRepeatFilters>;

/** Содержимое «Фильтров» (владелец 21.10: всё управление — в одну строку, редкое — в панель). touch() — сбросить «Показать ещё». */
export function RepeatFilterFields({ f, data, touch }: { f: RepeatFilters; data: RepeatBoard | undefined; touch: () => void }) {
  const typeChips = [
    { key: '', label: 'Все' },
    ...Object.keys(CLIENT_TYPE_ORDER).sort((a, b) => CLIENT_TYPE_ORDER[a] - CLIENT_TYPE_ORDER[b]).map(k => ({ key: k, label: CLIENT_TYPE_SHORT[k] })),
    { key: 'none', label: 'Тип не указан' },
  ];
  const totalAll = Object.values(data?.typeCounts ?? {}).reduce((s, n) => s + n, 0);
  const groupCounts = (f.ever ? data?.everGroupCounts : data?.poolGroupCounts) ?? {};
  const cls = (on: boolean) => `${on ? BTN_ACTIVE : BTN_IDLE} w-full justify-start`;
  return (
    <div className="flex min-w-0 flex-col gap-3 sm:max-h-[70dvh] sm:overflow-y-auto sm:overflow-x-hidden">
      <Field label="Тип клиента">
        <SearchSelect ariaLabel="Тип клиента" value={f.type} onChange={v => { f.setType(v); touch(); }}
          options={typeChips.map(t => ({ value: t.key, label: `${t.label} · ${rub.format(t.key ? data?.typeCounts[t.key] ?? 0 : totalAll)}` }))}
          className={cls(!!f.type)} />
      </Field>
      {/* Теги (владелец 22.10): любой из отмеченных; «Без тегов» — у кого нет ни одного видимого. */}
      {(data?.tagDefs?.length ?? 0) > 0 && (
        <Field label="Теги">
          <SearchMultiSelect ariaLabel="Теги" allLabel="Теги: любые" unitLabel="тегов" searchPlaceholder="Поиск тега"
            options={[...(data?.tagDefs ?? []).map(t => ({ value: String(t.id), label: t.name, hint: `${rub.format(data?.tagCounts?.[t.id] ?? 0)} заказчиков · ${t.system ? 'базовый' : 'ваш'}` })),
              { value: NO_TAG, label: 'Без тегов', hint: `${rub.format(data?.tagCounts?.[NO_TAG] ?? 0)} заказчиков` }]}
            value={f.tagF} onChange={v => { f.setTagF(v); touch(); }}
            className={cls(!!f.tagF.length)} />
        </Field>
      )}
      {/* Разбор звонков (владелец 23.10): у кого есть, у кого появились новые звонки, у кого нет — кого разобрать. */}
      {data?.aiCounts && (
        <Field label="Разбор звонков">
          <SearchSelect ariaLabel="Разбор звонков" value={f.aiF} onChange={v => { f.setAiF(v); touch(); }}
            options={[
              { value: '', label: 'Разбор звонков: любой' },
              { value: 'yes', label: `Есть разбор · ${rub.format((data.aiCounts.yes ?? 0) + (data.aiCounts.new ?? 0))}` },
              { value: 'new', label: `Есть, и после него новые звонки · ${rub.format(data.aiCounts.new ?? 0)}`, hint: 'можно запустить разбор заново' },
              { value: 'no', label: `Нет разбора · ${rub.format(data.aiCounts.no ?? 0)}` },
              // Владелец 23.10: «там, где много расшифрованных звонков, но не было ни одного ИИ-разбора».
              // Владелец 26.10: менеджер нажал «Запросить разбор» в карточке клиента.
              { value: 'requested', label: `Просят разбор · ${rub.format(data.aiCounts.requested ?? 0)}`, hint: 'менеджер запросил разбор, готового разбора после запроса нет' },
              { value: 'candidate', label: `Кандидаты на разбор · ${rub.format(data.aiCounts.candidate ?? 0)}`, hint: `разбора нет, звонков с расшифровкой ${AI_CANDIDATE_MIN} и больше` },
            ]}
            className={cls(!!f.aiF)} />
        </Field>
      )}
      {/* Фильтр по задачам (владелец 20.10): РОП разбирает задачи прямо на канбане. */}
      <Field label="Задачи">
        <SearchMultiSelect ariaLabel="Задачи" allLabel="Задачи: все" unitLabel="состояния задач" searchPlaceholder="Поиск"
          options={TASK_FILTERS.map(x => ({ value: x.value, label: x.label, hint: `${rub.format(data?.taskCounts?.[x.value] ?? 0)} заказчиков · ${x.hint}` }))}
          value={f.taskF} onChange={v => { f.setTaskF(v); touch(); }}
          className={cls(!!f.taskF.length)} />
      </Field>
      {/* Последняя сделка (владелец 21.10): в приоритете — у кого предыдущая успешная. Пул. */}
      <Field label="Последняя сделка">
        <SearchSelect ariaLabel="Последняя сделка" value={f.outcome} onChange={v => { f.setOutcome(v); touch(); }}
          options={OUTCOME_OPTIONS.map(o => ({ value: o.value, label: o.value ? `${o.label} · ${rub.format(data?.outcomeCounts?.[o.value] ?? 0)}` : o.label, hint: 'hint' in o ? `${o.hint} (в пуле)` : undefined }))}
          className={cls(!!f.outcome)} />
      </Field>
      {/* Количество отгрузок заказчика (владелец 29.10): вся доска, любая из отмеченных корзин. */}
      <Field label="Количество отгрузок">
        <SearchMultiSelect ariaLabel="Количество отгрузок" allLabel="Отгрузок: сколько угодно" unitLabel="вариантов" searchPlaceholder="Поиск"
          options={SHIP_BUCKETS.map(b => ({ value: b.value, label: `${b.label} · ${rub.format(data?.shipCountCounts?.[b.value] ?? 0)}` }))}
          value={f.shipsF} onChange={v => { f.setShipsF(v); touch(); }}
          className={cls(!!f.shipsF.length)} />
      </Field>
      {/* Сумма отгрузок за период (владелец 29.10): период + «от / до» ₽; та же сумма — в сортировке. */}
      <Field label="Сумма отгрузок за период">
        <div className="flex min-w-0 flex-col gap-1.5">
          <ShipDateFilter from={f.ssf} to={f.sst} onChange={(a, b) => { f.setSsf(a); f.setSst(b); touch(); }} anyLabel="Период: последние 12 месяцев" title="Период суммы отгрузок" />
          <div className="flex min-w-0 items-center gap-1.5">
            <MoneyInput live value={f.smin ? Number(f.smin) : null} onChange={v => { f.setSmin(v ? String(v) : ''); touch(); }} placeholder="от, ₽" label="Сумма отгрузок от" />
            <span className="text-[var(--color-text-muted)]">—</span>
            <MoneyInput live value={f.smax ? Number(f.smax) : null} onChange={v => { f.setSmax(v ? String(v) : ''); touch(); }} placeholder="до, ₽" label="Сумма отгрузок до" />
          </div>
        </div>
      </Field>
      {/* Дата последней отгрузки (владелец 23.10: «пикер с пресетами, как в типовом отчёте»). */}
      <Field label="Последняя отгрузка">
        <ShipDateFilter from={f.shf} to={f.sht} onChange={(a, b) => { f.setShf(a); f.setSht(b); touch(); }} />
      </Field>
      {/* Товарная группа (владелец 20.10 и 22.10): «отгружали газобетон, а после ничего» — группа
          ПОСЛЕДНЕЙ отгрузки, только пул; или «отгружали когда-либо за период» — на всю доску. */}
      <Field label="Товарная группа">
        <SearchSelect ariaLabel="Как искать товарную группу" value={f.pgm} onChange={v => { f.setPgm(v); touch(); }}
          options={[
            { value: 'last', label: 'Последняя отгрузка', hint: 'группа последней отгрузки — только пул' },
            { value: 'ever', label: 'Отгружали когда-либо', hint: 'в любой отгрузке за период — вся доска' },
          ]}
          className={cls(!!f.ever)} />
        {f.ever && (
          <SearchSelect ariaLabel="Период отгрузок" value={f.pgp} onChange={v => { f.setPgp(v); touch(); }}
            options={GROUP_PERIODS.map(p => ({ value: p.value, label: `За период: ${p.label.toLowerCase()}` }))}
            className={cls(false)} />
        )}
        {f.ever && f.pgp === 'custom' && (
          <div className="flex flex-col gap-1.5">
            <label className="flex items-center gap-2 text-xs text-[var(--color-text-muted)]">
              <span className="w-6 shrink-0">с</span>
              <input type="date" value={f.pgf} max={f.pgt || undefined} onChange={e => { f.setPgf(e.target.value); touch(); }} className={`${fieldCls} min-h-11 min-w-0 flex-1`} />
            </label>
            <label className="flex items-center gap-2 text-xs text-[var(--color-text-muted)]">
              <span className="w-6 shrink-0">по</span>
              <input type="date" value={f.pgt} min={f.pgf || undefined} onChange={e => { f.setPgt(e.target.value); touch(); }} className={`${fieldCls} min-h-11 min-w-0 flex-1`} />
            </label>
          </div>
        )}
        <SearchMultiSelect ariaLabel="Товарные группы" allLabel="Любая товарная группа"
          unitLabel="групп" searchPlaceholder="Поиск товарной группы"
          options={Object.entries(groupCounts).sort((x, y) => y[1] - x[1])
            .map(([g, n]) => ({ value: g, label: g, hint: f.ever ? `${rub.format(n)} заказчиков отгружали за период` : `${rub.format(n)} в пуле — последняя отгрузка` }))
            .concat(f.poolGroups.filter(g => !groupCounts[g]).map(g => ({ value: g, label: g, hint: f.ever ? 'за период не отгружали' : 'сейчас 0 в пуле' })))}
          value={f.poolGroups} onChange={v => { f.setPg(v.join('|')); touch(); }}
          className={cls(!!f.poolGroups.length)} />
      </Field>
      {/* «Что можно предложить» (владелец 23.10): топ-5 потенциальных групп заказчика, вся доска. */}
      <Field label="Что можно предложить">
        <SearchMultiSelect ariaLabel="Что можно предложить" allLabel="Любая потенциальная группа"
          unitLabel="групп" searchPlaceholder="Поиск товарной группы"
          options={Object.entries(data?.offerCounts ?? {}).sort((x, y) => y[1] - x[1])
            .map(([g, n]) => ({ value: g, label: g, hint: `${rub.format(n)} заказчиков — в топ-5 «предложить»` }))
            .concat(f.offerGroups.filter(g => !(data?.offerCounts ?? {})[g]).map(g => ({ value: g, label: g, hint: 'сейчас ни у кого в топ-5' })))}
          value={f.offerGroups} onChange={v => { f.setOfferF(v.join('|')); touch(); }}
          className={cls(!!f.offerGroups.length)} />
      </Field>
      <Field label="Сортировка">
        <SearchSelect ariaLabel="Сортировка" value={f.sort} onChange={v => { f.setSort(v); touch(); }}
          options={SORT_OPTIONS.map(o => ({ value: o.value, label: o.label }))}
          className={cls(f.sort !== 'default')} />
      </Field>
    </div>
  );
}
