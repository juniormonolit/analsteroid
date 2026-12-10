'use client';
// Место под блок «Поставщики и закупки» в левой колонке окна задачи-запроса логисту (владелец 10.12). Сам блок ждёт
// доступа к Базе поставщиков — пока слот ничего не рисует. Показывается только логисту (viewer.isLogist /
// isLogistLead): менеджеру поставщики и закупочные цены не нужны. Когда блок появится — рисовать его здесь, окно
// (LogistTaskDrawer) уже ставит слот после «Запроса» и передаёт задачу и смотрящего.
import type { LogistTask, LogistViewer } from '../../engine/tasks/contract';

export function SuppliersSlot({ task, viewer }: { task: LogistTask; viewer: LogistViewer | null }) {
  if (!viewer || !(viewer.isLogist || viewer.isLogistLead)) return null;
  void task;
  return null;
}
