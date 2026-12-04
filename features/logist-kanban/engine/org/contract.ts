// Контракт API оргструктуры логистики: GET /api/logist-kanban/org, POST /org/seed, POST /org/override.
import type { LinkKind, ManualStatus, OrgRole, SeedDiagnostics } from './model';

export interface OrgPerson {
  bitrixId: string;
  name: string | null;
  position: string | null;
  deptNames: string[];
  inSupplyDept: boolean;
  active: boolean;
  /** Итоговые роли (посев + ручные). */
  roles: OrgRole[];
  /** Исключён вручную целиком. */
  excluded: boolean;
  /** Итоговые свои проекты. */
  projects: number[];
  /** Прямые подчинённые (итог). */
  subordinates: string[];
  /** Что видит по оргструктуре: проекты (свои + подчинённых) и логисты (сам + подчинённые транзитивно). */
  sees: { all: boolean; groupIds: number[]; logistIds: string[] };
}

export interface OrgProject { groupId: number; name: string; active: boolean; logists: string[] }

export interface OrgLinkView {
  source: 'bitrix' | 'manual';
  kind: LinkKind;
  subject: string;
  object: string;
  effect: 'grant' | 'deny';
  reason: string | null;
  createdBy: string | null;
  createdAt: string | null;
  /** Только у ручных: как правка соотносится с посевом. */
  status?: ManualStatus;
}

export interface OrgSeedInfo {
  at: string | null;
  by: string | null;
  error: string | null;
  stats: { people: number; links: number; projects: number; supplyDepts: number } | null;
  diagnostics: SeedDiagnostics | null;
}

export interface OrgResponse {
  people: OrgPerson[];
  projects: OrgProject[];
  /** Ручные правки (с отметкой расхождения с посевом). Связи посева — в people (roles/projects/subordinates) + seedLinks. */
  manual: OrgLinkView[];
  seedLinks: OrgLinkView[];
  seed: OrgSeedInfo;
  /** Сейчас ни одной связи — видимость работает по старым очередям черновика (logist_queue_members). */
  fallback: boolean;
}

export interface OrgSeedResponse {
  skipped?: boolean;
  people: number;
  links: number;
  diagnostics: SeedDiagnostics;
}

export interface OrgOverrideBody {
  kind: LinkKind;
  subject: string;
  object: string;
  /** grant — дать, deny — снять (перекрывает Битрикс), clear — убрать ручную правку (вернуть как в Битриксе). */
  effect: 'grant' | 'deny' | 'clear';
  reason?: string | null;
}
