'use client';
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Filter, Plus, X } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { SearchMultiSelect } from '@/components/ui/SearchMultiSelect';
import type { DealFilter, DealFilterOp } from '@/lib/metrics/dealFilters';

// «Фильтр сделок» (задача владельца 07.08.2026). Кнопка в ряду тулбара рядом со
// «Сравнением» и «Создать группу» (тот же стиль, что CreateGroupButton) плюс
// окно с условиями.
//
// Зачем отдельно от фильтров метрики: условия здесь режут САМ НАБОР СДЕЛОК всего
// отчёта — и числитель, и знаменатель конверсий одинаково. Юзкейс владельца:
// «конверсия по утеплителю 15 %, гипотеза — из-за мелких чеков; строю отчёт
// только из сделок с чеком выше 50, 70 тыс и смотрю, меняется ли конверсия».
//
// Список полей и операторов НЕ хардкодится здесь: он приходит из
// /api/reports/deal-filter-options, который отдаёт его из
// lib/metrics/dealFilters.ts — там же, где живёт разбор в SQL. Один источник
// правды: новое поле появляется в пикере само, и невозможна ситуация «UI
// предлагает оператор, который сервер не умеет». Здесь — только раскладка полей
// по разделам и подписи.
//
// Переделка 08.12 (владелец: «Сделай нормально. Чтобы понятным образом можно было
// найти источник, товарную группу. Поставить фильтр короче. И чтобы поиск был»):
// нативные <select> → SearchSelect/SearchMultiSelect (правило 14 CLAUDE.md),
// источники — названиями из справочника маркетинга, а не кодами Битрикса,
// выбранное — чипами. Формат DealFilter (URL, сохранённые отчёты) НЕ менялся.

interface FieldDef {
  key: string;
  label: string;
  kind: 'number' | 'int' | 'date' | 'text' | 'enum' | 'bool';
  options: string | null;
  ops: DealFilterOp[];
}
type Opt = { value: string; label: string; hint?: string | null; count?: number; group?: string | null };
interface OptionsResponse {
  fields: FieldDef[];
  options: Record<string, Opt[]>;
}

// Подписи операторов — символ + слово: символ читается мгновенно, слово
// снимает вопрос «а ≥ — это включительно?».
const OP_LABEL: Record<DealFilterOp, string> = {
  eq: '= равно', neq: '≠ не равно', in: 'одно из', not_in: 'кроме',
  gt: '> больше', gte: '≥ не меньше', lt: '< меньше', lte: '≤ не больше',
  between: 'от … до', is_null: 'не заполнено', is_not_null: 'заполнено',
  contains: 'содержит', not_contains: 'не содержит',
};
// Для справочных полей «равно/не равно» по смыслу — «это/не это».
const OP_LABEL_ENUM: Partial<Record<DealFilterOp, string>> = { eq: 'равно', neq: 'не равно' };
// Для дат — «с/по», а не «больше/меньше».
const OP_LABEL_DATE: Partial<Record<DealFilterOp, string>> = { gte: 'с', lte: 'по', between: 'с … по' };

// Раскладка полей по разделам в списке «Поле». Порядок внутри раздела — порядок
// здесь (частое — сверху). Поле, которого тут нет (добавили на сервере), — в «Прочее».
const FIELD_SECTIONS: [string, string[]][] = [
  ['Сделка', ['amount', 'funnel_id', 'stage_id', 'stage_entered_at', 'is_reserved', 'deal_type', 'deal_name', 'deal_id']],
  ['Товары', ['head_group_name', 'product_group_id', 'product_name', 'product_sum', 'product_qty', 'head_group_id']],
  ['Источник', ['source_id', 'lead_id']],
  ['Клиент', ['client_kind', 'client_has_active_deal', 'contact_id', 'company_id']],
  ['Менеджер', ['current_manager_id', 'team_id', 'manager_history']],
  ['Даты', ['created_at', 'sold_at', 'reserved_at', 'confirmed_at', 'delivered_at', 'lost_at', 'updated_at', 'last_event_at', 'mlt_date_sale']],
];
// Подсказка под названием поля в списке (по ней тоже ищется: «утеплитель» → «Товарная группа»).
const FIELD_HINT: Record<string, string> = {
  amount: 'чек сделки',
  head_group_name: 'утеплитель, газобетон, кровля… — по самой дорогой позиции',
  product_group_id: 'утеплитель, газобетон… — группа из карточки сделки',
  product_name: 'поиск по названию в позициях: роклайт, газобетон…',
  product_sum: 'сколько ₽ этого товара в сделке (нужно условие «Товар»)',
  product_qty: 'сколько штук этого товара (нужно условие «Товар»)',
  source_id: 'откуда пришёл клиент: Авито, сайт, звонок…',
  stage_entered_at: 'сколько сделка уже стоит в своей стадии',
  client_kind: 'ЮЛ / ФЛ',
};

const isList = (op: DealFilterOp) => op === 'in' || op === 'not_in';
const noValue = (op: DealFilterOp) => op === 'is_null' || op === 'is_not_null';

/** Пустое значение под оператор: список для «одно из», пара для «между». */
function emptyValue(op: DealFilterOp): DealFilter['value'] {
  return op === 'between' ? ['', ''] : isList(op) ? [] : '';
}

/** Перенос значения при смене оператора: выбор из списка не теряем зря. */
function carryValue(prev: DealFilter['value'], op: DealFilterOp): DealFilter['value'] {
  if (op === 'between') return ['', ''];
  const arr = Array.isArray(prev) ? prev.map(String).filter(Boolean) : prev == null || prev === '' ? [] : [String(prev)];
  if (isList(op)) return arr;
  if (noValue(op)) return '';
  return Array.isArray(prev) ? (arr.length === 1 ? arr[0] : '') : prev ?? '';
}

function opLabel(def: FieldDef | undefined, op: DealFilterOp): string {
  if (def?.kind === 'date') return OP_LABEL_DATE[op] ?? OP_LABEL[op];
  if (def?.kind === 'enum') return OP_LABEL_ENUM[op] ?? OP_LABEL[op];
  return OP_LABEL[op];
}

const fmtNum = (v: unknown) => {
  const n = Number(String(v ?? '').replace(/\s/g, '').replace(',', '.'));
  return String(v ?? '').trim() !== '' && Number.isFinite(n) ? n.toLocaleString('ru-RU') : String(v ?? '');
};
const fmtDate = (v: unknown) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v ?? ''));
  return m ? `${m[3]}.${m[2]}.${m[1]}` : String(v ?? '');
};

/**
 * Выбранные значения с группами: группа, выбранная ЦЕЛИКОМ, сворачивается в один
 * пункт «Контекст (вся группа)» — иначе выбор группы из 40 источников даёт
 * простыню чипов. Значение фильтра — по-прежнему плоский список кодов.
 */
type Picked = { key: string; label: string; values: string[] };
function collapseGroups(selected: string[], opts: Opt[]): Picked[] {
  const sel = new Set(selected);
  const byGroup = new Map<string, string[]>();
  for (const o of opts) if (o.group) byGroup.set(o.group, [...(byGroup.get(o.group) ?? []), o.value]);
  const full = new Set([...byGroup].filter(([, vs]) => vs.length > 1 && vs.every(v => sel.has(v))).map(([g]) => g));
  const out: Picked[] = [];
  const done = new Set<string>();
  const optOf = new Map(opts.map(o => [o.value, o]));
  for (const v of selected) {
    const o = optOf.get(v);
    if (o?.group && full.has(o.group)) {
      if (!done.has(o.group)) { done.add(o.group); out.push({ key: `g:${o.group}`, label: `${o.group} (вся группа)`, values: byGroup.get(o.group)! }); }
      continue;
    }
    out.push({ key: v, label: o?.label ?? v, values: [v] });
  }
  return out;
}

/** Условие словами для чипа: «Источник: Авито, Сайт», «Сумма сделки ≥ 50 000». */
export function describeCondition(f: DealFilter, data: OptionsResponse | undefined): string {
  const def = data?.fields.find(x => x.key === f.field);
  const label = def?.label ?? f.field;
  if (noValue(f.op)) return `${label}: ${OP_LABEL[f.op]}`;
  const opts = def?.options ? data?.options[def.options] ?? [] : [];
  const fmt = (v: unknown) => {
    const s = String(v ?? '');
    if (opts.length) return opts.find(o => o.value === s)?.label ?? s;
    if (def?.kind === 'date') return fmtDate(s);
    if (def?.kind === 'number' || def?.kind === 'int') return fmtNum(s);
    return s;
  };
  if (f.op === 'between') {
    const [a, b] = Array.isArray(f.value) ? f.value : ['', ''];
    return `${label}: ${def?.kind === 'date' ? 'с' : 'от'} ${fmt(a)} ${def?.kind === 'date' ? 'по' : 'до'} ${fmt(b)}`;
  }
  const raw = (Array.isArray(f.value) ? f.value : [f.value]).map(v => String(v ?? ''));
  const vals = (opts.some(o => o.group) ? collapseGroups(raw, opts).map(p => p.label) : raw.map(fmt)).filter(Boolean);
  const list = vals.length > 3 ? `${vals.slice(0, 3).join(', ')} и ещё ${vals.length - 3}` : vals.join(', ');
  if (def?.options === 'stage_entered_presets') return `${label}: ${list.toLowerCase()}`;
  if (def?.options === 'bool') return `${label}: ${(f.op === 'neq') !== (String(vals[0]) === 'Да') ? 'да' : 'нет'}`;
  if (f.op === 'in' || (f.op === 'eq' && def?.kind === 'enum')) return `${label}: ${list || '—'}`;
  if (f.op === 'not_in' || (f.op === 'neq' && def?.kind === 'enum')) return `${label}: кроме ${list || '—'}`;
  if (f.op === 'contains') return `${label}: содержит «${list}»`;
  if (f.op === 'not_contains') return `${label}: без «${list}»`;
  if (def?.kind === 'date') return `${label} ${f.op === 'gte' ? 'с' : f.op === 'lte' ? 'по' : OP_LABEL[f.op].split(' ')[0]} ${list}`;
  return `${label} ${OP_LABEL[f.op].split(' ')[0]} ${list}`;
}

export function useDealFilterOptions(enabled = true) {
  return useQuery<OptionsResponse>({
    queryKey: ['deal-filter-options'],
    enabled,
    queryFn: async () => {
      const res = await fetch('/api/reports/deal-filter-options');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    staleTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}

/**
 * Активные условия чипами «Источник: Авито, Сайт ×» — фильтр читается без
 * открытия окна. Крестик убирает одно условие. Пока справочник грузится —
 * подписи сырые (коды), это лучше, чем ничего не показывать.
 */
export function DealFilterChips({ value, onChange, className = '' }: {
  value: DealFilter[];
  onChange: (next: DealFilter[]) => void;
  className?: string;
}) {
  const { data } = useDealFilterOptions(value.length > 0);
  if (value.length === 0) return null;
  return (
    <span className={`flex min-w-0 flex-wrap items-center gap-1.5 ${className}`}>
      {value.map((f, i) => {
        const text = describeCondition(f, data);
        return (
          <span key={i} title={text}
            className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-full border border-[var(--color-accent)]/40 bg-[var(--color-bg-surface)] py-0.5 pl-2.5 pr-1 text-xs text-[var(--color-text)]">
            <span className="min-w-0 truncate">{text}</span>
            <button type="button" onClick={() => onChange(value.filter((_, j) => j !== i))}
              aria-label={`Убрать условие: ${text}`}
              className="tap-target shrink-0 rounded-full p-0.5 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-negative)]">
              <X size={12} />
            </button>
          </span>
        );
      })}
    </span>
  );
}

export function DealFilterButton({ value, onChange }: {
  value: DealFilter[];
  onChange: (next: DealFilter[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const active = value.length > 0;

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        title="Ограничить отчёт определёнными сделками — например, только с чеком выше 50 000 ₽ или только с Авито"
        className={`flex items-center gap-1.5 px-3 py-1.5 text-xs border rounded-lg transition-colors ${
          active
            ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/10 text-[var(--color-accent)]'
            : 'border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]'
        }`}
      >
        <Filter size={12} /> Фильтр сделок
        {active && (
          <span className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--color-accent)] px-1 text-[10px] font-bold text-[var(--color-text-inverse)] tabular-nums">
            {value.length}
          </span>
        )}
      </button>
      {open && <DealFilterModal value={value} onChange={onChange} onClose={() => setOpen(false)} />}
    </>
  );
}

function DealFilterModal({ value, onChange, onClose }: {
  value: DealFilter[];
  onChange: (next: DealFilter[]) => void;
  onClose: () => void;
}) {
  const { data, isLoading, error } = useDealFilterOptions();
  // Черновик: правки применяются кнопкой, а не на каждый чих — иначе отчёт
  // пересчитывался бы на каждое нажатие клавиши в поле суммы.
  const [draft, setDraft] = useState<DealFilter[]>(value);
  useEffect(() => { setDraft(value); }, [value]);

  const fields = useMemo(() => data?.fields ?? [], [data]);
  // Список «Поле» — по разделам, с подсказками; поля без раздела — в «Прочее».
  const fieldOptions = useMemo<SearchSelectOption[]>(() => {
    const byKey = new Map(fields.map(f => [f.key, f]));
    const placed = new Set<string>();
    const out: SearchSelectOption[] = [];
    for (const [group, keys] of FIELD_SECTIONS) {
      for (const k of keys) {
        const f = byKey.get(k);
        if (!f) continue;
        placed.add(k);
        out.push({ value: k, label: f.label, hint: FIELD_HINT[k] ?? null, group });
      }
    }
    for (const f of fields) if (!placed.has(f.key)) out.push({ value: f.key, label: f.label, group: 'Прочее' });
    return out;
  }, [fields]);

  const upd = (i: number, patch: Partial<DealFilter>) =>
    setDraft(d => d.map((f, j) => (j === i ? { ...f, ...patch } : f)));

  function addRow(key = '') {
    // Новое условие — без выбранного поля: человек сразу ищет нужное («источник»),
    // а не переделывает навязанную «Сумму сделки».
    setDraft(d => [...d, { field: key, op: 'eq', value: '' }]);
  }
  function changeField(i: number, key: string) {
    const def = fields.find(f => f.key === key);
    if (!def) return;
    // Смена поля сбрасывает оператор и значение: у суммы операторы сравнения, у
    // воронки — списки, старая пара «оператор+значение» почти всегда невалидна.
    upd(i, { field: key, op: def.ops[0], value: emptyValue(def.ops[0]) });
  }

  // В отчёт уходят только условия с выбранным полем (пустая строка «выберите
  // поле» — не ошибка, а недоделанный черновик).
  const ready = draft.filter(f => f.field && fields.some(x => x.key === f.field));

  return (
    <Modal open onOpenChange={o => { if (!o) onClose(); }} title="Фильтр сделок" desktopWidth="sm:max-w-2xl">
      <div className="flex flex-col gap-3">
        <p className="text-xs text-[var(--color-text-muted)]">
          Отчёт будет посчитан только по сделкам, которые подходят под ВСЕ условия — включая обе части конверсий.
        </p>

        {ready.length > 0 && (
          <DealFilterChips value={ready} onChange={next => setDraft(next)} />
        )}

        {isLoading && <div className="text-xs text-[var(--color-text-muted)]">Загрузка полей…</div>}
        {error && <div className="text-xs text-[var(--color-negative)]">Не удалось загрузить список полей: {(error as Error).message}</div>}

        {draft.map((f, i) => {
          const def = fields.find(x => x.key === f.field);
          const opts = def?.options ? data?.options[def.options] ?? [] : [];
          const opOptions = (def?.ops ?? []).map(op => ({ value: op, label: opLabel(def, op) }));
          return (
            <div key={i} className="relative rounded-lg border border-[var(--color-border)] p-2 pr-11 sm:pr-12">
              <button type="button" onClick={() => setDraft(d => d.filter((_, j) => j !== i))}
                title="Убрать условие" aria-label="Убрать условие"
                className="absolute right-1 top-1 flex h-11 w-11 items-center justify-center rounded text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-negative)]">
                <X size={16} />
              </button>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="text-[11px] text-[var(--color-text-muted)]">Поле</span>
                  <SearchSelect options={fieldOptions} value={f.field} onChange={k => changeField(i, k)}
                    placeholder="Выберите поле…" searchPlaceholder="Источник, товарная группа, сумма…" searchable
                    ariaLabel="Поле" className="w-full" panelClassName="w-[360px]" />
                </div>
                {def && (
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="text-[11px] text-[var(--color-text-muted)]">Условие</span>
                    <SearchSelect options={opOptions} value={f.op} searchable={false} ariaLabel="Условие" className="w-full"
                      onChange={v => { const op = v as DealFilterOp; upd(i, { op, value: carryValue(f.value, op) }); }} />
                  </div>
                )}
                {def && !noValue(f.op) && (
                  <div className="flex min-w-0 flex-col gap-1 sm:col-span-2">
                    <span className="text-[11px] text-[var(--color-text-muted)]">Значение</span>
                    <ValueInput def={def} filter={f} opts={opts} onChange={v => upd(i, { value: v })} />
                  </div>
                )}
              </div>
            </div>
          );
        })}

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => addRow()} disabled={fields.length === 0}
            className="min-h-11 flex items-center gap-1.5 rounded-lg border border-dashed border-[var(--color-border-strong)] px-3 text-xs hover:bg-[var(--color-bg-hover)] disabled:opacity-40">
            <Plus size={12} /> Добавить условие
          </button>
          {/* Быстрые кнопки под частые вопросы владельца — «найти источник,
              товарную группу» в один клик, без поиска поля. */}
          {draft.length === 0 && fields.length > 0 && (
            [['source_id', 'Источник'], ['head_group_name', 'Товарная группа'], ['amount', 'Сумма сделки']] as const
          ).filter(([k]) => fields.some(x => x.key === k)).map(([k, l]) => (
            <button key={k} type="button"
              onClick={() => { const def = fields.find(x => x.key === k)!; setDraft(d => [...d, { field: k, op: def.ops[0], value: emptyValue(def.ops[0]) }]); }}
              className="min-h-11 rounded-lg border border-[var(--color-border)] px-3 text-xs hover:bg-[var(--color-bg-hover)]">
              + {l}
            </button>
          ))}
        </div>

        {/* Честное предупреждение: план приходит НЕ из сделок (sales_plans), и
            отфильтровать его невозможно. Молча показать «выполнение плана 300 %»
            на порезанном факте — худшее, что тут можно сделать. */}
        {ready.length > 0 && (
          <p className="rounded-lg border border-[var(--color-warning,#e8590c)]/40 bg-[var(--color-warning,#e8590c)]/10 px-3 py-2 text-[11px] text-[var(--color-text)]">
            План-метрики («Выполнение плана…») фильтр не режет: план задаётся людям целиком, а не по сделкам.
            При активном фильтре факт будет урезан, а план — нет, поэтому проценты выполнения смотреть нельзя.
          </p>
        )}

        <div className="flex flex-wrap justify-end gap-2 pt-1">
          {value.length > 0 && (
            <button type="button" onClick={() => { onChange([]); onClose(); }}
              className="min-h-11 rounded-lg border border-[var(--color-border)] px-3 text-xs hover:bg-[var(--color-bg-hover)]">
              Сбросить фильтр
            </button>
          )}
          <button type="button" onClick={onClose}
            className="min-h-11 rounded-lg border border-[var(--color-border)] px-3 text-xs hover:bg-[var(--color-bg-hover)]">
            Отмена
          </button>
          <button type="button"
            onClick={() => { onChange(ready); onClose(); }}
            className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 text-xs font-semibold text-[var(--color-text-inverse)]">
            Применить
          </button>
        </div>
      </div>
    </Modal>
  );
}

function ValueInput({ def, filter, opts, onChange }: {
  def: FieldDef;
  filter: DealFilter;
  opts: Opt[];
  onChange: (v: DealFilter['value']) => void;
}) {
  const cls = 'min-h-11 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 text-base text-[var(--color-text)] sm:text-sm';

  // Товар — поиск, а не список: названий 60 тысяч (см. api/reports/product-search).
  if (def.options === 'product_search') {
    return <ProductSearchInput value={String(filter.value ?? '')} onChange={onChange} cls={cls} />;
  }

  // Справочные поля — SearchMultiSelect для «одно из / кроме», SearchSelect для
  // «равно / не равно». Подписи — названия (источник из справочника маркетинга),
  // код — серой подсказкой; по подсказке тоже ищется.
  if (opts.length > 0) {
    const options: SearchSelectOption[] = opts.map(o => ({ value: o.value, label: o.label, hint: o.hint ?? null, group: o.group ?? null }));
    if (isList(filter.op)) {
      const selected = (Array.isArray(filter.value) ? filter.value : filter.value == null || filter.value === '' ? [] : [filter.value]).map(String);
      // Значение из старого сохранённого фильтра, которого уже нет в справочнике, не теряем молча.
      const known = new Set(options.map(o => o.value));
      const merged = [...selected.filter(v => !known.has(v)).map(v => ({ value: v, label: v, hint: 'нет в справочнике', group: options.some(o => o.group) ? 'Нет в справочнике' : null })), ...options];
      const picked = collapseGroups(selected, merged);
      return (
        <div className="flex min-w-0 flex-col gap-1.5">
          <SearchMultiSelect options={merged} value={selected} onChange={v => onChange(v)}
            allLabel="Не выбрано" unitLabel="выбрано" searchPlaceholder="Название, код или группа…"
            ariaLabel={def.label} className="w-full" panelClassName="w-[380px]" />
          {selected.length > 0 && (
            <span className="flex flex-wrap gap-1">
              {picked.map(p => (
                <span key={p.key} className="inline-flex min-w-0 max-w-full items-center gap-0.5 rounded-full bg-[var(--color-bg-hover)] py-0.5 pl-2 pr-0.5 text-xs">
                  <span className="min-w-0 truncate">{p.label}</span>
                  <button type="button" onClick={() => onChange(selected.filter(x => !p.values.includes(x)))} aria-label={`Убрать ${p.label}`}
                    className="tap-target shrink-0 rounded-full p-0.5 text-[var(--color-text-muted)] hover:text-[var(--color-negative)]">
                    <X size={11} />
                  </button>
                </span>
              ))}
            </span>
          )}
        </div>
      );
    }
    const cur = Array.isArray(filter.value) ? String(filter.value[0] ?? '') : String(filter.value ?? '');
    const withCur = cur && !options.some(o => o.value === cur) ? [{ value: cur, label: cur, hint: 'нет в справочнике' }, ...options] : options;
    return (
      <SearchSelect options={withCur} value={cur} onChange={v => onChange(v)} placeholder="Выберите…"
        searchPlaceholder="Название или код…" ariaLabel={def.label} className="w-full" panelClassName="w-[380px]" />
    );
  }

  const numeric = def.kind === 'number' || def.kind === 'int';
  const type = def.kind === 'date' ? 'date' : 'text';
  const inputMode = numeric ? 'decimal' as const : undefined;

  if (filter.op === 'between') {
    const arr = Array.isArray(filter.value) ? filter.value : ['', ''];
    return (
      <span className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2">
        <input className={cls} inputMode={inputMode} type={type} value={String(arr[0] ?? '')} aria-label="от"
          onChange={e => onChange([e.target.value, arr[1] ?? ''])} placeholder={numeric ? 'от' : undefined} />
        <input className={cls} inputMode={inputMode} type={type} value={String(arr[1] ?? '')} aria-label="до"
          onChange={e => onChange([arr[0] ?? '', e.target.value])} placeholder={numeric ? 'до' : undefined} />
      </span>
    );
  }

  const raw = Array.isArray(filter.value) ? '' : String(filter.value ?? '');
  return (
    <span className="flex min-w-0 flex-col gap-1">
      <input className={cls} type={type} inputMode={inputMode} value={raw}
        onChange={e => onChange(e.target.value)}
        placeholder={def.key === 'amount' ? '50000' : numeric ? 'число' : def.kind === 'text' ? 'текст' : undefined} />
      {/* Крупные суммы без разрядов читаются плохо — дублируем «50 000 ₽». */}
      {numeric && raw.trim().length > 3 && (
        <span className="text-[11px] text-[var(--color-text-muted)] tabular-nums">= {fmtNum(raw)}{def.label.includes('₽') ? ' ₽' : ''}</span>
      )}
    </span>
  );
}


/**
 * Поле «Товар»: подстрока + живой список того, что она ловит.
 *
 * Значение фильтра — ИМЕННО ПОДСТРОКА, а не выбранный пункт списка. Так и
 * задумано: один товар лежит в данных под десятками названий («Роклайт» — 25
 * строк и 12 product_id), и выбор одного названия поймал бы меньшую часть
 * сделок. Список внизу — не выбор значения, а проверка улова: видно, что
 * поймает подстрока, прежде чем строить отчёт. Клик по строке сужает запрос до
 * этого названия, если нужна именно одна позиция.
 */
function ProductSearchInput({ value, onChange, cls }: {
  value: string;
  onChange: (v: string) => void;
  cls: string;
}) {
  const [q, setQ] = useState(value);
  useEffect(() => { setQ(value); }, [value]);
  // Дебаунс: запрос к серверу — полный проход по сделкам (~1,3 с), на каждую
  // букву его слать нельзя.
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 450);
    return () => clearTimeout(t);
  }, [q]);

  const { data, isFetching } = useQuery<ProductSearchResponse>({
    queryKey: ['product-search', debounced],
    enabled: debounced.trim().length >= 3,
    queryFn: async () => {
      const res = await fetch(`/api/reports/product-search?q=${encodeURIComponent(debounced.trim())}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    staleTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
  });

  const short = q.trim().length > 0 && q.trim().length < 3;
  return (
    <span className="flex flex-col gap-1">
      <input className={cls} type="text" value={q}
        onChange={e => { setQ(e.target.value); onChange(e.target.value); }}
        placeholder="роклайт" />
      {short && <span className="text-[11px] text-[var(--color-text-muted)]">Нужно хотя бы 3 буквы</span>}
      {isFetching && <span className="text-[11px] text-[var(--color-text-muted)]">Ищу…</span>}
      {data && !data.tooShort && (
        data.deals === 0
          ? <span className="text-[11px] text-[var(--color-negative)]">Ничего не найдено — фильтр даст пустой отчёт</span>
          : (
            <>
              <span className="text-[11px] text-[var(--color-text-muted)]">
                Поймает {data.deals.toLocaleString('ru-RU')} сделок, {data.names.toLocaleString('ru-RU')} назв.
              </span>
              <span className="scroll-x max-h-32 overflow-y-auto rounded border border-[var(--color-border)]">
                {data.items.map(it => (
                  <button key={it.name} type="button"
                    onClick={() => { setQ(it.name); onChange(it.name); }}
                    title="Сузить фильтр до этого названия"
                    className="flex w-full items-center justify-between gap-2 px-2 py-1 text-left text-[11px] hover:bg-[var(--color-bg-hover)]">
                    <span className="truncate">{it.name}</span>
                    <span className="shrink-0 tabular-nums text-[var(--color-text-muted)]">{it.deals}</span>
                  </button>
                ))}
              </span>
            </>
          )
      )}
    </span>
  );
}

interface ProductSearchResponse {
  items: { name: string; deals: number; lines: number; sum: number }[];
  names: number;
  deals: number;
  tooShort?: boolean;
}
