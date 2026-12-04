// Чистка входа шаблона (создание/правка/порядок). Без БД — проверяется в assert-templates.ts.
import { MAX_BODY, MAX_NAME, TEMPLATE_KINDS, type TemplateInput, type TemplateKind, type TemplateScope } from './types';

export class TemplateError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

function rec(x: unknown): Record<string, unknown> {
  return x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {};
}

export function cleanName(v: unknown): string {
  const s = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
  if (s.length < 2) throw new TemplateError('Назовите шаблон');
  if (s.length > MAX_NAME) throw new TemplateError(`Название — не длиннее ${MAX_NAME} символов`);
  return s;
}

export function cleanBody(v: unknown): string {
  // Переносы строк сохраняем (шаблон — многострочное сообщение), режем только хвостовые пробелы строк и пустоту по краям.
  const s = typeof v === 'string' ? v.replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/\s+$/, '')).join('\n').trim() : '';
  if (s.length < 2) throw new TemplateError('Напишите текст шаблона');
  if (s.length > MAX_BODY) throw new TemplateError(`Текст — не длиннее ${MAX_BODY} символов`);
  return s;
}

export function cleanKind(v: unknown): TemplateKind {
  if (TEMPLATE_KINDS.includes(v as TemplateKind)) return v as TemplateKind;
  throw new TemplateError('Выберите вид: «Вопрос менеджеру» или «Результат»');
}

export function cleanScope(v: unknown): TemplateScope {
  if (v === 'shared' || v === 'personal') return v;
  throw new TemplateError('Укажите, общий шаблон или личный');
}

export function cleanGroupIds(v: unknown): number[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new TemplateError('Некорректный список проектов');
  const out = new Set<number>();
  for (const x of v) {
    const n = Number(x);
    if (!Number.isInteger(n) || n <= 0) throw new TemplateError('Некорректный проект');
    out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

/** Полный вход создания. Личный шаблон проектами не ограничивается — groupIds обнуляются. */
export function parseCreate(raw: unknown): TemplateInput {
  const r = rec(raw);
  const scope = cleanScope(r.scope);
  return {
    scope,
    kind: cleanKind(r.kind),
    name: cleanName(r.name),
    body: cleanBody(r.body),
    groupIds: scope === 'shared' ? cleanGroupIds(r.groupIds) : [],
    active: r.active === undefined ? true : r.active === true,
  };
}

/** Частичная правка: только переданные поля. scope не меняется (общий ↔ личный — удалить и создать заново). */
export function parsePatch(raw: unknown): Partial<Omit<TemplateInput, 'scope'>> {
  const r = rec(raw);
  const out: Partial<Omit<TemplateInput, 'scope'>> = {};
  if ('kind' in r) out.kind = cleanKind(r.kind);
  if ('name' in r) out.name = cleanName(r.name);
  if ('body' in r) out.body = cleanBody(r.body);
  if ('groupIds' in r) out.groupIds = cleanGroupIds(r.groupIds);
  if ('active' in r) {
    if (typeof r.active !== 'boolean') throw new TemplateError('Некорректный флаг «активен»');
    out.active = r.active;
  }
  if (!Object.keys(out).length) throw new TemplateError('Нечего сохранять');
  return out;
}

/** Порядок: { scope, ids } — полный список id одного раздела в новом порядке. */
export function parseOrder(raw: unknown): { scope: TemplateScope; ids: number[] } {
  const r = rec(raw);
  const scope = cleanScope(r.scope);
  if (!Array.isArray(r.ids) || !r.ids.length) throw new TemplateError('Пустой порядок');
  const ids = r.ids.map(Number);
  if (ids.some(n => !Number.isInteger(n) || n <= 0)) throw new TemplateError('Некорректный id шаблона');
  if (new Set(ids).size !== ids.length) throw new TemplateError('Повтор в порядке шаблонов');
  return { scope, ids };
}
