'use client';
// «Висяки по РОПам», итерация 3: каждый блок — таблица основных отчётов (ReportTable) с иерархией
// Филиал → Отдел (РОП) → Менеджер (как «По менеджерам»: отдел = department из оргструктуры, филиал = branch).
// При открытии всё свёрнуто до филиалов (встреча владельца 17.12: «сразу давал свёрнутые»); раскрытый филиал
// показывает отделы свёрнутыми — менеджеры по клику на отдел (initialCollapsedIds = филиалы + отделы). Ячейка → дрилл-даун: сделки (DealsListBody + /control/deals,
// как в отчётах) или «не-сделочные» записи (обучения, тесты, задачи) — списком в модалке.
import { useMemo } from 'react';
import { ReportTable } from '@/features/reports/ui/ReportTable';
import { ExplicitDealsDrawer, type Deal } from '@/features/reports/ui/DrilldownDrawer';
import type { CPerson } from '../engine/controlShared';
import { buildHier, type Cell, type Col, type DrillTarget } from './hier';

export type { Cell, Col, DrillTarget };

export function HierTable({ people, managerIds, cols, cells, onDrill, label = 'Филиал / отдел / менеджер' }: {
  people: Record<string, CPerson>; managerIds: string[]; cols: Col[];
  cells: (mid: string) => Record<string, Cell>; onDrill: (t: DrillTarget) => void; label?: string;
}) {
  const h = useMemo(() => buildHier(people, managerIds, cols, cells), [people, managerIds, cols, cells]);
  const collapsedIds = useMemo(() => [...h.branchIds, ...h.teamIds], [h]);
  if (!h.rows.length) return <p className="text-sm text-[var(--color-text-muted)]">Пусто ✅</p>;
  return (
    <div className="scroll-x">
      <ReportTable
        rows={h.rows} totals={h.totals} metrics={h.metrics} comparisonDisplay="current" isLoading={false}
        dimensionLabel={label} initialCollapsedIds={collapsedIds} density="compact"
        onCellClick={(rowId, rowName, metricId) => {
          const cell = h.index.get(`${rowId}|${metricId}`);
          const col = cols.find(c => c.id === metricId);
          if (cell && col) onDrill({ title: `${col.name} — ${rowName}`, rowName, colName: col.name, cell });
        }}
      />
    </div>
  );
}

async function fetchDeals(ids: number[]): Promise<{ deals: Deal[]; total_count: number; total_amount: number }> {
  const r = await fetch('/api/rop-kanban/control/deals', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids }),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || j?.error) throw new Error(j?.error ?? `HTTP ${r.status}`);
  return j;
}

/** Дрилл-даун сделок (менеджер сделки — второй строкой под названием, владелец 17.12) — та же панель, что в основных отчётах (ExplicitDealsDrawer: ~90% ширины, на мобиле весь
 *  экран, карточка сделки по клику), по явным id ячейки. Колонки сделки — как по умолчанию в отчётах. */
export function DealsPanel({ name, metricName, ids, mark, onClose }: {
  name: string; metricName?: string; ids: number[]; mark?: { ids: number[]; title: string }; onClose: () => void;
}) {
  const markSet = useMemo(() => (mark?.ids.length ? new Set(mark.ids) : null), [mark]);
  return (
    <ExplicitDealsDrawer name={name} metricName={metricName}
      subtitle={`«Висяк монитор» · все сделки ячейки${markSet && mark ? ` · красным — ${mark.title.toLowerCase()} (${markSet.size})` : ''}`}
      mark={markSet && mark ? { ids: markSet, title: mark.title } : undefined}
      fetchKey={['rop-control-deals', ids.join(',')]} fetchDeals={() => fetchDeals(ids)} onClose={onClose} emptyLabel="Сделок нет"
      managerUnderName />
  );
}
