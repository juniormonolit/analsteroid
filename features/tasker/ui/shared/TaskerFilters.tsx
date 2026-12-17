'use client';
// Общий фильтр трёх видов: РОП (списком на доске, TaskerRopSelect) · исполнитель вкладки (TaskerExecutorSelect) ·
// тема (метрика) · мои/наблюдаю. Только SearchSelect (CLAUDE.md, правило 14).
// Исполнитель вкладки (17.12, «хочу выбрать логиста»): в каждой вкладке свой — «Менеджеры» → менеджер (?manager=, как
// раньше в «Фильтрах», сервер), «РОПы» → РОП (?ropExec=), «Логистика» → логист (?logist=; список — оргструктура
// логистов, руководители логистики первыми, как в форме «Задача руководителю логистики»). РОПы/логисты — на клиенте.
// С этапа 2 «единого канбана» — поля внутри общей кнопки «Фильтры» (components/kanban/KanbanPage).
// Списки людей собираются из пришедших задач и копятся за сессию страницы: иначе после выбора
// менеджера в списке остался бы он один.
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Field } from '@/components/kanban/FilterFields';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import type { LogistsResponse } from '@/features/logist-kanban/engine/requests/contract';
import { TASKER_METRIC_GROUP_LABELS, type TaskerGroup, type TaskerMetric, type TaskerPerson, type TaskerTask, type TaskerTasksResponse } from '../../types';
import { groupPersonId } from '../../executorGroup';
import { MOCK_LOGISTS } from './mock';
import type { TaskerFilterState } from './api';

const MINE_OPTIONS: SearchSelectOption[] = [
  { value: 'created', label: 'Я поставил' },
  { value: 'watch', label: 'Я наблюдаю' },
];

/** Человек задачи в её вкладке (groupPersonId) — по нему фильтр исполнителя вкладки. */
export const taskGroupPerson = (t: TaskerTask, group: TaskerGroup): string =>
  groupPersonId({ kind: t.kind, managerId: String(t.manager.id), executorId: t.executorBitrixId ?? (t.assignee ? String(t.assignee.id) : null) }, group);

/** РОП на задаче вкладки «РОПы» (с именем). */
function ropPerson(t: TaskerTask): TaskerPerson {
  const id = taskGroupPerson(t, 'rops');
  return [t.manager, t.assignee, t.rop].find(p => p && String(p.id) === id) ?? { id: Number(id), name: `№ ${id}` };
}

function usePeople(data: TaskerTasksResponse | undefined) {
  const [seen, setSeen] = useState<{ rops: Map<number, string>; managers: Map<number, string>; ropExecs: Map<number, string> }>(() => ({ rops: new Map(), managers: new Map(), ropExecs: new Map() }));
  useEffect(() => {
    if (!data) return;
    setSeen(prev => {
      let changed = false;
      const rops = new Map(prev.rops), managers = new Map(prev.managers), ropExecs = new Map(prev.ropExecs);
      const add = (m: Map<number, string>, p: TaskerPerson | null) => { if (p && !m.has(p.id)) { m.set(p.id, p.name); changed = true; } };
      for (const t of data.tasks) { add(managers, t.manager); add(rops, t.rop); if ((t.group ?? 'managers') === 'rops') add(ropExecs, ropPerson(t)); }
      for (const s of data.sessions) { add(rops, s.rop); for (const m of s.managers) add(managers, m); }
      for (const e of data.trainings) add(managers, e.manager);
      return changed ? { rops, managers, ropExecs } : prev;
    });
  }, [data]);
  return seen;
}

const toOptions = (m: Map<number, string>, selected: string): SearchSelectOption[] => {
  const opts = [...m].map(([id, name]) => ({ value: String(id), label: name })).sort((a, b) => a.label.localeCompare(b.label, 'ru'));
  if (selected && !m.has(Number(selected))) opts.unshift({ value: selected, label: `№ ${selected}` });
  return opts;
};

/** Сколько условий фильтра в поповере «Фильтры» включено (для «Фильтры · N»); РОП и исполнитель вкладки — списками на доске. */
export const taskerFilterCount = (f: TaskerFilterState) => [f.metric, f.mine].filter(Boolean).length;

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
export function TaskerFilterFields({ f, metrics }: { f: TaskerFilterState; metrics: TaskerMetric[] }) {
  const metricOptions = useMemo(
    () => [...metrics].sort((a, b) => a.sortOrder - b.sortOrder).map(m => ({ value: m.id, label: m.active === false ? `${m.label} (архив)` : m.label, hint: TASKER_METRIC_GROUP_LABELS[m.group] })),
    [metrics],
  );
  const cls = 'w-full min-w-0 max-w-full';
  return (
    <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2" role="group" aria-label="Фильтр задач">
      <Field label="Тема"><SearchSelect ariaLabel="Тема" value={f.metric} onChange={f.setMetric} allLabel="Все темы" options={metricOptions} searchPlaceholder="Поиск темы" className={cls} /></Field>
      <Field label="Чьи задачи"><SearchSelect ariaLabel="Чьи задачи" value={f.mine} onChange={v => f.setMine(v as TaskerFilterState['mine'])} allLabel="Все задачи" options={MINE_OPTIONS} className={cls} /></Field>
    </div>
  );
}

const LOGIST_ROLE_HINT = { head: 'руководитель логистики', lead: 'руководитель логистов', logist: 'логист' } as const;

/** Логисты для фильтра «Логистика»: logisticsPeople() через тот же GET, что у формы «Задача руководителю логистики»
 *  (руководители логистики первыми — logistsHeadsFirst; тот же ключ кэша). */
function useLogists(enabled: boolean, mock: boolean) {
  return useQuery<LogistsResponse>({
    queryKey: ['logist-pickable', 'heads', mock], enabled, staleTime: 5 * 60_000,
    queryFn: async () => {
      if (mock) return MOCK_LOGISTS;
      const r = await fetch('/api/logist-kanban/logists?order=heads');
      if (!r.ok) throw new Error(`ошибка ${r.status}`);
      return r.json() as Promise<LogistsResponse>;
    },
  });
}

export interface ExecutorFilter { value: string; onChange: (v: string) => void }

/**
 * Исполнитель вкладки — списком на доске рядом с поиском (на телефоне — в панели «Фильтры»). В каждой вкладке свой:
 * менеджеры / РОПы / логисты. Значение не из списка (ссылка коллеги) — «№ id», чтобы его было видно и можно было снять.
 */
export function TaskerExecutorSelect({ group, exec, data, mock }: { group: TaskerGroup; exec: ExecutorFilter; data: TaskerTasksResponse | undefined; mock: boolean }) {
  const people = usePeople(data);
  const logists = useLogists(group === 'logistics', mock);
  const options = useMemo<SearchSelectOption[]>(() => {
    if (group === 'managers') return toOptions(people.managers, exec.value);
    if (group === 'rops') return toOptions(people.ropExecs, exec.value);
    const opts: SearchSelectOption[] = (logists.data?.logists ?? []).map(l => ({ value: l.bitrixId, label: l.name, hint: LOGIST_ROLE_HINT[l.role] }));
    if (exec.value && !opts.some(o => o.value === exec.value)) opts.unshift({ value: exec.value, label: logists.isLoading ? 'Загрузка…' : `№ ${exec.value}` });
    return opts;
  }, [group, people.managers, people.ropExecs, logists.data, logists.isLoading, exec.value]);
  const cfg = {
    managers: { aria: 'Менеджер', all: 'Все менеджеры', search: 'Поиск менеджера' },
    rops: { aria: 'РОП', all: 'Все РОПы', search: 'Поиск РОПа' },
    logistics: { aria: 'Логист', all: 'Все логисты', search: 'Поиск логиста' },
  }[group];
  // Подпись — только в телефонной панели «Фильтры» (рядом с «Тема»/«Чьи задачи»); в ряду sm+ хватает «Все логисты».
  return (
    <div className="flex min-w-0 flex-col gap-1 sm:contents">
      <span className="text-xs font-medium text-[var(--color-text-muted)] sm:hidden">{cfg.aria}</span>
      <SearchSelect ariaLabel={cfg.aria} value={exec.value} onChange={exec.onChange} allLabel={cfg.all} options={options} searchable
        searchPlaceholder={cfg.search} className="w-full min-w-0 max-w-full sm:w-auto sm:max-w-[240px]" />
    </div>
  );
}

/**
 * Постановщик (встреча 17.12: «можно ещё здесь постановщика, чтобы не бегать не искать, кому я вообще ставил»): рядом с
 * исполнителем вкладки, ?creator=. Варианты — постановщики задач, загруженных во вкладке (выбранный остаётся в списке:
 * фильтр на клиенте, выдачу не сужает). На телефоне — в панели «Фильтры», с подписью.
 */
export function TaskerCreatorSelect({ tasks, value, onChange }: { tasks: TaskerTask[] | undefined; value: string; onChange: (v: string) => void }) {
  const options = useMemo(() => {
    const m = new Map<number, string>();
    for (const t of tasks ?? []) if (!m.has(t.creator.id)) m.set(t.creator.id, t.creator.name);
    return toOptions(m, value);
  }, [tasks, value]);
  return (
    <div className="flex min-w-0 flex-col gap-1 sm:contents">
      <span className="text-xs font-medium text-[var(--color-text-muted)] sm:hidden">Постановщик</span>
      <SearchSelect ariaLabel="Постановщик" value={value} onChange={onChange} allLabel="Все постановщики" options={options} searchable
        searchPlaceholder="Поиск постановщика" className="w-full min-w-0 max-w-full sm:w-auto sm:max-w-[240px]" />
    </div>
  );
}
