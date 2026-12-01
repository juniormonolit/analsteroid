'use client';
// «Висяки по РОПам», итерация 3: каждый блок — таблица основных отчётов (ReportTable) с иерархией
// Филиал → Отдел (РОП) → Менеджер (как «По менеджерам»: отдел = department из оргструктуры, филиал = branch).
// Филиалы раскрыты, отделы свёрнуты (initialCollapsedIds). Ячейка → дрилл-даун: сделки (DealsListBody + /control/deals,
// как в отчётах) или «не-сделочные» записи (обучения, тесты, задачи) — списком в модалке.
import { useMemo } from 'react';
import { ReportTable } from '@/features/reports/ui/ReportTable';
import { useSlideClose } from '@/lib/hooks/useSlideClose';
import { PanelCloseTab } from '@/components/ui/PanelCloseTab';
import { SlideBackdrop } from '@/components/ui/SlideBackdrop';
import { DealsListBody, type Deal } from '@/features/reports/ui/DrilldownDrawer';
import type { CPerson } from '../engine/controlShared';
import { buildHier, type Cell, type Col, type DrillTarget } from './hier';

export type { Cell, Col, DrillTarget };

export function HierTable({ people, managerIds, cols, cells, onDrill, label = 'Филиал / отдел / менеджер' }: {
  people: Record<string, CPerson>; managerIds: string[]; cols: Col[];
  cells: (mid: string) => Record<string, Cell>; onDrill: (t: DrillTarget) => void; label?: string;
}) {
  const h = useMemo(() => buildHier(people, managerIds, cols, cells), [people, managerIds, cols, cells]);
  if (!h.rows.length) return <p className="text-sm text-[var(--color-text-muted)]">Пусто ✅</p>;
  return (
    <div className="scroll-x">
      <ReportTable
        rows={h.rows} totals={h.totals} metrics={h.metrics} comparisonDisplay="current" isLoading={false}
        dimensionLabel={label} initialCollapsedIds={h.teamIds} density="compact"
        onCellClick={(rowId, rowName, metricId) => {
          const cell = h.index.get(`${rowId}|${metricId}`);
          const col = cols.find(c => c.id === metricId);
          if (cell && col) onDrill({ title: `${col.name} — ${rowName}`, cell });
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

const DEAL_FIELDS = ['deal_name', 'client_name', 'manager_name', 'stage_name', 'amount', 'created_at'];

/** Список сделок справа — как дрилл-даун ТВ/отчётов (DealsListBody по явным id). */
export function DealsPanel({ title, ids, onClose }: { title: string; ids: number[]; onClose: () => void }) {
  const { closing, requestClose } = useSlideClose(onClose);
  return (
    <div className="fixed inset-0 z-[60]">
      <SlideBackdrop closing={closing} onClick={requestClose} className="z-[60]" />
      <div className={`fixed inset-y-0 right-0 z-[61] flex w-full flex-col border-l border-[var(--color-border)] bg-[var(--color-bg)] shadow-2xl sm:w-[70vw] sm:min-w-[640px] sm:max-w-[1100px] ${closing ? 'slide-panel-out-right' : 'slide-panel-in-right'}`}>
        <PanelCloseTab onClick={requestClose} />
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 py-3 sm:px-6 sm:py-4">
          <h2 className="min-w-0 flex-1 truncate text-base font-semibold text-[var(--color-text)]">{title}</h2>
          <button type="button" onClick={requestClose} className="tap-target shrink-0 rounded-lg p-2 hover:bg-[var(--color-bg-hover)] sm:hidden" aria-label="Закрыть">×</button>
        </div>
        <div className="flex-1 overflow-hidden">
          <DealsListBody fetchOverride={{ key: ['rop-control-deals', ids.join(',')], fn: () => fetchDeals(ids) }}
            dealFields={DEAL_FIELDS} showChat={false} emptyLabel="Сделок нет" />
        </div>
      </div>
    </div>
  );
}
