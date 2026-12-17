'use client';
// Общее для карточки задачи канбана больших чеков: вызов действия. BxLink/Section переехали в
// components/task-window/Section.tsx (ТЗ 08.12, этап 1) — здесь реэкспорт, чтобы не ломать импорты.
import type { BigTaskCard } from '../engine/types';

export { BxLink, Section } from '@/components/task-window/Section';

/** POST действия; ответ — свежая карточка. */
/** noop — действие уже неактуально (задача закрыта и т.п.): ничего не записано, card — свежая (engine/staleAction.ts). */
export async function postBigAction(body: Record<string, unknown>): Promise<{ card?: BigTaskCard; warnings?: string[]; noop?: string }> {
  const r = await fetch('/api/big-deals-kanban/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
  return j;
}
