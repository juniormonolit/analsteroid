'use client';
// Данные «Недавних» и «Избранного» доски: GET/POST /api/kanban-marks (сервер, по пользователю — одно и то же на телефоне
// и ПК). Изменения — оптимистично (applyMark), при ошибке — перечитать. Демо (?mock=1) — в памяти вкладки + localStorage.
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { applyMark, splitMarks, type MarksBoard, type MarksOp, type MarksPost, type MarksResponse, type TaskMark } from '../engine/core';

const mockKey = (board: MarksBoard) => `kanban-marks:mock:${board}`;
function readMock(board: MarksBoard): TaskMark[] {
  try { const v = JSON.parse(localStorage.getItem(mockKey(board)) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}
function writeMock(board: MarksBoard, rows: TaskMark[]) { try { localStorage.setItem(mockKey(board), JSON.stringify(rows.slice(0, 80))); } catch { /* приватный режим */ } }

const rowsOf = (r: MarksResponse): TaskMark[] => [...r.favorites, ...r.recent];

export function useKanbanMarks(board: MarksBoard, mock = false) {
  const qc = useQueryClient();
  const key = useMemo(() => ['kanban-marks', board, mock ? 'mock' : ''] as const, [board, mock]);
  const q = useQuery<TaskMark[]>({
    queryKey: key,
    queryFn: async () => {
      if (mock) return readMock(board);
      const r = await fetch(`/api/kanban-marks?board=${board}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return rowsOf(j as MarksResponse);
    },
    staleTime: 30_000,
  });
  const mark = useCallback(async (op: MarksOp, taskId: number, title?: string | null) => {
    const p: MarksPost = { board, taskId, op, title: title ?? null };
    const before = qc.getQueryData<TaskMark[]>(key) ?? [];
    const after = applyMark(before, p, new Date().toISOString());
    qc.setQueryData(key, after);
    if (mock) { writeMock(board, after); return; }
    try {
      const r = await fetch('/api/kanban-marks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.error ?? `Ошибка ${r.status}`);
      }
    } catch (e) {
      void qc.invalidateQueries({ queryKey: key });
      if (op !== 'open') throw e;   // история — молча; звёздочка — покажет ошибку
    }
  }, [board, key, mock, qc]);
  const view = useMemo(() => splitMarks(q.data ?? []), [q.data]);
  const isFavorite = useCallback((taskId: number) => view.favorites.some(f => f.taskId === taskId), [view]);
  return { ...view, loading: q.isLoading, error: q.error instanceof Error ? q.error.message : null, mark, isFavorite };
}

/** Окно открыто на задаче — записать в «Недавние» (раз на открытие, не на каждое обновление снимка). */
export function useRecordOpened(marks: { mark: ReturnType<typeof useKanbanMarks>['mark'] }, item: { id: number; title: string } | null) {
  const last = useRef<number | null>(null);
  const m = useRef(marks.mark);
  m.current = marks.mark;
  useEffect(() => {
    if (!item) { last.current = null; return; }
    if (last.current === item.id) return;
    last.current = item.id;
    void m.current('open', item.id, item.title).catch(() => {});
  }, [item]);
}
