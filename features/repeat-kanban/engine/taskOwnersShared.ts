// Чистая часть taskOwners.ts (без БД) — её проверяет scripts/assert-repeat-task-owners.ts.

export interface TaskDealRef { dealId: number; funnelId: number | null; contactId: number | null; companyId: number | null }

/** Ключ заказчика сделки — та же формула, что CLIENT_KEY_SQL (features/customers/engine/clientKey.ts). Клиента, потерянного
 *  синком, берём из Битрикса (fix, dealFixes.ts) — только когда в sa нет ни контакта, ни компании. */
export function clientKeyOfDeal(d: TaskDealRef, fix?: { contactId: number | null; companyId: number | null }): string | null {
  const own = !!d.contactId || !!d.companyId;
  const contact = (own ? d.contactId : fix?.contactId) || null;
  const company = (own ? d.companyId : fix?.companyId) || null;
  if (d.funnelId === 0 || d.funnelId === 2) return contact ? `c${contact}` : null;
  return company ? `k${company}` : contact ? `x${contact}` : null;
}

/** Строки снимка, которых ещё нет на доске, но по чьим сделкам есть задача людей доски. Хозяин строки остаётся настоящим. */
export function pickTaskOwnerRows<R extends { clientKey: string; memberKeys?: string[] }>(
  byMgr: Iterable<[number, R[]]>, taskKeys: ReadonlySet<string>, have: ReadonlySet<string>,
): { ownerId: number; row: R }[] {
  const out: { ownerId: number; row: R }[] = [];
  if (!taskKeys.size) return out;
  const seen = new Set(have);
  for (const [ownerId, rows] of byMgr) for (const row of rows) {
    if (seen.has(row.clientKey) || !(row.memberKeys ?? [row.clientKey]).some(k => taskKeys.has(k))) continue;
    seen.add(row.clientKey);
    out.push({ ownerId, row });
  }
  return out;
}
