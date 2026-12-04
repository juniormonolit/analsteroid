// Кто что может с шаблонами. Чистые функции поверх LogistScope (engine/org/scope.ts — одна функция видимости v2);
// проверяются в assert-templates.ts. API зовёт их ПЕРЕД каждой записью (урок аудита больших 18.11).
//  - пользоваться (список + рендер): логист, руководитель логистов, all (админ/руководитель логистики);
//  - общие: вести — isLogistLead или all. Руководитель без all ограничивает шаблон только своими проектами и правит
//    только шаблоны, целиком лежащие в его проектах (шаблон «для всех проектов» — только all);
//  - личные: ведёт владелец (bitrix id = scope.me); чужие личные не видны никому, даже админу.
import type { LogistTemplate, TemplateScope } from './types';

/** Подмножество LogistScope, нужное шаблонам (тесты собирают его без БД). */
export interface TemplateScopeCtx {
  me: string | null;
  all: boolean;
  groupIds: Set<number>;
  isLogist: boolean;
  isLogistLead: boolean;
}

export function canUseTemplates(s: TemplateScopeCtx): boolean {
  return s.all || s.isLogist || s.isLogistLead;
}

export function canManageShared(s: TemplateScopeCtx): boolean {
  return s.all || s.isLogistLead;
}

export function canManagePersonal(s: TemplateScopeCtx): boolean {
  return !!s.me && canUseTemplates(s);
}

/** Общий шаблон предлагается в окне ответа смотрящего: без ограничения проектов или пересекается с его проектами. */
export function sharedVisibleTo(t: Pick<LogistTemplate, 'groupIds'>, s: TemplateScopeCtx, groupId?: number | null): boolean {
  if (t.groupIds.length === 0) return true;
  if (groupId != null) return t.groupIds.includes(groupId);
  return s.all || t.groupIds.some(g => s.groupIds.has(g));
}

/** Может ли править/удалять/двигать именно этот шаблон. */
export function canEditTemplate(s: TemplateScopeCtx, t: Pick<LogistTemplate, 'scope' | 'groupIds' | 'ownerBitrixId'>): boolean {
  if (t.scope === 'personal') return !!s.me && t.ownerBitrixId === s.me;
  if (!canManageShared(s)) return false;
  if (s.all) return true;
  return t.groupIds.length > 0 && t.groupIds.every(g => s.groupIds.has(g));
}

/** Причина отказа на ограничение проектов общего шаблона (null — можно). */
export function groupIdsDenied(s: TemplateScopeCtx, scope: TemplateScope, groupIds: number[]): string | null {
  if (scope === 'personal' || s.all) return null;
  if (!groupIds.length) return 'Шаблон для всех проектов ведёт руководитель логистики или админ — выберите свои проекты';
  const foreign = groupIds.filter(g => !s.groupIds.has(g));
  return foreign.length ? 'Можно выбрать только свои проекты' : null;
}
