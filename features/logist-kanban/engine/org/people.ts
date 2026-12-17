// Кто в логистике: логисты, руководители логистов и руководитель логистики — по оргструктуре логистов (миграция 313:
// посев из Битрикса + ручные правки, исключённые целиком — не в счёт). Одна функция для всех мест, которым надо
// отличить логиста от продавца: вкладка «Логистика» Задачника, форма «Задача руководителю логистики» (БЧ/повторка).
import { loadOrgCached } from './repo';
import type { OrgRole } from './model';

/** bitrix id → роли в логистике. Пусто — оргструктуры нет (миграция 313 не накатана) или в ней никого. */
export async function logisticsPeople(): Promise<Map<string, OrgRole[]>> {
  const snap = await loadOrgCached();
  const out = new Map<string, OrgRole[]>();
  if (!snap) return out;
  for (const [id, roles] of snap.org.roles) {
    if (!snap.org.excluded.has(id) && roles.size) out.set(id, [...roles]);
  }
  return out;
}

/** Логист или руководитель логистики (любая роль в оргструктуре логистов). */
export async function isLogisticsPerson(bitrixId: string | number | null | undefined): Promise<boolean> {
  if (bitrixId == null || bitrixId === '') return false;
  return (await logisticsPeople()).has(String(bitrixId));
}
