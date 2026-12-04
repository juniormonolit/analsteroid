// Хранилище оргструктуры логистики (миграция 313): связи, справочник людей, итог посева. Кэш связей в процессе
// (logistScope зовётся на каждый запрос доски) — короткий TTL + сброс при любой записи из этого процесса.
import { systemDb } from '@/lib/db/clients';
import { effectiveOrg, type EffectiveOrg, type LinkKind, type OrgLink, type SeedDiagnostics, type SeedResult } from './model';

export class OrgInputError extends Error {}

interface LinkRow {
  source: 'bitrix' | 'manual'; kind: LinkKind; subject_bitrix_id: string; object: string; effect: 'grant' | 'deny';
  reason: string | null; created_by: string | null; created_at: Date | null;
}
export interface StoredLink extends OrgLink { createdBy: string | null; createdAt: string | null }

const toLink = (r: LinkRow): StoredLink => ({
  source: r.source, kind: r.kind, subject: r.subject_bitrix_id, object: r.object, effect: r.effect, reason: r.reason,
  createdBy: r.created_by, createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
});

export async function loadLinks(): Promise<StoredLink[]> {
  const r = await systemDb().query<LinkRow>(
    `SELECT source, kind, subject_bitrix_id, object, effect, reason, created_by, created_at FROM logist_org_links`);
  return r.rows.map(toLink);
}

// ── кэш для logistScope ─────────────────────────────────────────────────────────────────

const TTL_MS = 30_000;
export interface OrgSnapshot { links: StoredLink[]; org: EffectiveOrg; empty: boolean; at: number }
let cached: { at: number; p: Promise<OrgSnapshot | null> } | null = null;

/** null — таблиц оргструктуры нет (миграция 313 не накатана). */
export function loadOrgCached(): Promise<OrgSnapshot | null> {
  const now = Date.now();
  if (cached && now - cached.at < TTL_MS) return cached.p;
  const p = loadLinks().then(
    links => ({ links, org: effectiveOrg(links), empty: links.length === 0, at: now }),
    (e: unknown) => {
      if ((e as { code?: string }).code === '42P01') return null;
      throw e;
    },
  );
  cached = { at: now, p };
  p.catch(() => { if (cached?.p === p) cached = null; });
  return p;
}

export function invalidateOrgCache() { cached = null; }

// ── справочники ─────────────────────────────────────────────────────────────────────────

export interface PersonRow {
  bitrix_id: string; name: string | null; work_position: string | null; active: boolean; dept_names: string[]; in_supply_dept: boolean;
}
export async function loadPeople(): Promise<PersonRow[]> {
  const r = await systemDb().query<PersonRow>(
    `SELECT bitrix_id, name, work_position, active, dept_names, in_supply_dept FROM logist_org_people ORDER BY name NULLS LAST`);
  return r.rows;
}

export interface ProjectRow { group_id: number; name: string; active: boolean }
/** 29 проектов снабжения = очереди черновика (logist_queues, посев из Панели снабжения). */
export async function loadProjects(opts: { activeOnly?: boolean } = {}): Promise<ProjectRow[]> {
  const r = await systemDb().query<ProjectRow>(
    `SELECT group_id, name, active FROM logist_queues ${opts.activeOnly ? 'WHERE active' : ''} ORDER BY sort, region NULLS LAST, name`);
  return r.rows.map(x => ({ ...x, group_id: Number(x.group_id) }));
}

export interface SeedMeta {
  at?: string; by?: string; error?: string | null;
  stats?: { people: number; links: number; projects: number; supplyDepts: number };
  diagnostics?: SeedDiagnostics;
}
export async function loadSeedMeta(): Promise<SeedMeta> {
  const r = await systemDb().query<{ value: SeedMeta }>(`SELECT value FROM logist_org_meta WHERE key = 'seed'`);
  return r.rows[0]?.value ?? {};
}

async function saveSeedMeta(patch: SeedMeta) {
  await systemDb().query(
    `INSERT INTO logist_org_meta (key, value, updated_at) VALUES ('seed', $1::jsonb, now())
     ON CONFLICT (key) DO UPDATE SET value = logist_org_meta.value || EXCLUDED.value, updated_at = now()`,
    [JSON.stringify(patch)]);
}
export const saveSeedError = (error: string, by: string) =>
  saveSeedMeta({ error: error.slice(0, 500), by, at: new Date().toISOString() }).catch(() => {});

// ── запись посева ───────────────────────────────────────────────────────────────────────

/** Посев целиком заменяет связи source='bitrix' и обновляет справочник людей. Ручные связи не трогаются. */
export async function writeSeed(seed: SeedResult, by: string, projects: number): Promise<void> {
  const client = await systemDb().connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM logist_org_links WHERE source = 'bitrix'`);
    if (seed.links.length) {
      await client.query(
        `INSERT INTO logist_org_links (source, kind, subject_bitrix_id, object, effect, reason, created_by)
         SELECT 'bitrix', k, s, o, 'grant', r, $5 FROM unnest($1::text[], $2::text[], $3::text[], $4::text[]) AS t(k, s, o, r)`,
        [seed.links.map(l => l.kind), seed.links.map(l => l.subject), seed.links.map(l => l.object), seed.links.map(l => l.reason ?? null), by]);
    }
    // люди: пришедшие — обновить; не пришедшие — пометить неактивными (ручные связи на них остаются)
    await client.query(`UPDATE logist_org_people SET active = false, updated_at = now()
                         WHERE NOT (bitrix_id = ANY($1::text[])) AND active`, [seed.people.map(p => p.bitrixId)]);
    for (const p of seed.people) {
      await client.query(
        `INSERT INTO logist_org_people (bitrix_id, name, work_position, active, dept_names, in_supply_dept, synced_at, updated_at)
         VALUES ($1, $2, $3, true, $4, $5, now(), now())
         ON CONFLICT (bitrix_id) DO UPDATE SET name = EXCLUDED.name, work_position = EXCLUDED.work_position, active = true,
           dept_names = EXCLUDED.dept_names, in_supply_dept = EXCLUDED.in_supply_dept, synced_at = now(), updated_at = now()`,
        [p.bitrixId, p.name, p.position, p.deptNames, p.inSupplyDept]);
    }
    await client.query(
      `INSERT INTO logist_org_meta (key, value, updated_at) VALUES ('seed', $1::jsonb, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [JSON.stringify({
        at: new Date().toISOString(), by, error: null, diagnostics: seed.diagnostics,
        stats: { people: seed.people.length, links: seed.links.length, projects, supplyDepts: seed.diagnostics.supplyDepts },
      } satisfies SeedMeta)]);
    await client.query(`INSERT INTO logist_org_log (by_login, action, payload) VALUES ($1, 'seed', $2::jsonb)`,
      [by, JSON.stringify({ people: seed.people.length, links: seed.links.length })]);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
    invalidateOrgCache();
  }
}

// ── ручные правки ───────────────────────────────────────────────────────────────────────

export interface ManualEdit { kind: LinkKind; subject: string; object: string; effect: 'grant' | 'deny' | 'clear'; reason?: string | null }

const ROLE_OBJECTS = new Set(['logist', 'lead', 'head', '*']);

export function parseManualEdit(raw: unknown): ManualEdit {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const kind = r.kind;
  if (kind !== 'role' && kind !== 'project' && kind !== 'logist') throw new OrgInputError('kind: role | project | logist');
  const effect = r.effect;
  if (effect !== 'grant' && effect !== 'deny' && effect !== 'clear') throw new OrgInputError('effect: grant | deny | clear');
  const subject = String(r.subject ?? '').trim();
  const object = String(r.object ?? '').trim();
  if (!/^\d{1,10}$/.test(subject)) throw new OrgInputError('Некорректный сотрудник (bitrix id)');
  if (kind === 'role') {
    if (!ROLE_OBJECTS.has(object)) throw new OrgInputError('Роль: logist | lead | head | *');
    if (object === '*' && effect === 'grant') throw new OrgInputError('«*» — только исключение человека (deny)');
  } else if (kind === 'project') {
    if (!/^\d{1,10}$/.test(object) || Number(object) <= 0) throw new OrgInputError('Некорректный проект (group_id)');
  } else {
    if (!/^\d{1,10}$/.test(object)) throw new OrgInputError('Некорректный подчинённый (bitrix id)');
    if (object === subject) throw new OrgInputError('Нельзя подчинить человека самому себе');
  }
  const reason = typeof r.reason === 'string' && r.reason.trim() ? r.reason.trim().slice(0, 300) : null;
  return { kind, subject, object, effect, reason };
}

export async function applyManualEdit(e: ManualEdit, by: string): Promise<void> {
  const client = await systemDb().connect();
  try {
    await client.query('BEGIN');
    if (e.effect === 'clear') {
      await client.query(`DELETE FROM logist_org_links WHERE source = 'manual' AND kind = $1 AND subject_bitrix_id = $2 AND object = $3`,
        [e.kind, e.subject, e.object]);
    } else {
      await client.query(
        `INSERT INTO logist_org_links (source, kind, subject_bitrix_id, object, effect, reason, created_by)
         VALUES ('manual', $1, $2, $3, $4, $5, $6)
         ON CONFLICT (source, kind, subject_bitrix_id, object)
           DO UPDATE SET effect = EXCLUDED.effect, reason = EXCLUDED.reason, created_by = EXCLUDED.created_by, created_at = now()`,
        [e.kind, e.subject, e.object, e.effect, e.reason ?? null, by]);
    }
    // человек, добавленный вручную и ещё не известный посеву, — в справочник (имя подтянет следующий посев)
    await client.query(`INSERT INTO logist_org_people (bitrix_id) VALUES ($1) ON CONFLICT DO NOTHING`, [e.subject]);
    if (e.kind === 'logist') await client.query(`INSERT INTO logist_org_people (bitrix_id) VALUES ($1) ON CONFLICT DO NOTHING`, [e.object]);
    await client.query(`INSERT INTO logist_org_log (by_login, action, payload) VALUES ($1, $2, $3::jsonb)`,
      [by, e.effect, JSON.stringify(e)]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
    invalidateOrgCache();
  }
}
