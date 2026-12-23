// Разрез «Проект» маркетинговых отчётов (задача 14085). Клиентски-безопасный модуль: им
// пользуются и движок отчёта, и раскладка сделок дрилл-дауна в браузере.
import { SOURCE_ATTRS, SARAFAN, FREE, type SourceAttrs } from './sourceAttrsData';

export const UNMAPPED_LABEL = 'Не разнесено';

/**
 * Проект / тип / вид источника; null — источника нет в файле и правила его не берут.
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

export function sourceProject(sourceId: string | null | undefined, name?: string | null): string {
  return sourceAttrs(sourceId, name)?.[0] ?? UNMAPPED_LABEL;
}
