// Исполнители для форм логистам: оргструктура логистики (миграция 313) + справочник людей.
//  • 'queue' — форма «Запрос логисту» (канбан запросов): сверху ведущие очередь (pickableLogists).
//  • 'heads' — «Задача руководителю логистики» (БЧ/повторка, 17.12): из общего logisticsPeople() (people.ts — им же
//    Задачник относит задачу во вкладку «Логистика»), руководители логистики сверху (logistsHeadsFirst).
// Тесты — scripts/assert-logist-bx.ts, scripts/assert-logist-task.ts.
import type { LogistOption } from '../requests/contract';
import { logistsHeadsFirst, pickableLogists } from './model';
import { logisticsPeople } from './people';
import { loadOrgCached, loadPeople } from './repo';

export async function listPickableLogists(groupId: number | null, order: 'queue' | 'heads' = 'queue'): Promise<LogistOption[]> {
  const people = async () => new Map((await loadPeople()).map(p => [p.bitrix_id, { name: p.name, active: p.active }]));
  if (order === 'heads') return logistsHeadsFirst(await logisticsPeople(), await people());
  const snap = await loadOrgCached();
  if (!snap) return [];
  return pickableLogists(snap.org, await people(), groupId);
}
