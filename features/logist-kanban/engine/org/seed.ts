// Посев оргструктуры логистики из Битрикса (только чтение): отделы (department.get, начальники UF_HEAD), сотрудники
// поддерева «Отдел снабжения» (user.get по UF_DEPARTMENT), участники 29 проектов (sonet_group.user.get).
// Логику решает чистая seedFromBitrix (model.ts); здесь — только сбор данных и запись. Запуск: кнопка
// «Подтянуть из Битрикса» (POST /api/logist-kanban/org/seed) и периодически (runLogistOrgSeedJob — подключает оркестратор).
import { bx } from '@/lib/bitrix/notify';
import { taskWebhook } from '@/features/repeat-kanban/engine/createDeal';
import { systemDb } from '@/lib/db/clients';
import { mergeSettings } from '../requests/priority';
import { findSupplyRoots, seedFromBitrix, type SeedDept, type SeedPerson, type SeedUser } from './model';
import { loadLinks, loadProjects, saveSeedError, writeSeed } from './repo';
import type { OrgSeedResponse } from './contract';

type BxPage<T> = { result?: T; next?: number; error?: string; error_description?: string };

async function bxAll<T>(method: string, params: Record<string, unknown>): Promise<T[]> {
  const out: T[] = [];
  let start: number | undefined = 0;
  for (let guard = 0; start !== undefined && guard < 60; guard++) {
    const body = await bx(taskWebhook(), method, { ...params, start }) as BxPage<T[] | Record<string, T>>;
    if (body.error) throw new Error(`${method}: ${body.error} ${body.error_description ?? ''}`.trim());
    const r = body.result;
    if (r == null) throw new Error(`${method}: пустой ответ`);
    out.push(...(Array.isArray(r) ? r : Object.values(r)));
    start = typeof body.next === 'number' ? body.next : undefined;
  }
  return out;
}

interface BxDept { ID: string | number; NAME?: string; PARENT?: string | number | null; UF_HEAD?: string | number | null }
interface BxUser {
  ID: string | number; NAME?: string | null; LAST_NAME?: string | null; ACTIVE?: boolean | string | null;
  WORK_POSITION?: string | null; UF_DEPARTMENT?: (string | number)[] | null;
}
interface BxMember { USER_ID: string | number }

const toUser = (u: BxUser): SeedUser => ({
  id: String(u.ID),
  name: [u.NAME, u.LAST_NAME].filter(x => x && String(x).trim()).join(' ').trim() || null,
  position: u.WORK_POSITION?.trim() || null,
  active: u.ACTIVE === true || u.ACTIVE === 'Y' || u.ACTIVE === '1',
  deptIds: (u.UF_DEPARTMENT ?? []).map(String),
});

async function usersByIds(ids: string[], into: Map<string, SeedUser>) {
  const need = ids.filter(id => /^\d+$/.test(id) && !into.has(id));
  for (let i = 0; i < need.length; i += 50) {
    for (const u of await bxAll<BxUser>('user.get', { FILTER: { ID: need.slice(i, i + 50) } })) into.set(String(u.ID), toUser(u));
  }
}

const SEED_LOCK = 774_313_001; // pg_try_advisory_lock: один посев на кластер

export async function seedLogistOrgFromBitrix(by: string): Promise<OrgSeedResponse> {
  const lock = await systemDb().connect();
  try {
    const got = await lock.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [SEED_LOCK]);
    if (!got.rows[0]?.ok) return { skipped: true, people: 0, links: 0, diagnostics: emptyDiag() };
    try {
      return await doSeed(by);
    } catch (e) {
      await saveSeedError(e instanceof Error ? e.message : String(e), by);
      throw e;
    } finally {
      await lock.query('SELECT pg_advisory_unlock($1)', [SEED_LOCK]).catch(() => {});
    }
  } finally {
    lock.release();
  }
}

const emptyDiag = () => ({ rootDepts: [], supplyDepts: 0, deptsWithoutProject: [], projectsWithoutLogist: [], membersNotLogist: [], supplyPeopleWithoutRole: [], projectsUnread: [] });

async function doSeed(by: string): Promise<OrgSeedResponse> {
  const projects = await loadProjects({ activeOnly: true });
  if (!projects.length) throw new Error('Нет проектов снабжения (logist_queues пуст) — сначала посев очередей из Панели снабжения');

  const departments: SeedDept[] = (await bxAll<BxDept>('department.get', {})).map(d => ({
    id: String(d.ID), name: String(d.NAME ?? '').trim(), parent: d.PARENT != null && String(d.PARENT) !== '' ? String(d.PARENT) : null,
    head: d.UF_HEAD != null && String(d.UF_HEAD) !== '' && String(d.UF_HEAD) !== '0' ? String(d.UF_HEAD) : null,
  }));
  // поддерево снабжения — чтобы спросить user.get только по нему
  const roots = findSupplyRoots(departments);
  if (!roots.length) throw new Error('В Битриксе не найден отдел снабжения/логистики — посев остановлен, связи не тронуты');
  const children = new Map<string, string[]>();
  for (const d of departments) if (d.parent) children.set(d.parent, [...(children.get(d.parent) ?? []), d.id]);
  const subtree: string[] = [];
  for (const st = [...roots]; st.length;) { const id = st.pop()!; if (subtree.includes(id)) continue; subtree.push(id); st.push(...(children.get(id) ?? [])); }

  const users = new Map<string, SeedUser>();
  for (let i = 0; i < subtree.length; i += 50) {
    for (const u of await bxAll<BxUser>('user.get', { FILTER: { UF_DEPARTMENT: subtree.slice(i, i + 50).map(Number), ACTIVE: true } })) {
      users.set(String(u.ID), toUser(u));
    }
  }
  if (!users.size) throw new Error('В отделе снабжения Битрикса не найдено ни одного сотрудника — посев остановлен');

  const projectMembers = new Map<number, string[]>();
  const failed: string[] = [];
  for (const p of projects) {
    try {
      projectMembers.set(p.group_id, (await bxAll<BxMember>('sonet_group.user.get', { ID: p.group_id })).map(m => String(m.USER_ID)));
    } catch (e) {
      failed.push(`${p.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (failed.length === projects.length) throw new Error(`Битрикс не отдал участников ни одного проекта (${failed[0]}) — посев остановлен`);
  // начальники отделов поддерева и участники проектов, которых нет среди сотрудников поддерева
  const heads = departments.filter(d => subtree.includes(d.id) && d.head).map(d => d.head!);
  await usersByIds([...new Set([...heads, ...[...projectMembers.values()].flat()])], users);

  const st = await systemDb().query<{ value: unknown }>(`SELECT value FROM logist_request_settings WHERE key = 'main'`).catch(() => ({ rows: [] as { value: unknown }[] }));
  const positionPatterns = mergeSettings(st.rows[0]?.value).notify.positionPatterns;

  const seed = seedFromBitrix({
    departments, users, projectMembers, positionPatterns, rootDeptIds: roots,
    projects: projects.map(p => ({ groupId: p.group_id, name: p.name })),
  });

  // люди из ручных правок, которых посев не знает, — тоже в справочник (имя/должность для экрана)
  const manualIds = new Set<string>();
  for (const l of await loadLinks()) if (l.source === 'manual') { manualIds.add(l.subject); if (l.kind === 'logist') manualIds.add(l.object); }
  const known = new Set(seed.people.map(p => p.bitrixId));
  const extra = [...manualIds].filter(id => !known.has(id));
  if (extra.length) {
    await usersByIds(extra, users);
    const deptName = new Map(departments.map(d => [d.id, d.name]));
    for (const id of extra) {
      const u = users.get(id);
      if (!u?.active) continue;
      seed.people.push({ bitrixId: id, name: u.name, position: u.position, deptNames: u.deptIds.map(d => deptName.get(d) ?? d), inSupplyDept: false } satisfies SeedPerson);
    }
  }
  seed.diagnostics.projectsUnread = failed.map(f => f.slice(0, 300));

  await writeSeed(seed, by, projects.length);
  return { people: seed.people.length, links: seed.links.length, diagnostics: seed.diagnostics };
}

/** Для фонового расписания (оркестратор подключает в instrumentation.ts): посев раз в N часов, ошибки — в лог и meta. */
export async function runLogistOrgSeedJob(): Promise<void> {
  try {
    const r = await seedLogistOrgFromBitrix('system:logistOrgSeed');
    if (!r.skipped) console.log(`[logist-org] посев: людей ${r.people}, связей ${r.links}`);
  } catch (e) {
    console.warn('[logist-org] посев не удался:', e instanceof Error ? e.message : e);
  }
}
