'use client';
// «Свои колонки» доски Задачника (ТЗ 08.12 «единый канбан», этап 2; как в «Сегодня» больших и повторки). Колонка =
// название + условия; хранится на аккаунте (users.ui_prefs.taskerColumns, PATCH /api/me/ui-prefs), не больше 5.
// Задачи доски уже на клиенте (≤ 2000, без пагинации) — условия считаются здесь же (matchColumn), сервер их не трактует.
// Форма — общая components/kanban/CustomColumns, здесь — только поля условий Задачника.
import { useCallback, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { SearchMultiSelect } from '@/components/ui/SearchMultiSelect';
import { CustomColumnModal, cleanConditions } from '@/components/kanban/CustomColumns';
import { DaysInput, Field, MoneyInput } from '@/components/kanban/FilterFields';
import { TASKER_KIND_LABELS, type TaskerMetric, type TaskerTask, type TaskerTaskKind } from '../../types';
import { BOARD_COLUMNS, BOARD_COLUMN_LABELS, boardColumn, isLongPostponed, isOverdue, type BoardColumn } from '../shared/format';
import { taskAmount } from '../shared/TaskCard';

export interface TaskerColumnFilters {
  kinds?: TaskerTaskKind[];
  statuses?: BoardColumn[];
  metrics?: string[];
  managers?: string[];
  overdue?: boolean;
  returned?: boolean;
  noReport?: boolean;
  postponed?: boolean;
  fresh?: boolean;
  withNote?: boolean;
  sumMin?: number | null;
  /** Дней с постановки ≥ N. */
  ageMin?: number | null;
}
export interface TaskerColumn { id: string; name: string; filters: TaskerColumnFilters }

const DAY = 86_400_000;

/** Подходит ли задача под условия своей колонки (все условия сразу). */
export function matchColumn(t: TaskerTask, f: TaskerColumnFilters, now = Date.now()): boolean {
  if (f.kinds?.length && !f.kinds.includes(t.kind)) return false;
  if (f.statuses?.length && !f.statuses.includes(boardColumn(t))) return false;
  if (f.metrics?.length && !f.metrics.includes(t.metricId)) return false;
  if (f.managers?.length && !f.managers.includes(String(t.manager.id))) return false;
  if (f.overdue && !isOverdue(t, now)) return false;
  if (f.returned && !t.returnedAt) return false;
  if (f.noReport && !t.noReport) return false;
  if (f.postponed && !isLongPostponed(t)) return false;
  if (f.fresh && !t.fresh?.kinds.length) return false;
  if (f.withNote && !t.note) return false;
  if (f.sumMin && (taskAmount(t) ?? 0) < f.sumMin) return false;
  if (f.ageMin && now - Date.parse(t.createdAt) < f.ageMin * DAY) return false;
  return true;
}

const PRESETS: { label: string; name: string; f: TaskerColumnFilters }[] = [
  { label: 'Сделки без движения', name: 'Сделки без движения', f: { kinds: ['deal'], statuses: ['new', 'in_progress', 'rework'], ageMin: 5 } },
  { label: 'Просроченные', name: 'Просроченные', f: { overdue: true } },
  { label: 'Крупные сделки', name: 'Крупные сделки', f: { kinds: ['deal'], sumMin: 500_000 } },
];

const PICK = 'inline-flex min-h-11 w-full min-w-0 items-center justify-start gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 text-sm text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]';
const KIND_OPTIONS = (Object.keys(TASKER_KIND_LABELS) as TaskerTaskKind[]).map(k => ({ value: k, label: TASKER_KIND_LABELS[k] }));
const STATUS_OPTIONS = BOARD_COLUMNS.map(c => ({ value: c, label: BOARD_COLUMN_LABELS[c] }));

function Check({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <label className="flex min-h-11 items-center gap-2 text-[13px]">
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} className="h-4 w-4" />{children}
    </label>
  );
}

const PREFS_KEY = ['me-ui-prefs', 'taskerColumns'];
const mockStore: { cols: TaskerColumn[] } = { cols: [{ id: 'mock-1', name: 'Сделки без движения', filters: { kinds: ['deal'], statuses: ['new', 'in_progress', 'rework'], ageMin: 3 } }] };

/** Свои колонки пользователя + сохранение. В моке — в памяти страницы. */
export function useTaskerColumns(mock: boolean) {
  const qc = useQueryClient();
  const q = useQuery<TaskerColumn[]>({
    queryKey: [...PREFS_KEY, mock],
    queryFn: async () => {
      if (mock) return mockStore.cols;
      const r = await fetch('/api/me/ui-prefs');
      const j = await r.json().catch(() => ({}));
      const v = (j?.prefs?.taskerColumns ?? []) as TaskerColumn[];
      return Array.isArray(v) ? v : [];
    },
    staleTime: 5 * 60_000,
  });
  const write = useCallback(async (cols: TaskerColumn[]) => {
    if (mock) { mockStore.cols = cols; await qc.invalidateQueries({ queryKey: PREFS_KEY }); return; }
    const r = await fetch('/api/me/ui-prefs', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ taskerColumns: cols.length ? cols : null }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
    qc.setQueryData([...PREFS_KEY, mock], cols);
  }, [mock, qc]);
  const cols = q.data ?? [];
  const save = (c: { id?: string; name: string; filters: TaskerColumnFilters }) => write(c.id
    ? cols.map(x => (x.id === c.id ? { id: c.id, name: c.name, filters: c.filters } : x))
    : [...cols, { id: Math.random().toString(36).slice(2, 10), name: c.name, filters: c.filters }]);
  const remove = (id: string) => write(cols.filter(x => x.id !== id));
  return { cols, save, remove, loaded: q.isSuccess };
}

/** Менеджеры для поля — из задач доски, копятся за сессию страницы (как в общем фильтре). */
function useManagerOptions(tasks: TaskerTask[]) {
  const [m, setM] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    setM(prev => {
      let changed = false;
      const n = new Map(prev);
      for (const t of tasks) if (!n.has(String(t.manager.id))) { n.set(String(t.manager.id), t.manager.name); changed = true; }
      return changed ? n : prev;
    });
  }, [tasks]);
  return [...m].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, 'ru'));
}

export function TaskerColumnModal({ initial, tasks, metrics, onSave, onDelete, onClose }: {
  initial: TaskerColumn | null;
  tasks: TaskerTask[];
  metrics: TaskerMetric[];
  onSave: (c: { id?: string; name: string; filters: TaskerColumnFilters }) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onClose: () => void;
}) {
  const managers = useManagerOptions(tasks);
  const metricOptions = [...metrics].sort((a, b) => a.sortOrder - b.sortOrder).map(m => ({ value: m.id, label: m.label }));
  return (
    <CustomColumnModal<TaskerColumnFilters>
      title={initial ? `Своя колонка · ${initial.name}` : 'Новая колонка на доске'}
      initial={initial ? { name: initial.name, filters: initial.filters } : null}
      presets={PRESETS} clean={cleanConditions} namePlaceholder="Сделки без движения"
      onSave={d => onSave({ id: initial?.id, name: d.name, filters: d.filters })}
      onDelete={initial ? () => onDelete(initial.id) : undefined}
      onClose={onClose}
      note={(f, empty) => (
        <p className="text-xs text-[var(--color-text-muted)]">
          {empty ? 'Задайте хотя бы одно условие.' : `Подходит сейчас: ${tasks.filter(t => matchColumn(t, f)).length} — с учётом фильтров и поиска доски.`}
        </p>
      )}
      fields={(f, set) => (
        <>
          <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
            <Field label="Тип задачи">
              <SearchMultiSelect ariaLabel="Тип задачи" allLabel="Любой" unitLabel="типов" options={KIND_OPTIONS}
                value={f.kinds ?? []} onChange={v => set({ kinds: v as TaskerTaskKind[] })} className={PICK} />
            </Field>
            <Field label="Статус">
              <SearchMultiSelect ariaLabel="Статус" allLabel="Любой" unitLabel="статусов" options={STATUS_OPTIONS}
                value={f.statuses ?? []} onChange={v => set({ statuses: v as BoardColumn[] })} className={PICK} />
            </Field>
            <Field label="Тема">
              <SearchMultiSelect ariaLabel="Тема" allLabel="Любая" unitLabel="тем" searchPlaceholder="Поиск темы" options={metricOptions}
                value={f.metrics ?? []} onChange={v => set({ metrics: v })} className={PICK} />
            </Field>
            <Field label="Менеджер">
              <SearchMultiSelect ariaLabel="Менеджер" allLabel="Любой" unitLabel="менеджеров" searchPlaceholder="Поиск менеджера" options={managers}
                value={f.managers ?? []} onChange={v => set({ managers: v })} className={PICK} />
            </Field>
            <Field label="Сумма сделки от, ₽">
              <MoneyInput value={f.sumMin} onChange={v => set({ sumMin: v })} placeholder="не важно" label="Сумма сделки от" />
            </Field>
            <Field label="Висит дней ≥">
              <DaysInput value={f.ageMin} onChange={v => set({ ageMin: v })} label="Дней с постановки не меньше" />
            </Field>
          </div>
          <div className="grid min-w-0 grid-cols-1 sm:grid-cols-2">
            <Check checked={!!f.overdue} onChange={v => set({ overdue: v })}>Просрочена</Check>
            <Check checked={!!f.returned} onChange={v => set({ returned: v })}>Вернули на доработку</Check>
            <Check checked={!!f.postponed} onChange={v => set({ postponed: v })}>Срок долго переносили</Check>
            <Check checked={!!f.noReport} onChange={v => set({ noReport: v })}>Закрыта без отчёта</Check>
            <Check checked={!!f.fresh} onChange={v => set({ fresh: v })}>Есть новое</Check>
            <Check checked={!!f.withNote} onChange={v => set({ withNote: v })}>С заметкой</Check>
          </div>
        </>
      )} />
  );
}

/** Подпись условий колонки для подсказки в шапке. */
export function describeColumn(f: TaskerColumnFilters, metrics: TaskerMetric[]): string {
  const parts: string[] = [];
  if (f.kinds?.length) parts.push(f.kinds.map(k => TASKER_KIND_LABELS[k]).join(', '));
  if (f.statuses?.length) parts.push(f.statuses.map(s => BOARD_COLUMN_LABELS[s]).join(', '));
  if (f.metrics?.length) parts.push(f.metrics.map(id => metrics.find(m => m.id === id)?.label ?? id).join(', '));
  if (f.managers?.length) parts.push(`менеджеров: ${f.managers.length}`);
  if (f.sumMin) parts.push(`от ${Math.round(f.sumMin / 1000)} тыс. ₽`);
  if (f.ageMin) parts.push(`висит ≥ ${f.ageMin} дн.`);
  if (f.overdue) parts.push('просрочена');
  if (f.returned) parts.push('на доработке');
  if (f.postponed) parts.push('срок переносили');
  if (f.noReport) parts.push('без отчёта');
  if (f.fresh) parts.push('есть новое');
  if (f.withNote) parts.push('с заметкой');
  return parts.join(' · ');
}
