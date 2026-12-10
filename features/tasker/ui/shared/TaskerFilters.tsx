'use client';
// Общий фильтр трёх видов: РОП (списком на доске, TaskerRopSelect) · менеджер · тема (метрика) · мои/наблюдаю. Только SearchSelect (CLAUDE.md, правило 14).
// С этапа 2 «единого канбана» — поля внутри общей кнопки «Фильтры» (components/kanban/KanbanPage).
// Списки людей собираются из пришедших задач и копятся за сессию страницы: иначе после выбора
// менеджера в списке остался бы он один.
import { useEffect, useMemo, useState } from 'react';
import { Field } from '@/components/kanban/FilterFields';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { TASKER_METRIC_GROUP_LABELS, type TaskerMetric, type TaskerPerson, type TaskerTasksResponse } from '../../types';
import type { TaskerFilterState } from './api';

const MINE_OPTIONS: SearchSelectOption[] = [
  { value: 'created', label: 'Я поставил' },
  { value: 'watch', label: 'Я наблюдаю' },
];

function usePeople(data: TaskerTasksResponse | undefined) {
  const [seen, setSeen] = useState<{ rops: Map<number, string>; managers: Map<number, string> }>(() => ({ rops: new Map(), managers: new Map() }));
  useEffect(() => {
    if (!data) return;
    setSeen(prev => {
      let changed = false;
      const rops = new Map(prev.rops), managers = new Map(prev.managers);
      const add = (m: Map<number, string>, p: TaskerPerson | null) => { if (p && !m.has(p.id)) { m.set(p.id, p.name); changed = true; } };
      for (const t of data.tasks) { add(managers, t.manager); add(rops, t.rop); }
      for (const s of data.sessions) { add(rops, s.rop); for (const m of s.managers) add(managers, m); }
      for (const e of data.trainings) add(managers, e.manager);
      return changed ? { rops, managers } : prev;
    });
  }, [data]);
  return seen;
}

const toOptions = (m: Map<number, string>, selected: string): SearchSelectOption[] => {
  const opts = [...m].map(([id, name]) => ({ value: String(id), label: name })).sort((a, b) => a.label.localeCompare(b.label, 'ru'));
  if (selected && !m.has(Number(selected))) opts.unshift({ value: selected, label: `№ ${selected}` });
  return opts;
};

/** Сколько условий фильтра в поповере «Фильтры» включено (для «Фильтры · N»); РОП — отдельным списком на доске. */
export const taskerFilterCount = (f: TaskerFilterState) => [f.manager, f.metric, f.mine].filter(Boolean).length;

/**
 * Список РОПов прямо на доске, не в «Фильтрах» (собрание 10.12, Осипов: «был выпадающий список с ропами, надо вернуть»):
 * задачи команды РОПа (сервер: tasker_tasks.rop_bitrix_id). Один РОП в выдаче (РОП смотрит своё) — не показываем.
 */
export function TaskerRopSelect({ f, data }: { f: TaskerFilterState; data: TaskerTasksResponse | undefined }) {
  const people = usePeople(data);
  const ropOptions = useMemo(() => toOptions(people.rops, f.rop), [people.rops, f.rop]);
  if (ropOptions.length < 2 && !f.rop) return null;
  return (
    <SearchSelect ariaLabel="РОП" value={f.rop} onChange={f.setRop} allLabel="Все РОПы" options={ropOptions} searchable
      searchPlaceholder="Поиск РОПа" className="w-full min-w-0 max-w-full sm:w-auto sm:max-w-[240px]" />
  );
}

/** Поля фильтра — в поповер «Фильтры» (sm+) и в раскрывающуюся панель на телефоне (общий KanbanPage, ТЗ 08.12, этап 2). */
export function TaskerFilterFields({ f, data, metrics }: { f: TaskerFilterState; data: TaskerTasksResponse | undefined; metrics: TaskerMetric[] }) {
  const people = usePeople(data);
  const managerOptions = useMemo(() => toOptions(people.managers, f.manager), [people.managers, f.manager]);
  const metricOptions = useMemo(
    () => [...metrics].sort((a, b) => a.sortOrder - b.sortOrder).map(m => ({ value: m.id, label: m.active === false ? `${m.label} (архив)` : m.label, hint: TASKER_METRIC_GROUP_LABELS[m.group] })),
    [metrics],
  );
  const cls = 'w-full min-w-0 max-w-full';
  return (
    <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2" role="group" aria-label="Фильтр задач">
      <Field label="Менеджер">
        <SearchSelect ariaLabel="Менеджер" value={f.manager} onChange={f.setManager} allLabel="Все менеджеры" options={managerOptions}
          searchable searchPlaceholder="Поиск менеджера" className={cls} />
      </Field>
      <Field label="Тема"><SearchSelect ariaLabel="Тема" value={f.metric} onChange={f.setMetric} allLabel="Все темы" options={metricOptions} searchPlaceholder="Поиск темы" className={cls} /></Field>
      <Field label="Чьи задачи"><SearchSelect ariaLabel="Чьи задачи" value={f.mine} onChange={v => f.setMine(v as TaskerFilterState['mine'])} allLabel="Все задачи" options={MINE_OPTIONS} className={cls} /></Field>
    </div>
  );
}
