// «Висяки» канбана РОПа — отчёт директору по РОПам ботом «Аналитик» (ТЗ tz/2026-12-01_rop-cycles-control.md).
// Рабочие дни, проверки 12:00 / 16:00 / 17:30 МСК (staleRules.CHECKS); отчёт считается на момент проверки,
// уходит с 15-минутной задержкой — чтобы звонки до проверки успели доехать из Roan. Одна проверка — один снимок
// в rop_cycle_checks (UNIQUE (day, check_key)) — он же защита от повторной отправки и база «Δ к прошлому разу».
// Получатели — bot_channels.rop_cycles.config (staleSettings.ts); режим preview — только владельцу.
// Сообщения РОПам и менеджерам не шлются (решение владельца 01.12).
import { systemDb } from '@/lib/db/clients';
import { sendBitrixBotMessage, sendBitrixBotMessageWithImage } from '@/lib/bitrix/notify';
import { buildStaleReport, loadCemetery, type GroupCounts, type StaleReport, type StaleRop } from '@/features/rop-kanban/engine/stale';
import {
  CHECKS, CEMETERY_DAYS, STALE_GROUPS, fmtWorkAge, isWorkingDate, mskAtMinutes, mskDateOf, mskMinuteOfDay,
  type CheckDef, type StaleGroup,
} from '@/features/rop-kanban/engine/staleRules';
import { ROP_CYCLES_CHANNEL, loadRopCyclesSettings } from '@/features/rop-kanban/engine/staleSettings';

const ORIGIN = (process.env.APP_BASE_URL || 'https://monolitika.mlt-it.ru').replace(/\/$/, '');
/** Задержка отправки после момента проверки (лаг va.calls p90 ~11 мин + запас) и длина окна ретраев. */
export const SEND_DELAY_MIN = 15;
export const SEND_WINDOW_MIN = 60;
const MAX_MANAGERS = 5;
const MAX_DEAL_LINKS = 6;
const MSG_CHUNK = 3800;

const SHORT: Record<StaleGroup, string> = Object.fromEntries(STALE_GROUPS.map(g => [g.key, g.short.toLowerCase()])) as Record<StaleGroup, string>;
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });
const ddmm = (date: string) => `${date.slice(8, 10)}.${date.slice(5, 7)}`;
const plural = (n: number, one: string, few: string, many: string) => {
  const a = n % 10, b = n % 100;
  return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 10 || b >= 20) ? few : many;
};

function sumOf(c: GroupCounts, groups: StaleGroup[]): number { return groups.reduce((s, g) => s + c[g], 0); }
function countsLine(c: GroupCounts, groups: StaleGroup[]): string {
  return groups.filter(g => c[g] > 0).map(g => `${SHORT[g]} ${c[g]}`).join(', ');
}
const screenUrl = (ropId?: string) => `${ORIGIN}/rop-kanban?view=stale${ropId ? `&rop=${ropId}` : ''}`;
const dealLink = (d: { id: number; url: string }) => `[URL=${d.url}]#${d.id}[/URL]`;

/** Блок одного РОПа: шапка, «не раскидано», менеджеры, ссылки на необработанные. */
function ropBlock(rop: StaleRop, idx: number, groups: StaleGroup[], prevTotal: number | undefined): string[] {
  const total = sumOf(rop.counts, groups);
  const who = rop.id ? `[USER=${rop.id}]${rop.name}[/USER]` : rop.name;
  const delta = prevTotal == null ? '' : total > prevTotal ? ` ↑ +${total - prevTotal}` : total < prevTotal ? ` ↓ −${prevTotal - total}` : ' = как в прошлый раз';
  const lines = [`[B]${idx}. ${who}[/B] — ${total} (${countsLine(rop.counts, groups)})${delta} → [URL=${screenUrl(rop.id)}]экран[/URL]`];

  const nd = rop.notDistributed;
  if (nd.deals.length) {
    const parts = [
      nd.onLeader ? `на РОПе/руководителе ${nd.onLeader}` : '',
      nd.onInactive ? `на уволенных/неактивных ${nd.onInactive}` : '',
      nd.onIdle ? `у не работающих сегодня ${nd.onIdle} (${nd.idleNames.slice(0, 3).join(', ')}${nd.idleNames.length > 3 ? '…' : ''})` : '',
    ].filter(Boolean).join(', ');
    const links = nd.deals.slice(0, MAX_DEAL_LINKS).map(dealLink).join(' ');
    lines.push(`[COLOR=#b22222]Не раскидано необработанных ${nd.deals.length}: ${parts}[/COLOR] ${links}${nd.deals.length > MAX_DEAL_LINKS ? ' …' : ''}`);
  }

  const mgrs = rop.managers
    .map(m => ({ m, n: sumOf(m.counts, groups) }))
    .filter(x => x.n > 0 && x.m.holder === 'manager')
    .sort((a, b) => b.m.counts.unprocessed - a.m.counts.unprocessed || b.n - a.n);
  if (mgrs.length) {
    const shown = mgrs.slice(0, MAX_MANAGERS).map(({ m }) => `${m.name}${m.idleToday ? ' (сегодня без действий)' : ''} — ${countsLine(m.counts, groups)}`);
    const rest = mgrs.slice(MAX_MANAGERS);
    const restDeals = rest.reduce((s, x) => s + x.n, 0);
    lines.push(`• ${shown.join(' · ')}${rest.length ? ` · ещё ${rest.length} ${plural(rest.length, 'менеджер', 'менеджера', 'менеджеров')}, ${restDeals} ${plural(restDeals, 'сделка', 'сделки', 'сделок')}` : ''}`);
  }

  // Необработанные у работающих менеджеров — их единицы, ссылками (не раскиданные уже выше).
  if (groups.includes('unprocessed')) {
    const own = rop.managers.filter(m => m.holder === 'manager' && !m.idleToday)
      .flatMap(m => m.deals.filter(d => d.group === 'unprocessed').map(d => ({ d, m })))
      .sort((a, b) => b.d.waitMin - a.d.waitMin);
    if (own.length) {
      lines.push(`• Необработанные без звонка: ${own.slice(0, MAX_DEAL_LINKS).map(({ d, m }) => `${dealLink(d)} ${m.name} ${fmtWorkAge(d.waitMin)}`).join(', ')}${own.length > MAX_DEAL_LINKS ? ` … ещё ${own.length - MAX_DEAL_LINKS}` : ''}`);
    }
  }
  return lines;
}

export interface CycleText { text: string; byRop: Record<string, number>; total: number }

export function buildCycleText(
  report: StaleReport, check: CheckDef, day: string,
  prev: Record<string, number> | null, cemetery: Map<string, { name: string; count: number }> | null,
): CycleText {
  const groups = check.groups;
  const rops = report.rops
    .map(r => ({ r, n: sumOf(r.counts, groups) }))
    .filter(x => x.n > 0)
    .sort((a, b) => b.n - a.n || b.r.notDistributed.deals.length - a.r.notDistributed.deals.length);
  const byRop: Record<string, number> = Object.fromEntries(rops.map(x => [x.r.id || '-', x.n]));
  const total = rops.reduce((s, x) => s + x.n, 0);
  const totals = { unprocessed: 0, priced: 0, repeatNew: 0, sold: 0 } as GroupCounts;
  for (const x of rops) for (const g of groups) totals[g] += x.r.counts[g];

  const head = [
    `[B]Висяки · ${check.title} · ${ddmm(day)}[/B] · звонки учтены по ${hhmm(report.evalAt)}`,
    total
      ? `Всего ${total} ${plural(total, 'сделка', 'сделки', 'сделок')} без звонка: ${countsLine(totals, groups)}. [URL=${screenUrl()}]Все висяки на экране[/URL]`
      : `Висяков нет — всё прозвонено ✅`,
  ];
  if (report.callsStale) head.push('[COLOR=#b22222]Звонки доезжают с опозданием — часть «без звонка» может быть ложной.[/COLOR]');
  const blocks = rops.map((x, i) => ropBlock(x.r, i + 1, groups, prev ? (prev[x.r.id || '-'] ?? 0) : undefined).join('\n'));
  const fixed = prev ? Object.keys(prev).filter(id => prev[id] > 0 && !byRop[id]).length : 0;
  const tail: string[] = [];
  if (fixed) tail.push(`✅ Ещё ${fixed} ${plural(fixed, 'РОП', 'РОПа', 'РОПов')} с висяками в прошлый раз — сейчас 0.`);
  if (cemetery && cemetery.size) {
    const all = [...cemetery.values()].reduce((s, x) => s + x.count, 0);
    const top = [...cemetery.values()].sort((a, b) => b.count - a.count).slice(0, 4).map(x => `${x.name} ${x.count}`).join(', ');
    tail.push(`🪦 Кладбище (раз в неделю): ${all} сделок стоят в этих колонках > ${CEMETERY_DAYS} дн. — ${top}`);
  }
  tail.push('[I]Висяк — сделка в колонке цикла без звонка (по сделке или контакту) > 1 ч рабочего времени. РОПам и менеджерам не отправлялось.[/I]');
  const text = [head.join('\n'), ...blocks, tail.join('\n')].join('\n\n');
  return { text, byRop, total };
}

/** Длинный отчёт — несколькими сообщениями по границам блоков РОПов. */
export function chunkText(text: string): string[] {
  const parts = text.split('\n\n');
  const out: string[] = [];
  let cur = '';
  for (const p of parts) {
    if (cur && cur.length + p.length + 2 > MSG_CHUNK) { out.push(cur); cur = p; } else cur = cur ? `${cur}\n\n${p}` : p;
  }
  if (cur) out.push(cur);
  return out;
}

async function prevSnapshot(check: CheckDef, day: string): Promise<Record<string, number> | null> {
  const r = await systemDb().query<{ by_rop: Record<string, number> }>(
    `SELECT by_rop FROM rop_cycle_checks WHERE check_key = $1 AND day < $2::date ORDER BY day DESC LIMIT 1`, [check.key, day],
  ).catch(() => ({ rows: [] as { by_rop: Record<string, number> }[] }));
  return r.rows[0]?.by_rop ?? null;
}

const isMonday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay() === 1;

/** Текст проверки на момент checkMs (для отправки и «прислать мне»). */
export async function composeCycle(check: CheckDef, checkMs: number): Promise<{ report: StaleReport; day: string } & CycleText> {
  const day = mskDateOf(checkMs);
  const report = await buildStaleReport(checkMs);
  const [prev, cemetery] = await Promise.all([
    prevSnapshot(check, day),
    check.key === 'c12' && isMonday(day) ? loadCemetery().catch(() => null) : Promise.resolve(null),
  ]);
  return { report, day, ...buildCycleText(report, check, day, prev, cemetery) };
}

/** Какая проверка «должна уйти» сейчас: рабочий день, [момент + 15 мин, момент + 60 мин). */
export function dueCheck(now = Date.now()): { check: CheckDef; checkMs: number; day: string } | null {
  const day = mskDateOf(now);
  if (!isWorkingDate(day)) return null;
  const min = mskMinuteOfDay(now);
  for (const c of CHECKS) {
    if (min >= c.minutes + SEND_DELAY_MIN && min < c.minutes + SEND_WINDOW_MIN) return { check: c, checkMs: mskAtMinutes(day, c.minutes), day };
  }
  return null;
}

/** Плановый тик: 'disabled' | 'not-due' | 'already' | 'calls-stale' | 'sent …'. */
export async function runRopCyclesTick(now = Date.now()): Promise<string> {
  const due = dueCheck(now);
  if (!due) return 'not-due';
  const s = await loadRopCyclesSettings();
  if (!s.installed || !s.enabled) return 'disabled';
  const { check, checkMs, day } = due;

  const done = await systemDb().query(`SELECT 1 FROM rop_cycle_checks WHERE day = $1::date AND check_key = $2`, [day, check.key]);
  if (done.rowCount) return 'already';

  const c = await composeCycle(check, checkMs);
  // Звонки стоят > 1 ч — ждём до конца окна ретраев, в последние 5 минут окна шлём с пометкой.
  if (c.report.callsStale && mskMinuteOfDay(now) < check.minutes + SEND_WINDOW_MIN - 5) return 'calls-stale';

  const to = s.mode === 'live' ? s.recipients : [s.previewTo];
  const claim = await systemDb().query<{ id: string }>(
    `INSERT INTO rop_cycle_checks (day, check_key, mode, eval_at, totals, by_rop, recipients)
     VALUES ($1::date, $2, $3, $4::timestamptz, $5::jsonb, $6::jsonb, $7::text[])
     ON CONFLICT (day, check_key) DO NOTHING RETURNING id::text`,
    [day, check.key, s.mode, c.report.evalAt, JSON.stringify(c.report.totals), JSON.stringify(c.byRop), to],
  );
  if (!claim.rowCount) return 'already';

  const sent: Record<string, boolean> = {};
  for (const rid of to) {
    let ok = true;
    for (const part of chunkText(c.text)) ok = (await sendBitrixBotMessage(rid, part, undefined, ROP_CYCLES_CHANNEL).catch(() => 0)) > 0 && ok;
    sent[rid] = ok;
  }
  await systemDb().query(`UPDATE rop_cycle_checks SET sent = $2::jsonb, sent_at = now() WHERE id = $1`, [claim.rows[0].id, JSON.stringify(sent)]);
  return `sent ${check.key} ${s.mode}: висяков ${c.total}; ${Object.entries(sent).map(([k, v]) => `${k}:${v ? 'ok' : 'fail'}`).join(', ') || 'получателей нет'}`;
}

/** Последняя прошедшая сегодня проверка (до 12:00 — 12-часовая «на сейчас»). */
export function latestCheck(now = Date.now()): { check: CheckDef; checkMs: number } {
  const day = mskDateOf(now);
  const min = mskMinuteOfDay(now);
  const past = CHECKS.filter(c => c.minutes <= min);
  if (!past.length) return { check: CHECKS[0], checkMs: now };
  const c = past[past.length - 1];
  return { check: c, checkMs: mskAtMinutes(day, c.minutes) };
}

/** «Прислать мне»: отчёт последней прошедшей проверки (на сейчас — до 12:00) только нажавшему, без снимка. */
export async function sendRopCyclesToMe(bitrixUserId: string, now = Date.now()): Promise<{ sent: boolean; text: string }> {
  const { check, checkMs } = latestCheck(now);
  const c = await composeCycle(check, checkMs);
  let ok = true;
  for (const part of chunkText(c.text)) ok = (await sendBitrixBotMessageWithImage(bitrixUserId, part, '', ROP_CYCLES_CHANNEL, { test: true })) > 0 && ok;
  return { sent: ok, text: c.text };
}
