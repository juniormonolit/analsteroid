'use client';
// Корень раздела /rop-kanban: «Доска» (пилот, section.rop_kanban_pilot) и «Висяки» (section.rop_stale — директора/владелец).
// Кому доступна одна вкладка — показываем её без переключателя. URL: ?view=stale.
import { enumParam, useUrlState } from '@/lib/hooks/useUrlState';
import { RopKanbanPage } from './RopKanbanPage';
import { ControlView } from './ControlView';

type View = 'board' | 'stale';

export function RopKanbanRoot({ canBoard, canStale, canSettings }: { canBoard: boolean; canStale: boolean; canSettings: boolean }) {
  const fallback: View = canBoard ? 'board' : 'stale';
  const [raw, setView] = useUrlState<View>('view', { ...enumParam<View>(['board', 'stale'], fallback), mode: 'push' });
  const view: View = raw === 'stale' && canStale ? 'stale' : canBoard ? 'board' : 'stale';

  const switcher = canBoard && canStale ? (
    <div className="mt-2 flex flex-wrap gap-2" role="tablist" aria-label="Раздел">
      {([['board', 'Доска'], ['stale', 'Висяки']] as const).map(([k, label]) => (
        <button key={k} type="button" role="tab" aria-selected={view === k} onClick={() => setView(k)}
          className={`min-h-11 rounded-lg px-4 text-sm ${view === k ? 'bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'bg-[var(--color-bg-surface)] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`}>
          {label}
        </button>
      ))}
    </div>
  ) : null;

  return view === 'stale'
    ? <ControlView headerExtra={switcher} canSettings={canSettings} />
    : <RopKanbanPage headerExtra={switcher} />;
}
