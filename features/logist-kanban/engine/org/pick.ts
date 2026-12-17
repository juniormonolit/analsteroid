// Исполнители для формы «Запрос логисту» (16.12): оргструктура логистики (миграция 313) + справочник людей.
// Чистый отбор — model.ts pickableLogists (тест — scripts/assert-logist-bx.ts).
import type { LogistOption } from '../requests/contract';
import { pickableLogists } from './model';
import { loadOrgCached, loadPeople } from './repo';

export async function listPickableLogists(groupId: number | null, order: 'queue' | 'heads' = 'queue'): Promise<LogistOption[]> {
  const snap = await loadOrgCached();
  if (!snap) return [];
  const people = new Map((await loadPeople()).map(p => [p.bitrix_id, { name: p.name, active: p.active }]));
  return pickableLogists(snap.org, people, groupId, order);
}
