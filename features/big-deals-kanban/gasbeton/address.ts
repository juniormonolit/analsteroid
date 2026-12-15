// «Большой чек по газобетону», шаг 1 → 2: менеджер закрыл задачу «Укажите адрес объекта» с адресом (patch.ts) —
// пишем адрес в отметку и сразу будим фоновую задачу (она поставит задачу отделу «Газобетон»; не успела — следующий тик).
import { systemDb } from '@/lib/db/clients';
import { bigTaskIdOfAddressMarker } from './rules';

export async function recordObjectAddress(marker: string, address: string, who: string): Promise<void> {
  const bigTaskId = bigTaskIdOfAddressMarker(marker);
  if (!bigTaskId) return;
  const r = await systemDb().query(
    `UPDATE big_gasbeton_marks SET address = $2, address_at = now(), address_by = $3
      WHERE big_task_id = $1 AND scheme = 'v2' AND address IS NULL`, [bigTaskId, address, who]);
  if (!r.rowCount) return;
  void import('./job').then(m => m.bigGasbetonTick())
    .then(res => { if (res && (res.created || res.errors.length)) console.log(`[bigGasbeton] после адреса: задач отделу ${res.created}${res.errors.length ? `, ошибки: ${res.errors.join(' | ')}` : ''}`); })
    .catch(e => console.warn('[bigGasbeton] после адреса:', e instanceof Error ? e.message : e));
}
