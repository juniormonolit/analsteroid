// Отчёт «Товарные группы» с группировкой «По отделу / По филиалу» (баг 22.12: всё схлопывалось
// в «Без отдела» / «Санкт-Петербург»). SQL группирует по «группа|менеджер» (как dimForGroupBy
// в bySources.ts); здесь сырой id сворачивается в «группа@@отдел» с отделом и филиалом менеджера.
// ЧИСТАЯ функция — тест scripts/assert-report-pg-team-split.ts.
import { NO_TEAM_LABEL, SOURCE_TEAM_SEP } from '@/lib/marketing/dimensions';

export type SplitTeam = { id: string; name: string; branch: string | null };
export type SplitManagerInfo = { branch: string | null; department: string | null; departmentId: string | null };
type Work = { primary: number; repeat: number; all: number };

export function splitProductGroupRowsByTeam<R extends { dimension_id: string }>(
  rows: R[],
  workByDim: Map<string, Work>,
  info: Map<string, SplitManagerInfo>,
): { rows: R[]; work: Map<string, Work>; teamById: Map<string, SplitTeam> } {
  const teamById = new Map<string, SplitTeam>();
  const resolve = (rid: string): string => {
    const i = rid.lastIndexOf('|');
    const pg = i < 0 ? rid : rid.slice(0, i);
    const mgr = i < 0 ? '__null__' : rid.slice(i + 1);
    const mi = mgr !== '__null__' ? info.get(mgr) : undefined;
    // Менеджер вне активной оргструктуры (уволен, без отдела) — «Без отдела», филиал — какой знаем.
    const team: SplitTeam = mi?.departmentId
      ? { id: mi.departmentId, name: mi.department ?? NO_TEAM_LABEL, branch: mi.branch }
      : { id: '__no_team__', name: NO_TEAM_LABEL, branch: mi?.branch ?? null };
    const id = `${pg}${SOURCE_TEAM_SEP}${team.id}`;
    if (!teamById.has(id)) teamById.set(id, team);
    return id;
  };
  const out = rows.map(r => ({ ...r, dimension_id: resolve(r.dimension_id) }));
  const work = new Map<string, Work>();
  for (const [rid, w] of workByDim) {
    const id = resolve(rid);
    const acc = work.get(id) ?? { primary: 0, repeat: 0, all: 0 };
    acc.primary += w.primary; acc.repeat += w.repeat; acc.all += w.all;
    work.set(id, acc);
  }
  return { rows: out, work, teamById };
}
