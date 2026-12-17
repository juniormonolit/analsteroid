// Наборы людей для вкладок Задачника (собрание 17.12): логистика — оргструктура логистов (logisticsPeople), РОПы и
// директора отделов продаж — sa.org_resolved_hierarchy с ручными назначениями «Контроля звонков»
// (getAllRopAndDirectorIds — тот же источник, что у бота «Контроль звонков»). Кэш 5 мин. Сбой источника — пустой
// набор (задачи уходят в «Менеджеры», доска не падает), с предупреждением в лог.
import 'server-only';
import { logisticsPeople } from '@/features/logist-kanban/engine/org/people';
import { getAllRopAndDirectorIds } from '@/lib/org/callControlScope';
import type { GroupSets } from '../executorGroup';

const TTL_MS = 5 * 60_000;
let cache: { at: number; p: Promise<GroupSets> } | null = null;

export function loadGroupSets(): Promise<GroupSets> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.p;
  const p = Promise.all([
    logisticsPeople().then(m => new Set(m.keys())).catch(e => { console.warn('[tasker] вкладки: оргструктура логистов:', e instanceof Error ? e.message : e); return new Set<string>(); }),
    getAllRopAndDirectorIds().then(r => new Set([...r.ropIds, ...r.directorIds])).catch(e => { console.warn('[tasker] вкладки: РОПы/директора:', e instanceof Error ? e.message : e); return new Set<string>(); }),
  ]).then(([logistics, rops]) => ({ logistics, rops }));
  cache = { at: Date.now(), p };
  return p;
}
