// Фильтр «Проекты» (задача 14090): проект / тип / вид источника сделки. Внутри раздела — «или»,
// между разделами — «и». Клиентски-безопасный модуль.
//
// В запросах, URL-снимках вкладок и сохранённых отчётах это обычные условия «Фильтра сделок»
// (src_project | src_channel | src_kind, оператор in): так их применяют все движки, дрилл и
// список сделок без отдельной проводки. Набор source_id на сервере даёт resolveSourceAttrFilters.
import { PROJECT_NAMES, UNMAPPED_LABEL, UNMAPPED_PROJECT_ID, attrLabel, projectBrand, type SourceAttrKey } from './sourceAttrs';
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

// ── Дерево «бренд → проекты» ──
type Option = { value: string; label: string };
export interface ProjectNode extends Option { projects: Option[] }

function projectTree(): ProjectNode[] {
  const nodes = new Map<string, ProjectNode>();
  for (const project of ATTR_OPTIONS.project) {
    const value = projectBrand(project.value) ?? project.value;
    const node = nodes.get(value)
      ?? { value, label: value === project.value ? project.label : attrLabel('project', value), projects: [] };
    node.projects.push(project);
    nodes.set(value, node);
  }
  return [...nodes.values()].sort((a, b) =>
    Number(a.value === UNMAPPED_PROJECT_ID) - Number(b.value === UNMAPPED_PROJECT_ID) || byName(a, b));
}

/** Бренды по алфавиту, «Не разнесено» — в конце. */
export const PROJECT_TREE: readonly ProjectNode[] = projectTree();

/** Выбранные значения → id проектов (галочки дерева). Незнакомое значение остаётся как есть. */
export function expandProjects(values: readonly string[]): string[] {
  return [...new Set(values.flatMap(v => PROJECT_TREE.find(n => n.value === v)?.projects.map(p => p.value) ?? [v]))];
}

/** Обратно: все проекты бренда отмечены — хранится бренд, а не список. */
export function compressProjects(ids: readonly string[]): string[] {
  const rest = new Set(ids);
  const brands: string[] = [];
  for (const node of PROJECT_TREE) {
    if (!node.projects.every(p => rest.has(p.value))) continue;
    brands.push(node.value);
    node.projects.forEach(p => rest.delete(p.value));
  }
  return [...brands, ...rest];
}

/** Поиск: совпал бренд — он со всеми проектами; совпали проекты — бренд с ними. `q` — в нижнем регистре. */
export function searchProjectTree(q: string): { node: ProjectNode; shown: Option[] }[] {
  const hit = (o: Option) => o.label.toLowerCase().includes(q);
  return PROJECT_TREE.flatMap(node => {
    const shown = !q || hit(node) ? node.projects : node.projects.filter(hit);
    return shown.length ? [{ node, shown }] : [];
  });
}

export function attrChips(sel: AttrSelection): { key: SourceAttrKey; value: string; text: string }[] {
  return ATTR_SECTIONS.flatMap(({ key, label }) =>
    sel[key].map(value => ({ key, value, text: `${label}: ${attrLabel(key, value)}` })));
}
