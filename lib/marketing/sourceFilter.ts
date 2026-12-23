// Фильтр «Проекты» (задача 14090): проект / тип / вид источника сделки. Внутри раздела — «или»,
// между разделами — «и». Клиентски-безопасный модуль.
//
// В запросах, URL-снимках вкладок и сохранённых отчётах это обычные условия «Фильтра сделок»
// (src_project | src_channel | src_kind, оператор in): так их применяют все движки, дрилл и
// список сделок без отдельной проводки. Набор source_id на сервере даёт resolveSourceAttrFilters.
import { PROJECT_NAMES, UNMAPPED_LABEL, UNMAPPED_PROJECT_ID, attrLabel, type SourceAttrKey } from './sourceAttrs';
import { SOURCE_ATTRS } from './sourceAttrsData';
import type { DealFilter } from '@/lib/metrics/dealFilters';

export type AttrSelection = Record<SourceAttrKey, string[]>;

export const ATTR_SECTIONS: { key: SourceAttrKey; label: string }[] = [
  { key: 'project', label: 'Проект' },
  { key: 'channel', label: 'Тип' },
  { key: 'kind', label: 'Вид' },
];

export const ATTR_FIELDS: Record<SourceAttrKey, string> = {
  project: 'src_project', channel: 'src_channel', kind: 'src_kind',
};

/** Отчёты с фильтром «Проекты»: маркетинговые и потоварный. */
export const ATTR_FILTER_SLUGS = new Set(['by-sources', 'by-product-groups']);

export function attrToDealFilters(sel: AttrSelection): DealFilter[] {
  return ATTR_SECTIONS.flatMap(({ key }) =>
    sel[key].length ? [{ field: ATTR_FIELDS[key], op: 'in' as const, value: sel[key] }] : []);
}

/** Разделить условия отчёта на выбор «Проектов» и обычный «Фильтр сделок». */
export function splitDealFilters(filters: readonly DealFilter[] | null | undefined): { attr: AttrSelection; rest: DealFilter[] } {
  const attr: AttrSelection = { project: [], channel: [], kind: [] };
  const rest: DealFilter[] = [];
  for (const f of filters ?? []) {
    const key = ATTR_SECTIONS.find(s => ATTR_FIELDS[s.key] === f.field)?.key;
    if (!key) { rest.push(f); continue; }
    attr[key] = (Array.isArray(f.value) ? f.value : [f.value]).map(String);
  }
  return { attr, rest };
}

const byName = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label, 'ru');

function textOptions(index: 1 | 2) {
  const values = new Set(Object.values(SOURCE_ATTRS).map(a => a[index]));
  return [...values].map(v => ({ value: v, label: v })).sort(byName)
    .concat({ value: UNMAPPED_LABEL, label: UNMAPPED_LABEL });
}

export const ATTR_OPTIONS: Record<SourceAttrKey, { value: string; label: string }[]> = {
  project: [...PROJECT_NAMES].map(([value, label]) => ({ value, label })).sort(byName)
    .concat({ value: UNMAPPED_PROJECT_ID, label: UNMAPPED_LABEL }),
  channel: textOptions(1),
  kind: textOptions(2),
};

export function attrChips(sel: AttrSelection): { key: SourceAttrKey; value: string; text: string }[] {
  return ATTR_SECTIONS.flatMap(({ key, label }) =>
    sel[key].map(value => ({ key, value, text: `${label}: ${attrLabel(key, value)}` })));
}
