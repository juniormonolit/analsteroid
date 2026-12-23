// Разрез «Проект» и группировки «По проекту / По типу / По виду» маркетинговых отчётов (задачи
// 14085, 14087). Клиентски-безопасный модуль: им пользуются и движок, и браузер.
import { SOURCE_ATTRS, PROJECTS, SARAFAN, FREE, type SourceAttrs } from './sourceAttrsData';

export const UNMAPPED_LABEL = 'Не разнесено';
export const UNMAPPED_PROJECT_ID = 'unmapped';

export function projectName(projectId: string): string {
  return Object.hasOwn(PROJECTS, projectId) ? PROJECTS[projectId] : UNMAPPED_LABEL;
}

/**
 * Проект (id) / тип / вид источника; null — источника нет в файле и правила его не берут.
 * Правила файла для новых источников (по названию из справочника): любой Wappi — «САРАФАН»,
 * «свободный» — общий проект свободных.
 */
export function sourceAttrs(sourceId: string | null | undefined, name?: string | null): SourceAttrs | null {
  if (sourceId === null || sourceId === undefined) return null;
  if (Object.hasOwn(SOURCE_ATTRS, sourceId)) return SOURCE_ATTRS[sourceId];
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
  return key === 'project' ? projectName(value) : value;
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
export function attrRowId(value: string, key: SourceAttrKey, attr: string): string {
  return `${value}${ATTR_SEP}${key}${ATTR_SEP}${attr}`;
}
export function splitAttrRowId(id: string): { value: string; attr: { key: SourceAttrKey; value: string } | null } {
  const [value, rawKey, ...rest] = id.split(ATTR_SEP);
  const key = parseSourceAttrKey(rawKey);
  return key ? { value, attr: { key, value: rest.join(ATTR_SEP) } } : { value: id, attr: null };
}
