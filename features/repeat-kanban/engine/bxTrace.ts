// Журнал вызовов Битрикса одного действия канбана повторных (17.12, «Сменить менеджера» у просроченной задачи — в app.log
// не было ни строки, что ушло в Битрикс). POST /api/repeat-kanban оборачивает обработку в withBxTrace, а read/writeOnce
// (createDeal.ts) и вызовы от имени сотрудника (taskReview.taskAction, постановка задачи) отмечают метод: «метод» — успех,
// «метод!» — отказ Битрикса, «метод@user» — от имени сотрудника. Только имена методов: параметров и ПДн в журнале нет.
import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage<string[]>();

export function withBxTrace<T>(fn: () => Promise<T>): { run: Promise<T>; calls: string[] } {
  const calls: string[] = [];
  return { run: store.run(calls, fn), calls };
}

export function traceBx(method: string, ok: boolean, asUser = false): void {
  const calls = store.getStore();
  if (calls && calls.length < 60) calls.push(`${method}${asUser ? '@user' : ''}${ok ? '' : '!'}`);
}
