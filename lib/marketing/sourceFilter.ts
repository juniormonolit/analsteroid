// Фильтр «Проекты» (задача 14090): проект / тип / вид источника сделки. Внутри раздела — «или»,
// между разделами — «и». Клиентски-безопасный модуль.
//
// В запросах, URL-снимках вкладок и сохранённых отчётах это обычные условия «Фильтра сделок»
// (src_project | src_channel | src_kind, оператор in): так их применяют все движки, дрилл и
// список сделок без отдельной проводки. Набор source_id на сервере даёт resolveSourceAttrFilters.
import { PROJECT_NAMES, UNMAPPED_LABEL, UNMAPPED_PROJECT_ID, attrLabel, projectBrand, type SourceAttrKey } from './sourceAttrs';
import { SOURCE_ATTRS, MONOLIT_SPLITS } from './sourceAttrsData';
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

// ── Плоский список: каждый проект отдельно (14199), проекты одного бренда рядом ──
/** «Велесарк · СПб · SEO»: бренд, город, канал. */
export function projectTitle(id: string): string {
  const [brand, channel, city] = attrLabel('project', id).split('|').map(s => s.trim());
  return [brand, city, channel].filter(Boolean).join(' · ');
}

export const PROJECT_LIST: readonly Option[] = PROJECT_TREE.flatMap(node =>
  node.projects.map(p => ({ value: p.value, label: projectTitle(p.value) })).sort(byName));

const listIndex = new Map(PROJECT_LIST.map((p, i) => [p.value, i]));
const order = (id: string) => listIndex.get(id) ?? PROJECT_LIST.length;

/**
 * Выбранные значения → id проектов (галочки). `brand:<id>` из прежних ссылок и сохранённых
 * отчётов раскладывается в свои проекты, прежний id разделённого проекта — в новые;
 * незнакомое значение остаётся как есть.
 */
export function expandProjects(values: readonly string[]): string[] {
  return [...new Set(values.flatMap(v => PROJECT_TREE.find(n => n.value === v)?.projects.map(p => p.value)
    ?? MONOLIT_SPLITS[v] ?? [v]))]
    .sort((a, b) => order(a) - order(b));
}

/**
 * Галочки → значения фильтра при «Применить» и снятии чипа. Выбирают проекты по одному; прежнее
 * `brand:<id>` сохраняется, только пока отмечены все его проекты, — отчёт остаётся тем же.
 * Ничего не меняли — значения и их порядок (а значит и URL) прежние.
 */
export function applyProjects(previous: readonly string[], ids: readonly string[]): string[] {
  const before = expandProjects(previous);
  if (before.length === ids.length && before.every(id => ids.includes(id))) return [...previous];
  const rest = new Set(ids);
  const brands = previous.filter(v => {
    const node = PROJECT_TREE.find(n => n.value === v);
    if (!node || !node.projects.every(p => ids.includes(p.value))) return false;
    node.projects.forEach(p => rest.delete(p.value));
    return true;
  });
  return [...brands, ...rest];
}

/** Подпись кнопки: полное имя первого проекта, « +N» и весь список для подсказки. */
export function projectSummary(values: readonly string[]): { main: string; more: string; full: string } | null {
  const titles = expandProjects(values).map(projectTitle);
  if (!titles.length) return null;
  return { main: titles[0], more: titles.length > 1 ? ` +${titles.length - 1}` : '', full: titles.join('\n') };
}

export function attrChips(sel: AttrSelection): { key: SourceAttrKey; value: string; text: string }[] {
  return ATTR_SECTIONS.flatMap(({ key, label }) => (key === 'project' ? expandProjects(sel[key]) : sel[key])
    .map(value => ({ key, value, text: `${label}: ${key === 'project' ? projectTitle(value) : value}` })));
}
