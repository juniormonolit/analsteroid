// Колонки доски логиста вне запросов (17.12, владелец: «нужно, чтобы было точно так же», как «[MLT] Канбан логиста»
// в Битриксе): «Свои задачи», «Дебиторка», «Курьеры», «Коррекция». Здесь — НАСТРОЙКА отбора и поиск проектов.
//
// Правила сверены 17.12 с доской Битрикса на задачах Алены Афанасьевой (логист 2062): «Свои задачи» 3 = три её открытые
// задачи без проекта, где она исполнитель (задачу без проекта, которую она поставила Авдейчику, Битрикс не показывает);
// «Дебиторка» 2 = открытые задачи «Поставщики ДЕБИТОРКА», где она исполнитель (ставит Диана Лобанова, бухгалтерия);
// «Коррекция» 65 = открытые задачи «Коррекции заявок», которые она ПОСТАВИЛА (исполнитель — Яна Бледных). «Курьеры» 0 —
// у неё таких нет; владелец 17.12: логист — постановщик (раньше брали постановщика или исполнителя).
//
// Проекты ищем в Битриксе по названию (sonet_group.get, только чтение), кэш 1 ч. ID не зашиты: найденные 17.12 —
// Дебиторка 38 «Поставщики ДЕБИТОРКА», Курьеры 35 «Курьеры СПб», 39 «Курьеры МСК», 91 «Курьеры СПб (задачи по УПД…)»,
// Коррекция 49 «Коррекция заявок». Переопределить без деплоя кода — env LOGIST_SECTION_GROUPS
// ('debt:38;couriers:35,39,91;correction:49'): заданный раздел берётся из env, остальные — поиском.
import { bxBatch, taskWebhook, type BatchCmd } from '@/features/big-deals-kanban/engine/rest';
import type { LogistExtraSection, LogistProjectRef } from './contract';

/** Кто из участников задачи должен быть логистом, чтобы задача попала в его колонку. */
export type SectionRole = 'responsible' | 'creator' | 'any';

export interface SectionRule {
  key: LogistExtraSection;
  /** Поиск проектов по названию (без проекта — у «Своих»: GROUP_ID = 0). */
  match: RegExp | null;
  role: SectionRole;
}

export const SECTION_RULES: readonly SectionRule[] = [
  { key: 'own', match: null, role: 'responsible' },
  // «Клиенты ДОЛГИ» (40) — долги заказчиков, не поставщиков: в Битриксе на доске логиста их нет.
  { key: 'debt', match: /дебитор/i, role: 'responsible' },
  // Курьеры — логист ПОСТАНОВЩИК (решение владельца 17.12: исполнитель — курьер, не логист).
  { key: 'couriers', match: /курьер/i, role: 'creator' },
  { key: 'correction', match: /коррекци[яи]\s+заяв/i, role: 'creator' },
];

export const ruleOf = (k: LogistExtraSection): SectionRule => SECTION_RULES.find(r => r.key === k)!;

export type SectionProjects = Record<LogistExtraSection, LogistProjectRef[]>;

const TTL = 60 * 60_000;
const FAIL_TTL = 5 * 60_000;
let cache: { at: number; ttl: number; val: SectionProjects } | null = null;
let inflight: Promise<SectionProjects> | null = null;

const empty = (): SectionProjects => ({ own: [], debt: [], couriers: [], correction: [] });

/** env LOGIST_SECTION_GROUPS='debt:38;couriers:35,39' → { debt: [38], couriers: [35, 39] }. */
export function parseSectionEnv(raw: string | undefined): Partial<Record<LogistExtraSection, number[]>> {
  const out: Partial<Record<LogistExtraSection, number[]>> = {};
  for (const part of String(raw ?? '').split(';')) {
    const [k, ids] = part.split(':').map(s => s?.trim());
    if (!k || !ids || !SECTION_RULES.some(r => r.key === k && r.match)) continue;
    const list = ids.split(',').map(Number).filter(n => Number.isInteger(n) && n > 0);
    if (list.length) out[k as LogistExtraSection] = list;
  }
  return out;
}

interface BxGroup { ID: string; NAME: string; ACTIVE?: string; CLOSED?: string }

async function fetchAllGroups(): Promise<BxGroup[]> {
  // ~100 проектов на портале: одна пачка из 4 страниц по 50.
  const cmds: Record<string, BatchCmd> = {};
  for (let s = 0; s < 200; s += 50) cmds[`g${s}`] = { method: 'sonet_group.get', params: { ORDER: { ID: 'ASC' }, start: s } };
  const r = await bxBatch<BxGroup[]>(taskWebhook(), cmds);
  const seen = new Map<string, BxGroup>();
  for (const page of Object.values(r.result)) for (const g of Array.isArray(page) ? page : []) seen.set(String(g.ID), g);
  return [...seen.values()];
}

async function resolve(): Promise<SectionProjects> {
  const env = parseSectionEnv(process.env.LOGIST_SECTION_GROUPS);
  const out = empty();
  out.own = [{ id: 0, name: 'Без проекта', region: null, section: 'own' }];
  const groups = await fetchAllGroups();
  const byId = new Map(groups.map(g => [Number(g.ID), g]));
  for (const rule of SECTION_RULES) {
    if (!rule.match) continue;
    const fixed = env[rule.key];
    const found = fixed
      ? fixed.map(id => ({ id, name: byId.get(id)?.NAME?.trim() || `Проект ${id}` }))
      : groups.filter(g => g.ACTIVE !== 'N' && g.CLOSED !== 'Y' && rule.match!.test(g.NAME ?? ''))
        .map(g => ({ id: Number(g.ID), name: g.NAME.trim() }));
    out[rule.key] = found.map(p => ({ ...p, region: null, section: rule.key }));
  }
  console.log(`[logist-v2] проекты разделов: ${SECTION_RULES.filter(r => r.match).map(r => `${r.key}=${out[r.key].map(p => p.id).join(',') || '—'}`).join(' ')}`);
  return out;
}

/** Проекты колонок «не запросов». Битрикс не ответил — пусто (колонки пустые, доска запросов работает), повтор через 5 мин. */
export async function loadSectionProjects(): Promise<SectionProjects> {
  if (cache && Date.now() - cache.at < cache.ttl) return cache.val;
  inflight ??= resolve()
    .then(val => { cache = { at: Date.now(), ttl: TTL, val }; return val; })
    .catch(e => {
      console.warn('[logist-v2] проекты разделов не найдены:', e instanceof Error ? e.message : e);
      const val = cache?.val ?? { ...empty(), own: [{ id: 0, name: 'Без проекта', region: null, section: 'own' as const }] };
      cache = { at: Date.now(), ttl: FAIL_TTL, val };
      return val;
    })
    .finally(() => { inflight = null; });
  return inflight;
}

/** Раздел задачи по проекту: проекты снабжения — запрос; 0 — свои; проекты разделов — их раздел; иначе null. */
export function sectionOfGroup(groupId: number, supply: ReadonlySet<number>, sp: SectionProjects): 'request' | LogistExtraSection | null {
  if (supply.has(groupId)) return 'request';
  if (!groupId) return 'own';
  for (const rule of SECTION_RULES) if (rule.match && sp[rule.key].some(p => p.id === groupId)) return rule.key;
  return null;
}

/** Логист — нужный участник задачи раздела (правило role). */
export function sectionPersonMatch(role: SectionRole, t: { responsibleId: string | null; createdBy: string | null }, logists: ReadonlySet<string>): boolean {
  const r = !!t.responsibleId && logists.has(t.responsibleId);
  const c = !!t.createdBy && logists.has(t.createdBy);
  return role === 'responsible' ? r : role === 'creator' ? c : r || c;
}
