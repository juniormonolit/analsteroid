'use client';
// Окно задачи Задачника поверх чужого экрана — по id, без ухода на /tasker (отметка «задача уже стоит» в строке
// сделки отчёта, 09.12: РОП открывает задачу, не теряя дриллдаун). То же окно, что на доске Задачника (TaskDrawer →
// DealTaskPanel); смена статуса — тем же PATCH, что у доски. Ошибку PATCH показывает само окно (catch в панели).
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTaskSeen } from '@/components/kanban/useOpenTask';
import { TaskDrawer } from '../shared/TaskDrawer';
import { patchTask, TASKS_KEY, useTaskerTaskById } from '../shared/api';

export function DealTaskOverlay({ taskId, onClose }: { taskId: number; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useTaskerTaskById(taskId, false);
  const [busy, setBusy] = useState(false);
  const task = q.data ?? null;
  const lastSeenAt = useTaskSeen(task, { url: id => `/api/tasker/tasks/${id}/seen`, initial: t => t.fresh?.since ?? null });
  if (!task) return null;
  return (
    <TaskDrawer task={task} mock={false} busy={busy} lastSeenAt={lastSeenAt} canAssign onClose={onClose}
      onStatus={async (t, status, doneNote) => {
        setBusy(true);
        try {
          await patchTask(t.id, { status, ...(doneNote ? { doneNote } : {}) });
          void qc.invalidateQueries({ queryKey: [TASKS_KEY] });
          return true;
        } finally {
          setBusy(false);
        }
      }} />
  );
}
