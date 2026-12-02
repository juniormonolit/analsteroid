'use client';
// Корень раздела /rop-kanban: «Доска» (пилот, section.rop_kanban_pilot) и «Висяки» (section.rop_stale — директора/владелец).
// Кому доступна одна вкладка — показываем её без переключателя. URL: ?view=stale.
import { enumParam, useUrlState } from '@/lib/hooks/useUrlState';
import { Seg } from '@/features/reports/ui/FiltersMenu';
import { RopKanbanPage } from './RopKanbanPage';
import { ControlView } from './ControlView';

type View = 'board' | 'stale';

export function RopKanbanRoot({ canBoard, canStale, canSettings }: { canBoard: boolean; canStale: boolean; canSettings: boolean }) {
  const fallback: View = canBoard ? 'board' : 'stale';
  const [raw, setView] = useUrlState<View>('view', { ...enumParam<View>(['board', 'stale'], fallback), mode: 'push' });
  const view: View = raw === 'stale' && canStale ? 'stale' : canBoard ? 'board' : 'stale';

  const switcher = canBoard && canStale ? (
    <div className="mt-2 max-w-xs" role="tablist" aria-label="Раздел">
      <Seg tall options={['board', 'stale'] as View[]} labels={{ board: 'Доска', stale: 'Висяк монитор' }} value={view} onChange={setView} />
    </div>
  ) : null;

  return view === 'stale'
    ? <ControlView headerExtra={switcher} canSettings={canSettings} />
    : <RopKanbanPage headerExtra={switcher} />;
}
