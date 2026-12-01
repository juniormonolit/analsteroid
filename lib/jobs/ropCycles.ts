// «Висяки» канбана РОПа — отчёт директору по РОПам ботом «Аналитик» (ТЗ tz/2026-12-01_rop-cycles-control.md).
// Рабочие дни, проверки 12:00 / 16:00 / 17:30 МСК (staleRules.CHECKS); отчёт считается на момент проверки,
// уходит с 15-минутной задержкой — чтобы звонки до проверки успели доехать из Roan. Одна проверка — один снимок
// в rop_cycle_checks (UNIQUE (day, check_key)) — он же защита от повторной отправки и база «Δ к прошлому разу».
// Получатели — bot_channels.rop_cycles.config (staleSettings.ts); режим preview — только владельцу.
// Сообщения РОПам и менеджерам не шлются (решение владельца 01.12).
import { systemDb } from '@/lib/db/clients';
import { sendBitrixBotMessage, sendBitrixBotMessageWithImage } from '@/lib/bitrix/notify';
import { callsFrontier, loadCemetery } from '@/features/rop-kanban/engine/stale';
import { buildControlReport, getControlCached } from '@/features/rop-kanban/engine/control';
import { summarizeUnproc, type CDeal, type ControlReport, type CUnprocDeal } from '@/features/rop-kanban/engine/controlShared';
import {
  CHECKS, CEMETERY_DAYS, isWorkingDate, mskAtMinutes, mskDateOf, mskMinuteOfDay, type CheckDef,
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
/** «Зависшие» в «Озвучил» для бота — дольше стольких дней в стадии. */
export const PRICED_STUCK_DAYS = 7;

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });
const ddmm = (date: string) => `${date.slice(8, 10)}.${date.slice(5, 7)}`;
const plural = (n: number, one: string, few: string, many: string) => {
  const a = n % 10, b = n % 100;
  return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 10 || b >= 20) ? few : many;
};
const screenUrl = (ropId?: string) => `${ORIGIN}/rop-kanban?view=stale${ropId ? `&rop=${ropId}` : ''}`;
const dealLink = (d: { id: number; url: string }) => `[URL=${d.url}]#${d.id}[/URL]`;

/** Блоки отчёта по проверкам (итерация 2): необработанные — всегда; брони — 12:00 и 17:30; «Озвучил» — 16:00 и 17:30;
 *  повторные — 17:30. */
const BLOCKS: Record<CheckDef['key'], { reserve: boolean; priced: boolean; repeat: boolean }> = {
  c12: { reserve: true, priced: false, repeat: false },
  c16: { reserve: false, priced: true, repeat: false },
  c1730: { reserve: true, priced: true, repeat: true },
};

interface RopAgg {
  id: string; name: string;
  un: CUnprocDeal[]; rep: CUnprocDeal[]; share: CDeal[]; stuck: CDeal[];
  /** «Не раскидано»: необработанные > 1 ч без разговора на РОПе/руководителе, неактивном, не работающем сегодня. */
  nd: CUnprocDeal[];
}

function byRop(r: ControlReport): RopAgg[] {
  const m = new Map<string, RopAgg>();
  const get = (mid: string) => {
    const p = r.people[mid];
    const id = p?.ropId ?? '';
    let a = m.get(id);
    if (!a) { a = { id, name: p?.ropName ?? 'Без РОПа', un: [], rep: [], share: [], stuck: [], nd: [] }; m.set(id, a); }
    return a;
  };
  for (const d of r.unprocessed) {
    if (d.bucket === 'fresh') continue;
    const a = get(d.managerId); a.un.push(d);
    const p = r.people[d.managerId];
    if (d.bucket !== 'talked' && (!p || p.holder !== 'manager' || p.idleToday)) a.nd.push(d);
  }
  for (const d of r.repeatNew) if (d.bucket !== 'fresh') get(d.managerId).rep.push(d);
  for (const d of r.reserveShare) get(d.managerId).share.push(d);
  for (const d of r.priced) if (d.days > PRICED_STUCK_DAYS) get(d.managerId).stuck.push(d);
  return [...m.values()];
}

const unLine = (l: CUnprocDeal[]) => {
  const s = summarizeUnproc(l);
  return `не трогали ${s.untouched}, недозвон ${s.noAnswer}${s.talked ? `, разговор без смены стадии ${s.talked}` : ''}`;
};
const pct = (l: CDeal[]) => (l.length ? `${Math.round((l.filter(d => d.calledToday).length / l.length) * 100)}% (${l.filter(d => d.calledToday).length} из ${l.length})` : '—');

function ropBlock(a: RopAgg, idx: number, r: ControlReport, b: typeof BLOCKS['c12'], prevMain: number | undefined): string[] {
  const who = a.id ? `[USER=${a.id}]${a.name}[/USER]` : a.name;
  const main = a.un.length;
  const delta = prevMain == null ? '' : main > prevMain ? ` ↑ +${main - prevMain}` : main < prevMain ? ` ↓ −${prevMain - main}` : '';
  const parts = [`необраб. > 1 ч: [B]${main}[/B]${main ? ` (${unLine(a.un)})` : ''}${delta}`];
  if (b.reserve && a.share.length) parts.push(`прозвон броней ${pct(a.share)}`);
  if (b.priced && a.stuck.length) parts.push(`«Озвучил» > ${PRICED_STUCK_DAYS} дн.: ${a.stuck.length}`);
  if (b.repeat && a.rep.length) parts.push(`повт. > 1 ч: ${a.rep.length}`);
  const lines = [`[B]${idx}. ${who}[/B] — ${parts.join(' · ')} → [URL=${screenUrl(a.id)}]экран[/URL]`];
  if (a.nd.length) {
    lines.push(`[COLOR=#b22222]Не раскидано ${a.nd.length}[/COLOR] (на РОПе / уволенных / не работающих сегодня): `
      + `${a.nd.slice(0, MAX_DEAL_LINKS).map(dealLink).join(' ')}${a.nd.length > MAX_DEAL_LINKS ? ' …' : ''}`);
  }
  const mm = new Map<string, CUnprocDeal[]>();
  for (const d of a.un) if (r.people[d.managerId]?.holder === 'manager') mm.set(d.managerId, [...(mm.get(d.managerId) ?? []), d]);
  const ms = [...mm].sort((x, y) => y[1].length - x[1].length);
  if (ms.length) {
    const shown = ms.slice(0, MAX_MANAGERS).map(([mid, l]) => {
      const s = summarizeUnproc(l);
      return `${r.people[mid]?.name ?? mid}${r.people[mid]?.idleToday ? ' (сегодня без действий)' : ''} — ${l.length} (не трог. ${s.untouched}, недозв. ${s.noAnswer})`;
    });
    const rest = ms.slice(MAX_MANAGERS);
    const restN = rest.reduce((t, [, l]) => t + l.length, 0);
    lines.push(`• ${shown.join(' · ')}${rest.length ? ` · ещё ${rest.length} ${plural(rest.length, 'менеджер', 'менеджера', 'менеджеров')}, ${restN}` : ''}`);
  }
  return lines;
}

export interface CycleText { text: string; byRop: Record<string, number>; total: number; unprocessedAll: number }

export function buildCycleText(
  r: ControlReport, check: CheckDef, day: string,
  prev: Record<string, number> | null, cemetery: Map<string, { name: string; count: number }> | null,
): CycleText {
  const b = BLOCKS[check.key];
  const un = summarizeUnproc(r.unprocessed);
  const rep = summarizeUnproc(r.repeatNew);
  const rops = byRop(r)
    .filter(a => a.un.length || (b.reserve && a.share.length) || (b.priced && a.stuck.length) || (b.repeat && a.rep.length))
    .sort((x, y) => y.un.length - x.un.length || y.nd.length - x.nd.length || y.stuck.length - x.stuck.length);
  const ndAll = rops.reduce((t, a) => t + a.nd.length, 0);
  const stuck = r.priced.filter(d => d.days > PRICED_STUCK_DAYS).length;

  const head = [
    `[B]Висяки · ${check.title} · ${ddmm(day)}[/B] · звонки учтены по ${hhmm(r.evalAt)}`,
    `[B]Необработанных > 1 ч: ${un.over1h}[/B] из ${un.total} — ${unLine(r.unprocessed.filter(d => d.bucket !== 'fresh'))}${ndAll ? `; [COLOR=#b22222]не раскидано ${ndAll}[/COLOR]` : ''}`,
  ];
  if (b.reserve) head.push(`Прозвон броней за ${ddmm(r.reserveDay)}: ${pct(r.reserveShare)}`);
  if (b.priced) head.push(`Зависших в «Озвучил» > ${PRICED_STUCK_DAYS} дн.: ${stuck} из ${r.priced.length}`);
  if (b.repeat) head.push(`Повторных необработанных > 1 ч: ${rep.over1h} из ${rep.total} — ${unLine(r.repeatNew.filter(d => d.bucket !== 'fresh'))}`);
  head.push(`[URL=${screenUrl()}]Все списки на экране[/URL]`);
  if (r.callsStale) head.push('[COLOR=#b22222]Звонки доезжают с опозданием — часть «без звонка» может быть ложной.[/COLOR]');

  const byRopMain: Record<string, number> = Object.fromEntries(rops.filter(a => a.un.length).map(a => [a.id || '-', a.un.length]));
  const blocks = rops.map((a, i) => ropBlock(a, i + 1, r, b, prev ? (prev[a.id || '-'] ?? 0) : undefined).join('\n'));
  const fixed = prev ? Object.keys(prev).filter(id => prev[id] > 0 && !byRopMain[id]).length : 0;
  const tail: string[] = [];
  if (fixed) tail.push(`✅ Ещё ${fixed} ${plural(fixed, 'РОП', 'РОПа', 'РОПов')} с необработанными в прошлый раз — сейчас 0.`);
  if (cemetery && cemetery.size) {
    const all = [...cemetery.values()].reduce((t, x) => t + x.count, 0);
    const top = [...cemetery.values()].sort((x, y) => y.count - x.count).slice(0, 4).map(x => `${x.name} ${x.count}`).join(', ');
    tail.push(`🪦 Кладбище (раз в неделю): ${all} сделок стоят в колонках > ${CEMETERY_DAYS} дн. — ${top}`);
  }
  tail.push('[I]Недозвон — исходящие были, разговора > 20 с нет; не трогали — ни одного исходящего с попадания в стадию. Звонок — по сделке или контакту. РОПам и менеджерам не отправлялось.[/I]');
  const text = [head.join('\n'), ...blocks, tail.join('\n')].join('\n\n');
  return { text, byRop: byRopMain, total: un.over1h + (b.repeat ? rep.over1h : 0) + (b.priced ? stuck : 0), unprocessedAll: un.over1h };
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
export async function composeCycle(check: CheckDef, checkMs: number, ready?: ControlReport): Promise<{ report: ControlReport; day: string } & CycleText> {
  const day = mskDateOf(checkMs);
  const report = ready ?? await buildControlReport(checkMs);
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
    [day, check.key, s.mode, c.report.evalAt, JSON.stringify({ unprocessed: summarizeUnproc(c.report.unprocessed), repeatNew: summarizeUnproc(c.report.repeatNew), reserveShare: c.report.reserveShare.length, priced: c.report.priced.length }), JSON.stringify(c.byRop), to],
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
  const c = await composeCycle(check, checkMs, await getControlCached());
  let ok = true;
  for (const part of chunkText(c.text)) ok = (await sendBitrixBotMessageWithImage(bitrixUserId, part, '', ROP_CYCLES_CHANNEL, { test: true })) > 0 && ok;
  return { sent: ok, text: c.text };
}
