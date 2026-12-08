'use client';
// Данные доски повторки, которые нужны карточке, но грузятся отдельно от доски (ТЗ 08.12 «единый канбан», этап 3 —
// вынесено из RepeatKanbanPage.tsx). Один провайдер на доску, «Сегодня», окно задачи и панель у карточки клиента.
import { createContext, useContext, type ReactNode } from 'react';
import type { BigTaskNote } from '@/features/big-deals-kanban/engine/types';
import type { TaskNote } from '../../engine/taskNotes';
import type { TagDef } from '../../engine/tagColors';
import type { TaskCheckState } from '../TaskCheck';

export interface BoardExtras {
  /** Последние комментарии задач видимых карточек — грузятся отдельно от доски (идут в Битрикс). */
  notes: Record<string, TaskNote>;
  /** Комментарии задач загружены — до этого «закрыта без ответа» не показываем (не знаем). */
  notesReady: boolean;
  /** «Комментарий» РОПа к карточке задачи (окно задачи, как у больших) — по id задачи. */
  cardNotes: Record<string, BigTaskNote>;
  /** Задачи, по которым РОП только что принял решение в окне задачи, — убрать из «Ждут приёмки» сразу (ТЗ 03.12, п. 10). */
  gone: Set<number>;
  /** Словарь тегов смотрящего (базовые + личные) — для плашек на карточках. */
  tagDefs: Map<number, TagDef>;
  /** Проверки звонков по задачам (только РОПу): taskId → есть ли звонок после постановки и результат проверки. */
  checks: Record<string, TaskCheckState>;
}

const EMPTY: BoardExtras = { notes: {}, notesReady: false, cardNotes: {}, gone: new Set(), tagDefs: new Map(), checks: {} };
const Ctx = createContext<BoardExtras>(EMPTY);

export function BoardExtrasProvider({ value, children }: { value: BoardExtras; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useBoardExtras = () => useContext(Ctx);
