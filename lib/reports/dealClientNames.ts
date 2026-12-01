// Колонка «Заказчик» в списке сделок дрилл-дауна (идея Смекалова 28.09: «показывать имя клиента
// на уровне дрилл-дауна в любом показателе, связанном с повторными продажами»). Имя — из кэша
// client_names (system DB, без похода в Битрикс на каждый дрилл): компания сделки, иначе контакт.
// Промах кэша — пусто, не ошибка (кэш доливают карточка клиента и списки заказчиков).
import { getCachedClientNames } from '@/lib/bitrix/clientNames';

interface DealClientRef { contact_id?: string | number | null; company_id?: string | number | null }

const id = (v: string | number | null | undefined) => (v === null || v === undefined || Number(v) === 0 ? null : String(v));

export async function dealClientNames<T extends DealClientRef>(rows: T[]): Promise<(T & { client_name: string | null })[]> {
  const keys = new Set<string>();
  for (const r of rows) {
    const k = id(r.company_id), c = id(r.contact_id);
    if (k) keys.add(`k${k}`);
    if (c) { keys.add(`c${c}`); keys.add(`x${c}`); }
  }
  const names = keys.size ? await getCachedClientNames([...keys]) : new Map<string, string | null>();
  return rows.map(r => {
    const k = id(r.company_id), c = id(r.contact_id);
    const name = (k && names.get(`k${k}`)) || (c && (names.get(`c${c}`) || names.get(`x${c}`))) || null;
    return { ...r, client_name: name };
  });
}
