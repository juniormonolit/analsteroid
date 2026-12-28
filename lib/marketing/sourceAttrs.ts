// Разрез «Проект» и группировки «По проекту / По типу / По виду» маркетинговых отчётов (задачи
// 14085, 14087). Клиентски-безопасный модуль: им пользуются и движок, и браузер.
import { SOURCE_ATTRS, PROJECTS, BRANDS, MONOLIT_SPLITS, MONOLIT_SITE_PROJECTS, SARAFAN, FREE, type SourceAttrs } from './sourceAttrsData';

export const UNMAPPED_LABEL = 'Не разнесено';
export const UNMAPPED_PROJECT_ID = 'unmapped';

// Названия, различающиеся только регистром букв и пробелами, — один проект (решение Стаса 23.12).
// Файл соответствия не правим: id — первой записи, название — вариант с большим числом заглавных.
const canonicalId = new Map<string, string>();
const names = new Map<string, string>();
const byName = new Map<string, string>();
const capitals = (s: string) => s.match(/\p{Lu}/gu)?.length ?? 0;
for (const [id, raw] of Object.entries(PROJECTS)) {
  const name = raw.trim().replace(/\s+/g, ' ');
  const key = name.toLowerCase();
  const first = byName.get(key) ?? id;
  byName.set(key, first);
  canonicalId.set(id, first);
  const prev = names.get(first);
  if (prev === undefined || capitals(name) > capitals(prev)) names.set(first, name);
}

/** id проекта → название, без дублей: этим списком выбирают проекты. */
export const PROJECT_NAMES: ReadonlyMap<string, string> = names;

// ── Бренды (14090) ──
// Значение фильтра «Проект» — id проекта либо `brand:<id>`: весь бренд, включая его будущие проекты.
export const BRAND_PREFIX = 'brand:';
const normalize = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const brandByName = new Map(Object.entries(BRANDS).map(([id, name]) => [normalize(name), id]));
const brandOfProject = new Map<string, string>();
// У разделённых проектов между брендом и «|» стоит источник — бренд не из названия.
const splitIds = new Set([...Object.values(MONOLIT_SPLITS).flat(), ...MONOLIT_SITE_PROJECTS]);
for (const [id, name] of names) {
  const brand = splitIds.has(id) ? 'monolit' : brandByName.get(normalize(name.split('|')[0]));
  if (brand) brandOfProject.set(id, BRAND_PREFIX + brand);
}

/** Значение `brand:<id>` бренда проекта; undefined — проект вне брендов («Не разнесено»). */
export function projectBrand(projectId: string): string | undefined {
  return brandOfProject.get(projectId);
}

export function projectName(projectId: string): string {
  return names.get(projectId) ?? UNMAPPED_LABEL;
}

function canonical(attrs: SourceAttrs): SourceAttrs {
  const id = canonicalId.get(attrs[0])!;
  return id === attrs[0] ? attrs : [id, attrs[1], attrs[2]];
}

/**
 * Проект (id) / тип / вид источника; null — источник заполнен, но его нет в файле и правила
 * его не берут. Сделка совсем без источника — «САРАФАН» (решение Стаса 23.12).
 * Правила файла для новых источников (по названию из справочника): любой Wappi — «САРАФАН»,
 * «свободный» — общий проект свободных.
 */
export function sourceAttrs(sourceId: string | null | undefined, name?: string | null): SourceAttrs | null {
  if (sourceId === null || sourceId === undefined) return SARAFAN;
  if (Object.hasOwn(SOURCE_ATTRS, sourceId)) return canonical(SOURCE_ATTRS[sourceId]);
  const n = (name ?? '').toLowerCase();
  if (n.includes('wappi')) return SARAFAN;
  if (n.includes('свободный')) return FREE;
  return null;
}

const ATTR_INDEX = { project: 0, channel: 1, kind: 2 } as const;
export type SourceAttrKey = keyof typeof ATTR_INDEX;
export function parseSourceAttrKey(raw: unknown): SourceAttrKey | null {
  return typeof raw === 'string' && Object.hasOwn(ATTR_INDEX, raw) ? (raw as SourceAttrKey) : null;
}

/** Значение, по которому группируют и отбирают: у проекта — id, у типа и вида — текст из файла. */
export function sourceAttr(key: SourceAttrKey, sourceId: string | null | undefined, name?: string | null): string {
  return sourceAttrs(sourceId, name)?.[ATTR_INDEX[key]] ?? unmappedValue(key);
}

export function unmappedValue(key: SourceAttrKey): string {
  return key === 'project' ? UNMAPPED_PROJECT_ID : UNMAPPED_LABEL;
}

export function attrLabel(key: SourceAttrKey, value: string): string {
  if (key !== 'project') return value;
  if (!value.startsWith(BRAND_PREFIX)) return projectName(value);
  const brand = value.slice(BRAND_PREFIX.length);
  return Object.hasOwn(BRANDS, brand) ? BRANDS[brand] : value;
}

export function sourceProject(sourceId: string | null | undefined, name?: string | null): string {
  return sourceAttr('project', sourceId, name);
}

/** Значения `grouping` второй строки («По проекту / По типу / По виду»). */
export const ATTR_GROUPING = { src_project: 'project', src_channel: 'channel', src_kind: 'kind' } as const;
export type AttrGrouping = keyof typeof ATTR_GROUPING;
export function isAttrGrouping(g: string): g is AttrGrouping {
  return Object.hasOwn(ATTR_GROUPING, g);
}

// Строка отчёта при такой группировке — пара «значение измерения × проект/тип/вид»:
// id = `значение##ключ##название`. Дрилл и список сделок получают id целиком и отбирают по обоим.
const ATTR_SEP = '##';
/** «Любое значение измерения»: id секции «По проекту / типу / виду» отбирает только по источникам. */
export const ATTR_ANY = '*';
export function attrRowId(value: string, key: SourceAttrKey, attr: string): string {
  return `${value}${ATTR_SEP}${key}${ATTR_SEP}${attr}`;
}
export function splitAttrRowId(id: string): { value: string; attr: { key: SourceAttrKey; value: string } | null } {
  const [value, rawKey, ...rest] = id.split(ATTR_SEP);
  const key = parseSourceAttrKey(rawKey);
  return key ? { value, attr: { key, value: rest.join(ATTR_SEP) } } : { value: id, attr: null };
}
