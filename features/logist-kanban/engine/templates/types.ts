// Шаблоны ответов логистов (спека v2 04.12, LOGIST_REQUESTS_SPEC.md «v2», п.4). Контракт для API и UI.
// Файл без импортов рантайма — его тянут и клиентские компоненты (TemplatePicker), и assert-скрипт.
//
// Модель:
//  - shared   — общие: ведёт руководитель логистов / админ; можно ограничить проектами (groupIds; пусто = все проекты);
//  - personal — личные: ведёт сам логист, видит только он.
// Вид:
//  - question — «вопрос менеджеру»: сообщение в чат задачи, задача НЕ закрывается, статус и SLA не трогаются;
//  - result   — «результат»: сообщение-результат, закрывает задачу.

export type TemplateKind = 'question' | 'result';
export type TemplateScope = 'shared' | 'personal';

export const TEMPLATE_KINDS: readonly TemplateKind[] = ['question', 'result'];
export const TEMPLATE_KIND_LABEL: Record<TemplateKind, string> = {
  question: 'Вопрос менеджеру',
  result: 'Результат',
};
export const TEMPLATE_KIND_HINT: Record<TemplateKind, string> = {
  question: 'Сообщение в чат задачи, задача остаётся открытой',
  result: 'Ответ-результат, закрывает задачу',
};
export const TEMPLATE_SCOPE_LABEL: Record<TemplateScope, string> = { shared: 'Общий', personal: 'Личный' };

export interface LogistTemplate {
  id: number;
  scope: TemplateScope;
  kind: TemplateKind;
  name: string;
  body: string;
  /** Только для shared: проекты (group_id Битрикса), где шаблон предлагается. Пусто — все проекты снабжения. */
  groupIds: number[];
  sortOrder: number;
  active: boolean;
  /** bitrix id владельца личного шаблона; у общих — null. */
  ownerBitrixId: string | null;
  updatedAt: string;
  /** Смотрящий может править/удалять/двигать (сервер считает canEditTemplate). */
  canEdit?: boolean;
}

/** Вход создания/правки (после validate.ts — чистый). */
export interface TemplateInput {
  scope: TemplateScope;
  kind: TemplateKind;
  name: string;
  body: string;
  groupIds: number[];
  active: boolean;
}

// ── плейсхолдеры ─────────────────────────────────────────────────────────────────────────

/** Данные задачи и сделки для подстановки. Любое поле может отсутствовать — тогда плейсхолдер остаётся в тексте. */
export interface TemplateContext {
  manager_name?: string | null;
  deal_id?: string | number | null;
  deal_url?: string | null;
  product_group?: string | null;
  volume?: string | number | null;
  address?: string | null;
  logist_name?: string | null;
}

export type PlaceholderKey = keyof TemplateContext;

export const PLACEHOLDERS: readonly { key: PlaceholderKey; label: string }[] = [
  { key: 'manager_name', label: 'Имя менеджера' },
  { key: 'deal_id', label: 'Номер сделки' },
  { key: 'deal_url', label: 'Ссылка на сделку' },
  { key: 'product_group', label: 'Товарная группа' },
  { key: 'volume', label: 'Объём' },
  { key: 'address', label: 'Адрес доставки' },
  { key: 'logist_name', label: 'Имя логиста' },
];

export interface RenderResult {
  text: string;
  /** Известные плейсхолдеры, для которых в задаче нет данных (остались в тексте как есть — дописать руками). */
  missing: PlaceholderKey[];
}

// ── ограничения ──────────────────────────────────────────────────────────────────────────

export const MAX_NAME = 60;
export const MAX_BODY = 4000;
export const MAX_PERSONAL_TEMPLATES = 50;
export const MAX_SHARED_TEMPLATES = 100;

// ── API ──────────────────────────────────────────────────────────────────────────────────

export interface TemplateProject { groupId: number; name: string }

/** GET /api/logist-kanban/templates[?manage=1] */
export interface TemplatesListResponse {
  templates: LogistTemplate[];
  /** Может вести общие шаблоны (руководитель логистов / админ). */
  canManageShared: boolean;
  /** Может вести личные (логист или руководитель). */
  canManagePersonal: boolean;
  /** Проекты для ограничения общих шаблонов (те, что доступны смотрящему). */
  projects: TemplateProject[];
}
