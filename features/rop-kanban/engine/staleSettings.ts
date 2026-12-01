// «Висяки» канбана РОПа — настройки рассылки отчёта директорам. Отдельной таблицы нет: строка bot_channels.key =
// 'rop_cycles' (миграция 310): enabled — рубильник функции («Настройки → Боты → Аналитик»), config =
// { recipients, mode, previewTo }. recipients правятся там же, как у остальных функций бота (решение владельца —
// «настройкой функции, не хардкодом»). mode 'preview' (dry-run, по умолчанию) — отчёт уходит только previewTo (владелец);
// 'live' — всем recipients. Режим переключается на вкладке «Висяки» (только супер-админ).
import { systemDb } from '@/lib/db/clients';
import { invalidateBotChannelCache } from '@/lib/bitrix/notify';

export const ROP_CYCLES_CHANNEL = 'rop_cycles' as const;

export interface RopCyclesSettings {
  enabled: boolean;
  mode: 'preview' | 'live';
  recipients: string[];
  previewTo: string;
}
export const ROP_CYCLES_DEFAULTS: RopCyclesSettings = { enabled: false, mode: 'preview', recipients: ['1860', '2098'], previewTo: '2098' };

const ids = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.map(String).map(s => s.trim()).filter(s => /^\d{1,10}$/.test(s)))] : [];

export function normalizeRopCycles(raw: Record<string, unknown>, enabled: boolean): RopCyclesSettings {
  const prev = String(raw.previewTo ?? '').trim();
  return {
    enabled,
    // Нет ключа / мусор — безопасный предпросмотр (только владельцу).
    mode: raw.mode === 'live' ? 'live' : 'preview',
    recipients: Array.isArray(raw.recipients) ? ids(raw.recipients) : [...ROP_CYCLES_DEFAULTS.recipients],
    previewTo: /^\d{1,10}$/.test(prev) ? prev : ROP_CYCLES_DEFAULTS.previewTo,
  };
}

/** installed = false — миграции 310 нет (строки в bot_channels нет): рассылка молчит. */
export async function loadRopCyclesSettings(): Promise<RopCyclesSettings & { installed: boolean }> {
  const r = await systemDb().query<{ enabled: boolean; config: Record<string, unknown> | null }>(
    `SELECT enabled, config FROM bot_channels WHERE key = $1`, [ROP_CYCLES_CHANNEL],
  ).catch(() => ({ rows: [] as { enabled: boolean; config: Record<string, unknown> | null }[] }));
  const row = r.rows[0];
  if (!row) return { ...ROP_CYCLES_DEFAULTS, installed: false };
  return { ...normalizeRopCycles(row.config ?? {}, !!row.enabled), installed: true };
}

export async function saveRopCyclesSettings(input: Partial<RopCyclesSettings>, by: string): Promise<RopCyclesSettings> {
  const cur = await loadRopCyclesSettings();
  if (!cur.installed) throw new Error('Нет строки rop_cycles в bot_channels — накатите миграцию 310');
  const next = normalizeRopCycles({ ...cur, ...input }, input.enabled ?? cur.enabled);
  const { enabled, ...config } = next;
  await systemDb().query(
    `UPDATE bot_channels SET enabled = $2, config = $3::jsonb, updated_at = now(), updated_by = $4 WHERE key = $1`,
    [ROP_CYCLES_CHANNEL, enabled, JSON.stringify(config), by],
  );
  invalidateBotChannelCache();
  return next;
}
