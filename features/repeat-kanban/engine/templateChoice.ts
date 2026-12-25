// Какой шаблон сообщения подставить заказчику, когда шаблон не выбрали руками (24.12, Коваленко: «для ЮЛ — скрипт
// именно для ЮЛ»). Без БД: и сервер (автопостановка, очередь), и окна постановки.

export interface TemplateFlags { id: number; isDefault: boolean; isDefaultUl?: boolean }

/** Юрлицо: 'k' — карточка компании, 'x' — юр-сделка без карточки компании. Та же граница, что у воронки
 *  новой сделки (createDeal.ts: k и x → «Повторные юрлица»). */
export const isLegalClientKey = (clientKey: string): boolean => /^[kx]/.test(clientKey);

/** Шаблон по умолчанию для заказчика: юрлицу — отмеченный «для юрлиц», иначе общий, иначе первый. */
export function defaultTemplateFor<T extends TemplateFlags>(list: readonly T[], clientKey?: string | null): T | null {
  const ul = clientKey && isLegalClientKey(clientKey) ? list.find(t => t.isDefaultUl) : undefined;
  return ul ?? list.find(t => t.isDefault) ?? list[0] ?? null;
}

/** Подпись отметок в списке шаблонов. */
export function defaultHint(t: TemplateFlags): string | null {
  if (t.isDefault && t.isDefaultUl) return 'по умолчанию для всех';
  return t.isDefaultUl ? 'для юрлиц' : t.isDefault ? 'по умолчанию' : null;
}

/** Массовая постановка: у каждого заказчика — его шаблон по умолчанию. */
export const AUTO_TEMPLATE = 'auto';
