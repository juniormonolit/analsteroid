'use client';
// «Свои колонки» во вкладке «Сегодня» канбана больших чеков (владелец 18.11: «фишки повторки»). Колонка = название +
// набор условий BigFilters; хранится у пользователя (API /api/big-deals-kanban/columns, GET/POST/PATCH/DELETE). Не больше 5.
// Форма — общая components/kanban/CustomColumns (ТЗ 08.12 «единый канбан», этап 2); здесь — поля условий больших.
import { SearchSelect } from '@/components/ui/SearchSelect';
import { SearchMultiSelect } from '@/components/ui/SearchMultiSelect';
import { CustomColumnModal as CustomColumnModalBase } from '@/components/kanban/CustomColumns';
import type { BigColumnKey } from '../engine/config';
import type { BigCustomColumn, BigFilters, BigTaskState } from '../engine/types';
import { COLUMN_OPTIONS, DEAL_OPTIONS, STATE_OPTIONS, cleanFilters } from './filters';
import { Check, DaysInput, Field, MoneyInput, PICK } from './BigFiltersPanel';

export { MAX_CUSTOM_COLUMNS, AddColumnTile } from '@/components/kanban/CustomColumns';

const PRESETS: { label: string; name: string; f: BigFilters }[] = [
  { label: 'Крупные без звонков', name: 'Крупные без звонков', f: { sumMin: 1_000_000, noCalls: true, deal: 'open' } },
  { label: 'Бронь висит', name: 'Бронь висит', f: { columns: ['reserve', 'reserve_confirmed', 'invoice'], daysMin: 5 } },
  { label: 'Завалы: не трогали неделю', name: 'Завалы: не трогали неделю', f: { idleDaysMin: 7, deal: 'open' } },
];

export type CustomSaveFn = (draft: { id?: string; name: string; filters: BigFilters }) => Promise<void>;
export type CustomDeleteFn = (id: string) => Promise<void>;

export function CustomColumnModal({ initial, groups, productGroups, onSave, onDelete, onClose }: {
  initial: BigCustomColumn | null;
  groups: { id: number; short: string; name: string }[];
  productGroups: string[];
  onSave: CustomSaveFn;
  onDelete: CustomDeleteFn;
  onClose: () => void;
}) {
  return (
    <CustomColumnModalBase<BigFilters>
      title={initial ? `Своя колонка · ${initial.name}` : 'Новая колонка в «Сегодня»'}
      initial={initial ? { name: initial.name, filters: initial.filters } : null}
      presets={PRESETS} clean={cleanFilters} namePlaceholder="Крупные без звонков"
      onSave={d => onSave({ id: initial?.id, name: d.name, filters: d.filters })}
      onDelete={initial ? () => onDelete(initial.id) : undefined}
      onClose={onClose}
      note={(_f, empty) => (
        <p className="text-xs text-[var(--color-text-muted)]">
          {empty ? 'Задайте хотя бы одно условие.' : 'Колонка покажет задачи, подходящие под все условия сразу, с учётом проектов и менеджера, выбранных на доске.'}
        </p>
      )}
      fields={(f, set) => (
        <>
            <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
              <Field label="Проекты">
                <SearchMultiSelect ariaLabel="Проекты" allLabel="Все проекты" unitLabel="проектов" searchPlaceholder="Поиск"
                  options={groups.map(g => ({ value: String(g.id), label: g.short, hint: g.name }))}
                  value={(f.groups ?? []).map(String)} onChange={v => set({ groups: v.map(Number) })} className={PICK} />
              </Field>
              <Field label="Колонки доски">
                <SearchMultiSelect ariaLabel="Колонки доски" allLabel="Любая колонка" unitLabel="колонок" searchPlaceholder="Поиск колонки"
                  options={COLUMN_OPTIONS} value={f.columns ?? []} onChange={v => set({ columns: v as BigColumnKey[] })} className={PICK} />
              </Field>
            </div>
            {productGroups.length > 0 && (
              <Field label="Товарные группы">
                <SearchMultiSelect ariaLabel="Товарные группы" allLabel="Любая" unitLabel="групп" searchPlaceholder="Поиск группы"
                  options={productGroups.map(p => ({ value: p, label: p }))} value={f.products ?? []} onChange={v => set({ products: v })} className={PICK} />
              </Field>
            )}
            <Field label="Сумма сделки, ₽">
              <div className="grid min-w-0 grid-cols-2 gap-2">
                <MoneyInput value={f.sumMin} onChange={v => set({ sumMin: v })} placeholder="от" label="Сумма от" />
                <MoneyInput value={f.sumMax} onChange={v => set({ sumMax: v })} placeholder="до" label="Сумма до" />
              </div>
            </Field>
            <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
              <Field label="Статус задачи">
                <SearchMultiSelect ariaLabel="Статус задачи" allLabel="Любой" unitLabel="статусов" searchPlaceholder="Поиск"
                  options={STATE_OPTIONS} value={f.states ?? []} onChange={v => set({ states: v as BigTaskState[] })} className={PICK} />
              </Field>
              <Field label="Сделка">
                <SearchSelect ariaLabel="Сделка" value={f.deal ?? ''} onChange={v => set({ deal: v === 'won' || v === 'lost' || v === 'open' ? v : null })}
                  options={DEAL_OPTIONS} className={PICK} />
              </Field>
              <Field label="Дней в колонке ≥">
                <DaysInput value={f.daysMin} onChange={v => set({ daysMin: v })} label="Дней в колонке не меньше" />
              </Field>
              <Field label="Не менялась, дней ≥">
                <DaysInput value={f.idleDaysMin} onChange={v => set({ idleDaysMin: v })} label="Не менялась дней не меньше" />
              </Field>
            </div>
            <div className="flex min-w-0 flex-col">
              <Check checked={!!f.stuck} onChange={v => set({ stuck: v })}>Застряли — дольше нормы в колонке</Check>
              <Check checked={!!f.noCalls} onChange={v => set({ noCalls: v })}>Звонков после постановки не было</Check>
            </div>
        </>
      )} />
  );
}
