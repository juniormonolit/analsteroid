'use client';
// Заметка к карточке Задачника (ТЗ 08.12 «единый канбан», этап 2): то же поле, что «Комментарий» у больших и повторки
// (CardNoteField), сохраняется в PUT /api/tasker/tasks/:id/note (миграция 323, tasker_task_notes). Видна на карточке
// доски всем, кто видит задачу; в Битрикс не уходит. Пишут те, кто ставит задачи (action.tasker.assign).
import { useQueryClient } from '@tanstack/react-query';
import { CardNoteField } from '@/features/big-deals-kanban/ui/CardNote';
import type { TaskerTask, TaskerTasksResponse } from '../../types';
import { TASKS_KEY } from './api';

export function TaskNote({ t, canEdit, mock }: { t: TaskerTask; canEdit: boolean; mock: boolean }) {
  const qc = useQueryClient();
  return (
    <CardNoteField card={t} canEdit={canEdit} mock={mock} saveUrl={`/api/tasker/tasks/${t.id}/note`}
      onSaved={c => qc.setQueriesData<TaskerTasksResponse>({ queryKey: [TASKS_KEY] }, d => d && { ...d, tasks: d.tasks.map(x => (x.id === c.id ? { ...x, note: c.note } : x)) })} />
  );
}
