// «Висяки по РОПам», итерация 3 — чистое построение дерева Филиал → Отдел (РОП) → Менеджер под ReportTable (без JSX,
// проверяется scripts/assert-rop-stale.ts). Отдел = department из оргструктуры, филиал = branch (как «По менеджерам»).
import type { Metric } from '@/lib/metrics/types';
import type { RowDeltas } from '@/features/reports/ui/ReportTable';
import { aggregateGroupDeltas, type Deltas } from '@/features/reports/lib/aggregateDeltas';
import type { CPerson } from '../engine/controlShared';
import type { RItem } from '../engine/resultsShared';

/** Содержимое ячейки: сделки (id), записи без сделки (items) и/или число (сумма). */
export interface Cell {
  ids?: number[]; items?: RItem[]; value?: number;
  /** Подсветить в списке сделок (подмножество ids) с подписью — напр. «Не прозвонены». */
  mark?: { ids: number[]; title: string };
}
export interface Col {
  id: string;
  name: string;
  type?: 'int' | 'money' | 'percent';
  /** percent: числитель и знаменатель — id колонок этой же таблицы. */
  pct?: [string, string];
}
/** Клик по цифре: строка (менеджер/отдел/филиал/итог), колонка и её ячейка. */
export interface DrillTarget { title: string; rowName: string; colName: string; cell: Cell }

function metric(c: Col): Metric {
  return {
    id: c.id, nameRu: c.name, nameShortRu: null, description: null, calcOk: true, fillOk: true,
    metricType: 'external', dataType: c.type ?? 'int', formula: null, dependencies: [], decimalPlaces: c.type === 'percent' ? 0 : 0,
    aggregationFn: c.type === 'percent' ? 'none' : 'sum', category: 'Висяки', sortOrder: 0, isCore: false, isActive: true,
    isHiddenInUi: false, isTest: false, source: 'deals', aggFn: null, aggField: null, dateField: null, filters: [], tags: [],
  } as unknown as Metric;
}

const cellValue = (c: Cell | undefined, col: Col) =>
  // Число — записи (задачи), если есть, иначе сделки; id сделок — для дрилл-дауна.
  !c ? 0 : col.type === 'money' ? (c.value ?? 0) : c.items ? c.items.length : c.ids ? c.ids.length : (c.value ?? 0);
const dc = (v: number | null) => ({ current: v, comparison: null, delta: null, deltaPct: null });
const merge = (cells: (Cell | undefined)[]): Cell => {
  const out: Cell = {};
  for (const c of cells) {
    if (!c) continue;
    if (c.ids) out.ids = [...(out.ids ?? []), ...c.ids];
    if (c.items) out.items = [...(out.items ?? []), ...c.items];
    if (c.value != null) out.value = (out.value ?? 0) + c.value;
    if (c.mark) out.mark = { title: c.mark.title, ids: [...(out.mark?.ids ?? []), ...c.mark.ids] };
  }
  return out;
};

function withPct(d: Deltas, cols: Col[]): Deltas {
  for (const c of cols) {
    if (!c.pct) continue;
    const num = d[c.pct[0]]?.current ?? 0, den = d[c.pct[1]]?.current ?? 0;
    d[c.id] = dc(den ? Math.round((num / den) * 1000) / 10 : null);
  }
  return d;
}

/**
 * Строки дерева из ячеек по менеджерам. cells(mid) — ячейки колонок менеджера. Менеджеры без единого ненулевого
 * значения не показываются. Возвращает строки, итог, индекс ячеек «строка|колонка» для дрилл-дауна и id отделов.
 */
export function buildHier(people: Record<string, CPerson>, managerIds: string[], cols: Col[], cells: (mid: string) => Record<string, Cell>) {
  const metrics = cols.map(metric);
  const index = new Map<string, Cell>();
  type Leaf = RowDeltas & { _cells: Record<string, Cell> };
  const leaves: Leaf[] = [];
  for (const mid of managerIds) {
    const p = people[mid];
    if (!p) continue;
    const cs = cells(mid);
    const deltas: Deltas = {};
    let any = false;
    for (const c of cols) {
      if (c.pct) continue;
      const v = cellValue(cs[c.id], c);
      if (v) any = true;
      deltas[c.id] = dc(v);
    }
    if (!any) continue;
    const id = `m:${mid}`;
    for (const c of cols) if (cs[c.id]) index.set(`${id}|${c.id}`, cs[c.id]);
    leaves.push({ dimensionId: id, dimensionName: p.name, teamName: p.teamName, deltas: withPct(deltas, cols), _cells: cs });
  }
  const group = (id: string, name: string, members: Leaf[], children: RowDeltas[], subtitle?: string): RowDeltas => {
    for (const c of cols) index.set(`${id}|${c.id}`, merge(members.map(m => m._cells[c.id])));
    return {
      dimensionId: id, dimensionName: name, dimensionSubtitle: subtitle, teamName: null, isGroup: true, children,
      deltas: withPct(aggregateGroupDeltas(members, metrics), cols),
    };
  };
  const branches = new Map<string, Map<string, Leaf[]>>();
  for (const l of leaves) {
    const p = people[l.dimensionId.slice(2)];
    const b = branches.get(p.branch) ?? new Map<string, Leaf[]>();
    b.set(p.teamId, [...(b.get(p.teamId) ?? []), l]);
    branches.set(p.branch, b);
  }
  const teamIds: string[] = [];
  const branchIds: string[] = [];
  const rows: RowDeltas[] = [...branches].sort((a, b) => a[0].localeCompare(b[0], 'ru')).map(([branch, teams]) => {
    const teamRows = [...teams].map(([teamId, members]) => {
      const p = people[members[0].dimensionId.slice(2)];
      const id = `t:${teamId}`;
      teamIds.push(id);
      return group(id, p.teamName, members, members.sort((a, b) => a.dimensionName.localeCompare(b.dimensionName, 'ru')), p.ropName);
    }).sort((a, b) => a.dimensionName.localeCompare(b.dimensionName, 'ru'));
    branchIds.push(`b:${branch}`);
    return group(`b:${branch}`, branch, [...teams.values()].flat(), teamRows);
  });
  for (const c of cols) index.set(`__total__|${c.id}`, merge(leaves.map(l => l._cells[c.id])));
  const totals = withPct(aggregateGroupDeltas(leaves, metrics), cols);
  return { rows, totals, metrics, index, teamIds, branchIds };
}

