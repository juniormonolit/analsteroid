// Общая библиотека шаблонов «Мои шаблоны» с тегами (встреча владельца 17.12, план утверждён 18.12; миграция 335).
// Один набор на человека во всех разделах: свои + публичные (с автором) + системные. Теги: базовые ЧЛ/ЮЛ (не удаляются),
// общие (заводят админ и модератор), личные. В пикере — чипы тегов, по умолчанию тег по воронке сделки (0/2 → ЧЛ,
// 1/3 → ЮЛ), «по стадии» — подходящий стадии шаблон первым (как было у больших).
// Файл без импортов рантайма — его тянут клиентские компоненты и тест scripts/assert-template-library.ts.

export type TemplateKind = 'text' | 'questions';
export type TagKind = 'base' | 'common' | 'own';
export type BaseTagKey = 'chl' | 'ul';

export interface LibTag {
  id: number;
  name: string;
  kind: TagKind;
  systemKey: BaseTagKey | null;
  /** Смотрящий может переименовать / удалить (базовые — никто; общие — модератор; личные — владелец). */
  canEdit: boolean;
}

export interface LibTemplate {
  id: number;
  name: string;
  /** Текст; у 'questions' — вопросы по строке. Подстановки — {{ключ}} (repeat-kanban/engine/templatePlaceholders). */
  body: string;
  kind: TemplateKind;
  isPublic: boolean;
  /** «вы» / имя автора / «Монолитика» (системный). */
  owner: string | null;
  mine: boolean;
  /** Системный (owner NULL: стартовые наборы) — всегда публичный, правит модератор. */
  system: boolean;
  /** Правит текст и теги автора: свой — всегда; чужой публичный и системный — модератор. */
  canEdit: boolean;
  sort: number;
  /** Видимые смотрящему теги шаблона: от автора ∪ свои личные пометки. */
  tagIds: number[];
  /** Личные пометки смотрящего на чужом шаблоне (то, что он может менять, не будучи автором). */
  myTagIds: number[];
}

export interface LibraryResponse { templates: LibTemplate[]; tags: LibTag[]; canModerate: boolean }

/** Контекст места вставки: заказчик и менеджер — для подстановок; воронка и стадия — для тега и «по стадии». */
export interface TemplateCtx {
  /** k<id> компания / c<id> контакт (как у повторки). */
  clientKey?: string | null;
  /** Bitrix id менеджера — {{Менеджер}}, {{Имя менеджера}}. */
  managerId?: string | null;
  /** Воронка сделки (CATEGORY_ID). */
  funnel?: number | null;
  stageName?: string | null;
}

export const MAX_OWN_TEMPLATES = 80;
export const MAX_OWN_TAGS = 30;
export const NAME_MAX = 60;
export const BODY_MAX = 3000;
export const TAG_MAX = 30;

/** Базовый тег по воронке сделки: 0 и 2 — частные (ЧЛ), 1 и 3 — юрлица (ЮЛ). Иначе — по заказчику повторки
 *  (k — компания → ЮЛ, c — контакт → ЧЛ). Не понять — null («Все»). */
export function baseTagFor(ctx: Pick<TemplateCtx, 'funnel' | 'clientKey'> | null | undefined): BaseTagKey | null {
  const f = ctx?.funnel;
  if (f === 0 || f === 2) return 'chl';
  if (f === 1 || f === 3) return 'ul';
  const k = ctx?.clientKey ?? '';
  if (/^k\d+$/.test(k)) return 'ul';
  if (/^c\d+$/.test(k)) return 'chl';
  return null;
}

/** Базовый тег по названию шаблона — перенос шаблонов больших и стартовый набор («Частные · …», «Юрлица · …»). */
export function baseTagByName(name: string): BaseTagKey | null {
  const n = name.trim().toLowerCase().replace(/ё/g, 'е');
  if (/^(частн|физ)/.test(n)) return 'chl';
  if (/^(юр|стройкомп|компан)/.test(n)) return 'ul';
  return null;
}

/** Строки вопросов: пустые выкинуты, «1.» / «2)» в начале сняты. */
export const questionLines = (body: string) => body.split('\n').map(s => s.replace(/^\s*\d{1,2}[.)]\s*/, '').trim()).filter(Boolean);

/** Текст для вставки: 'questions' — нумерованным списком, 'text' — как есть. */
export function insertText(t: Pick<LibTemplate, 'kind' | 'body'>): string {
  if (t.kind !== 'questions') return t.body;
  return questionLines(t.body).map((q, i) => `${i + 1}. ${q}`).join('\n');
}

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е');

/** Шаблоны под выбранный тег (null — все) и строку поиска (название и текст, ё→е, каждое слово). */
export function filterTemplates(list: readonly LibTemplate[], tagId: number | null, q = ''): LibTemplate[] {
  const words = norm(q.trim()).split(/\s+/).filter(Boolean);
  return list.filter(t => (tagId == null || t.tagIds.includes(tagId))
    && (!words.length || words.every(w => norm(`${t.name}\n${t.body}`).includes(w))));
}

/** «По стадии» (РОП Осипов 18.11, было у больших): шаблон, подходящий стадии сделки, — по словам в названии;
 *  аудитория — по базовому тегу шаблона (или по названию, если тега нет). Нет стадии / не подошло — null. */
export function suggestByStage(list: readonly LibTemplate[], tags: readonly LibTag[], ctx: TemplateCtx | null | undefined): LibTemplate | null {
  const stage = ctx?.stageName;
  if (!stage) return null;
  const st = norm(stage);
  const company = baseTagFor({ funnel: ctx?.funnel ?? null }) === 'ul';
  let want: RegExp | null = null;
  if (/дешевле/.test(st)) want = /дешевле/;
  else if (company) {
    if (/ждем оплат|подтв/.test(st)) want = /оплат/;
    else if (/сч[её]т/.test(st)) want = /сч[её]т/;
    else if (/кп|созвонился|запрос|в работу|дозвонился|обработать/.test(st)) want = /кп/;
  } else {
    if (/подтвержденн/.test(st)) want = /в продажу/;
    else if (/забронировано/.test(st)) want = /подтверд/;
    else if (/озвучил|созвонился|запрос|в работу|дозвонился|обработать|материал/.test(st)) want = /озвучил|созвонил/;
  }
  if (!want) return null;
  const baseOf = new Map(tags.filter(g => g.systemKey).map(g => [g.id, g.systemKey!]));
  const audienceOf = (t: LibTemplate): BaseTagKey | null => t.tagIds.map(id => baseOf.get(id)).find(Boolean) ?? baseTagByName(t.name);
  const mine = company ? 'ul' : 'chl';
  const hit = (t: LibTemplate) => want!.test(norm(t.name));
  return list.find(t => hit(t) && audienceOf(t) === mine) ?? list.find(t => hit(t) && audienceOf(t) === null) ?? null;
}

/** Порядок тегов в чипах: базовые, общие, личные; внутри — как пришли (sort, имя). */
export function orderTags(tags: readonly LibTag[]): LibTag[] {
  const rank: Record<TagKind, number> = { base: 0, common: 1, own: 2 };
  return [...tags].sort((a, b) => rank[a.kind] - rank[b.kind]);
}
