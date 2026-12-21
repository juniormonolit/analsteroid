// Настройки блока «Поставщики и закупки»: стоимость заезда к поставщику (правка владельца 21.12: «каждый заезд к новому
// поставщику — +5000 к чеку закупки… вынеси это в настройки для админа»). Хранилище — та же logist_request_settings
// (миграция 267, key/value jsonb), отдельный ключ 'suppliers': миграция не нужна, гранты у таблицы уже есть.
// Строки нет — значение по умолчанию из кода (DEFAULT_TRIP_COST).
import type { Pool } from 'pg';
import type { SessionUser } from '@/lib/auth/session';
import { DEFAULT_TRIP_COST } from './basket';

export interface SupplierSettings { tripCost: number }

const KEY = 'suppliers';
export const TRIP_COST_MAX = 1_000_000;

/** Менять — только админ: супер-админ или роль «Администратор» (владелец 21.12: «для админа (меня)»). */
export function canEditSupplierSettings(s: SessionUser | null): boolean {
  // Владелец 21.12: «вынеси в настройки для админа (меня)» — только суперадмин; роль «Администратор» носят не только он.
  return !!s && s.isSuperadmin;
}

export function mergeSupplierSettings(v: unknown): SupplierSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const t = Number(o.tripCost);
  return { tripCost: Number.isFinite(t) && t >= 0 && t <= TRIP_COST_MAX ? Math.round(t) : DEFAULT_TRIP_COST };
}

export async function loadSupplierSettings(db: Pool): Promise<SupplierSettings> {
  try {
    const r = await db.query<{ value: unknown }>(`SELECT value FROM logist_request_settings WHERE key = $1`, [KEY]);
    return mergeSupplierSettings(r.rows[0]?.value);
  } catch (e) {
    console.warn('[logist-suppliers] настройки недоступны:', e instanceof Error ? e.message : e);
    return mergeSupplierSettings(null);
  }
}

export class SupplierSettingsInputError extends Error {}

export async function saveSupplierSettings(db: Pool, patch: unknown, by: string): Promise<SupplierSettings> {
  const p = (patch && typeof patch === 'object' ? patch : {}) as Record<string, unknown>;
  const t = Number(p.tripCost);
  if (!Number.isFinite(t) || t < 0 || t > TRIP_COST_MAX) {
    throw new SupplierSettingsInputError(`Стоимость заезда — число от 0 до ${TRIP_COST_MAX.toLocaleString('ru-RU')} ₽`);
  }
  const merged = mergeSupplierSettings({ ...(await loadSupplierSettings(db)), tripCost: Math.round(t) });
  await db.query(
    `INSERT INTO logist_request_settings (key, value, updated_at, updated_by) VALUES ($1, $2, now(), $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [KEY, JSON.stringify(merged), by]);
  return merged;
}
