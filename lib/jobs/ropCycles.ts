// «Висяки» канбана РОПа — отчёт директору по РОПам ботом «Аналитик» (ТЗ tz/2026-12-01_rop-cycles-control.md).
// Рабочие дни, проверки 12:00 / 16:00 / 17:30 МСК (staleRules.CHECKS); отчёт считается на момент проверки,
// уходит с 15-минутной задержкой — чтобы звонки до проверки успели доехать из Roan. Одна проверка — один снимок
// в rop_cycle_checks (UNIQUE (day, check_key)) — он же защита от повторной отправки и база «Δ к прошлому разу».
// Получатели — bot_channels.rop_cycles.config (staleSettings.ts); режим preview — только владельцу.
// Сообщения РОПам и менеджерам не шлются (решение владельца 01.12).
import { systemDb } from '@/lib/db/clients';
import { sendBitrixBotMessage, sendBitrixBotMessageWithImage } from '@/lib/bitrix/notify';
import { buildStaleReport, callsFrontier, getStaleReportCached, loadCemetery, type GroupCounts, type StaleReport, type StaleRop } from '@/features/rop-kanban/engine/stale';
import {
  CHECKS, CEMETERY_DAYS, STALE_GROUPS, fmtWorkAge, isWorkingDate, mskAtMinutes, mskDateOf, mskMinuteOfDay,
  type CheckDef, type StaleGroup,
} from '@/features/rop-kanban/engine/staleRules';
import { ROP_CYCLES_CHANNEL, loadRopCyclesSettings } from '@/features/rop-kanban/engine/staleSettings';

const ORIGIN = (process.env.APP_BASE_URL || 'https://monolitika.mlt-it.ru').replace(/\/$/, '');
/** Задержка отправки после момента проверки (лаг va.calls p90 ~11 мин + запас) и длина окна ретраев. */
export const SEND_DELAY_MIN = 15;
/** Окно отправки: позже «момент + 30 мин» пропущенную проверку не догоняем (инцидент 01.12 — догон c16 в нагрузку). */
export const SEND_WINDOW_MIN = 30;
/** Не больше двух расчётов на проверку и не чаще раза в 10 мин — ошибка не превращается в долбёжку БД каждые 2 мин. */
const MAX_ATTEMPTS = 2;
const RETRY_AFTER_MS = 10 * 60_000;
const attempts = new Map<string, { n: number; at: number }>();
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

/** «необраб. > 1 ч 7 (свежих 2)» — главная цифра (уточнение владельца 01.12). */
const mainFig = (all: number, fresh: number) => `необраб. > 1 ч: [B]${all}[/B]${all ? ` (свежих ${fresh})` : ''}`;

/** Блок одного РОПа: главная цифра, прочие висяки цикла, «не раскидано», менеджеры, ссылки на свежие необработанные. */
function ropBlock(rop: StaleRop, idx: number, others: StaleGroup[], prevMain: number | undefined): string[] {
  const who = rop.id ? `[USER=${rop.id}]${rop.name}[/USER]` : rop.name;
  const main = rop.unprocessedAll;
  const delta = prevMain == null ? '' : main > prevMain ? ` ↑ +${main - prevMain}` : main < prevMain ? ` ↓ −${prevMain - main}` : '';
  const rest = sumOf(rop.counts, others);
  const lines = [
    `[B]${idx}. ${who}[/B] — ${mainFig(main, rop.counts.unprocessed)}${delta}`
    + `${rest ? ` · прочих висяков ${rest} (${countsLine(rop.counts, others)})` : ''} → [URL=${screenUrl(rop.id)}]экран[/URL]`,
  ];

  const nd = rop.notDistributed;
  if (nd.deals.length) {
    const parts = [
      nd.onLeader ? `на РОПе/руководителе ${nd.onLeader}` : '',
      nd.onInactive ? `на уволенных/неактивных ${nd.onInactive}` : '',
      nd.onIdle ? `у не работающих сегодня ${nd.onIdle} (${nd.idleNames.slice(0, 3).join(', ')}${nd.idleNames.length > 3 ? '…' : ''})` : '',
    ].filter(Boolean).join(', ');
    const links = nd.deals.slice(0, MAX_DEAL_LINKS).map(dealLink).join(' ');
    lines.push(`[COLOR=#b22222]Не раскидано свежих необработанных ${nd.deals.length}: ${parts}[/COLOR] ${links}${nd.deals.length > MAX_DEAL_LINKS ? ' …' : ''}`);
  }

  const mgrs = rop.managers
    .map(m => ({ m, n: m.unprocessedAll + sumOf(m.counts, others) }))
    .filter(x => x.n > 0 && x.m.holder === 'manager')
    .sort((a, b) => b.m.unprocessedAll - a.m.unprocessedAll || b.n - a.n);
  if (mgrs.length) {
    const shown = mgrs.slice(0, MAX_MANAGERS).map(({ m }) => {
      const parts = [m.unprocessedAll ? `необраб. ${m.unprocessedAll}${m.counts.unprocessed ? ` (свеж. ${m.counts.unprocessed})` : ''}` : '', countsLine(m.counts, others)].filter(Boolean);
      return `${m.name}${m.idleToday ? ' (сегодня без действий)' : ''} — ${parts.join(', ')}`;
    });
    const restM = mgrs.slice(MAX_MANAGERS);
    const restDeals = restM.reduce((s, x) => s + x.n, 0);
    lines.push(`• ${shown.join(' · ')}${restM.length ? ` · ещё ${restM.length} ${plural(restM.length, 'менеджер', 'менеджера', 'менеджеров')}, ${restDeals} ${plural(restDeals, 'сделка', 'сделки', 'сделок')}` : ''}`);
  }

  // Свежие необработанные у работающих менеджеров — их единицы, ссылками (не раскиданные уже выше).
  const own = rop.managers.filter(m => m.holder === 'manager' && !m.idleToday)
    .flatMap(m => m.deals.filter(d => d.group === 'unprocessed').map(d => ({ d, m })))
    .sort((a, b) => b.d.waitMin - a.d.waitMin);
  if (own.length) {
    lines.push(`• Свежие необработанные без звонка: ${own.slice(0, MAX_DEAL_LINKS).map(({ d, m }) => `${dealLink(d)} ${m.name} ${fmtWorkAge(d.waitMin)}`).join(', ')}${own.length > MAX_DEAL_LINKS ? ` … ещё ${own.length - MAX_DEAL_LINKS}` : ''}`);
  }
  return lines;
}

export interface CycleText { text: string; byRop: Record<string, number>; total: number; unprocessedAll: number }

export function buildCycleText(
  report: StaleReport, check: CheckDef, day: string,
  prev: Record<string, number> | null, cemetery: Map<string, { name: string; count: number }> | null,
): CycleText {
  const groups = check.groups;
  // Необработанные — главная цифра каждой проверки; остальные группы — какие положены этому циклу.
  const others = groups.filter(g => g !== 'unprocessed');
  const rops = report.rops
    .map(r => ({ r, n: sumOf(r.counts, others) }))
    .filter(x => x.r.unprocessedAll > 0 || x.n > 0)
    .sort((a, b) => b.r.unprocessedAll - a.r.unprocessedAll || b.n - a.n || b.r.notDistributed.deals.length - a.r.notDistributed.deals.length);
  // Снимок для «Δ к прошлой проверке» — по главной цифре.
  const byRop: Record<string, number> = Object.fromEntries(rops.filter(x => x.r.unprocessedAll > 0).map(x => [x.r.id || '-', x.r.unprocessedAll]));
  const unprocessedAll = report.totals.unprocessedAll;
  const fresh = report.totals.unprocessed;
  const totals = { unprocessed: 0, priced: 0, repeatNew: 0, sold: 0 } as GroupCounts;
  for (const x of rops) for (const g of others) totals[g] += x.r.counts[g];
  const restTotal = sumOf(totals, others);

  const head = [
    `[B]Висяки · ${check.title} · ${ddmm(day)}[/B] · звонки учтены по ${hhmm(report.evalAt)}`,
    `[B]Необработанных > 1 ч без звонка: ${unprocessedAll}[/B] (свежих — сегодня и прошлый рабочий день: ${fresh})`,
  ];
  if (others.length) head.push(restTotal ? `Прочих висяков цикла: ${restTotal} (${countsLine(totals, others)})` : 'Прочие колонки цикла прозвонены ✅');
  head.push(`[URL=${screenUrl()}]Все висяки на экране[/URL]`);
  if (report.callsStale) head.push('[COLOR=#b22222]Звонки доезжают с опозданием — часть «без звонка» может быть ложной.[/COLOR]');
  const blocks = rops.map((x, i) => ropBlock(x.r, i + 1, others, prev ? (prev[x.r.id || '-'] ?? 0) : undefined).join('\n'));
  const fixed = prev ? Object.keys(prev).filter(id => prev[id] > 0 && !rops.some(x => (x.r.id || '-') === id)).length : 0;
  const tail: string[] = [];
  if (fixed) tail.push(`✅ Ещё ${fixed} ${plural(fixed, 'РОП', 'РОПа', 'РОПов')} с необработанными в прошлый раз — сейчас 0.`);
  if (cemetery && cemetery.size) {
    const all = [...cemetery.values()].reduce((s, x) => s + x.count, 0);
    const top = [...cemetery.values()].sort((a, b) => b.count - a.count).slice(0, 4).map(x => `${x.name} ${x.count}`).join(', ');
    tail.push(`🪦 Кладбище (раз в неделю): ${all} сделок стоят в этих колонках > ${CEMETERY_DAYS} дн. — ${top}`);
  }
  tail.push('[I]Необработанные — все «Срочно обработать» (ЧЛ+ЮЛ), висящие в стадии > 1 рабочего часа без звонка по сделке или контакту; свежие — пришли сегодня или в прошлый рабочий день. РОПам и менеджерам не отправлялось.[/I]');
  const text = [head.join('\n'), ...blocks, tail.join('\n')].join('\n\n');
  return { text, byRop, total: restTotal + unprocessedAll, unprocessedAll };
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

/** Текст проверки (для отправки и «прислать мне»). report не передан — расчёт на момент checkMs. */
export async function composeCycle(check: CheckDef, checkMs: number, ready?: StaleReport): Promise<{ report: StaleReport; day: string } & CycleText> {
  const day = mskDateOf(checkMs);
  const report = ready ?? await buildStaleReport(checkMs);
  const prev = await prevSnapshot(check, day);
  const cemetery = !ready && check.key === 'c12' && isMonday(day) ? await loadCemetery().catch(() => null) : null;
  return { report, day, ...buildCycleText(report, check, day, prev, cemetery) };
}

/** Какая проверка «должна уйти» сейчас: рабочий день, [момент + 15 мин, момент + 30 мин). */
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

  const key = `${day}:${check.key}`;
  const att = attempts.get(key);
  if (att && (att.n >= MAX_ATTEMPTS || now - att.at < RETRY_AFTER_MS)) return 'already';

  const done = await systemDb().query(`SELECT 1 FROM rop_cycle_checks WHERE day = $1::date AND check_key = $2`, [day, check.key]);
  if (done.rowCount) return 'already';

  // Звонки стоят > 1 ч — дешёвая проверка ДО расчёта; ждём, в последние 5 минут окна шлём с пометкой.
  const frontier = await callsFrontier().catch(() => null);
  if ((frontier == null || now - frontier > 60 * 60_000) && mskMinuteOfDay(now) < check.minutes + SEND_WINDOW_MIN - 5) return 'calls-stale';

  for (const [k] of attempts) if (!k.startsWith(day)) attempts.delete(k);
  attempts.set(key, { n: (att?.n ?? 0) + 1, at: now });
  const c = await composeCycle(check, checkMs);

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
  return `sent ${check.key} ${s.mode}: необраб. > 1 ч ${c.unprocessedAll}, всего висяков ${c.total}; ${Object.entries(sent).map(([k, v]) => `${k}:${v ? 'ok' : 'fail'}`).join(', ') || 'получателей нет'}`;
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

/** «Прислать мне»: текст в разрезе последней прошедшей проверки на ТЕКУЩИХ данных (общий кэш экрана — без нового
 *  расчёта на каждое нажатие), только нажавшему, без снимка. */
export async function sendRopCyclesToMe(bitrixUserId: string, now = Date.now()): Promise<{ sent: boolean; text: string }> {
  const { check, checkMs } = latestCheck(now);
  const c = await composeCycle(check, checkMs, await getStaleReportCached());
  let ok = true;
  for (const part of chunkText(c.text)) ok = (await sendBitrixBotMessageWithImage(bitrixUserId, part, '', ROP_CYCLES_CHANNEL, { test: true })) > 0 && ok;
  return { sent: ok, text: c.text };
}
