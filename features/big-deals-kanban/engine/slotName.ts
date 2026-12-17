// Имя «слота» вместо человека (16.12, окно задачи 168924: исполнитель «manager2919»). В Битриксе часть учёток —
// слоты менеджеров: NAME = «manager2919», фамилии нет; человеческое имя есть только в оргструктуре продаж
// (sa.org_resolved_hierarchy / справочник сотрудников). Тот же приём — у списка сотрудников (people.ts, 30.11).
// Чистая — тест scripts/assert-big-window-fresh.ts.

export const isSlotName = (name: string | null | undefined) => /^manager\d+$/i.test(String(name ?? '').trim());
const isHuman = (name: string | null | undefined) => {
  const n = String(name ?? '').trim();
  return !!n && !isSlotName(n) && !/^User \d+$/i.test(n) && !/^#\d+$/.test(n);
};

/** Что показывать: имя из Битрикса, а если это слот — человеческое из оргструктуры (нет — то, что есть). */
export function displayName(bxName: string | null | undefined, orgName: string | null | undefined): string | null {
  const b = String(bxName ?? '').trim();
  if (isSlotName(b) && isHuman(orgName)) return String(orgName).trim();
  return b || (isHuman(orgName) ? String(orgName).trim() : null);
}
