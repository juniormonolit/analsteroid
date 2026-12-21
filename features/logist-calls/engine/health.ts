// «Звонки логистов → кого чинить» (владелец 21.12: «вытащи список логистов… текущее состояние: есть ли звонки и
// транскрибации, чтобы видеть онлайн, кого надо чинить»). Диагностика по КАЖДОМУ действующему логисту из
// va.logist_bitrix_map (valid_to IS NULL — учётка Битрикса за ним сейчас) по двум источникам:
//   • va.calls_logist — ВСЕ звонки логиста (ветка n8n по va.logist_bitrix_users, #8314). С 09.10 n8n пишет её на Roan
//     (без дыр, 190–310/день — Маркус 21.12), в monolitika перенос не сделан (условие Маркуса: created_at = called_at,
//     решают Миша и владелец), поэтому у нас обрыв на 08.10. Запись/текст — ~20% (только звонки с делом в CRM). Тексты — в самой таблице,
//     статус — transcription_status (transcribed / no_recording / skipped / queued / failed).
//   • va.calls по manager_id — звонки по СДЕЛКАМ (живые, roan-sync). Логист в сделке обычно не ответственный,
//     поэтому его звонки n8n метит not_owner — их и not_cached читаем ОСОЗНАННО (см. SQL ниже, CLAUDE.md «va.calls»).
//     Тексты — va.transcriptions (call_id → va.calls.id).
// Звонки считаем только с valid_from текущей строки карты: учётки переходят от логиста к логисту, чужое не берём.
import { analyticsDb } from '@/lib/db/clients';
import { healthStatus, STALE_HOURS, STATUS_ORDER, WINDOW, WINDOW_SHORT, type LogistCallsHealth, type LogistHealthRow, type SourceAgg, type SourceInfo } from './model';

export * from './model';

const EMPTY: SourceAgg = { lastAt: null, n7: 0, n14: 0, talk14: 0, rec14: 0, tr14: 0, total: 0 };

interface AggRow { bx: string; last_at: Date | null; n7: number; n14: number; talk14: number; rec14: number; tr14: number; not_owner14?: number; total: number }
const toAgg = (r: AggRow | undefined): SourceAgg => (r ? {
  lastAt: r.last_at ? new Date(r.last_at).toISOString() : null,
  n7: r.n7, n14: r.n14, talk14: r.talk14, rec14: r.rec14, tr14: r.tr14, total: r.total,
  ...(r.not_owner14 !== undefined ? { notOwner14: r.not_owner14 } : {}),
} : { ...EMPTY });

export async function loadLogistCallsHealth(): Promise<LogistCallsHealth> {
  const db = analyticsDb();
  const logists = (await db.query<{ id: string; code: string | null; name: string | null; bx: string; vf: Date }>(
    `SELECT lm.logist_1c_id::text AS id, lm.logist_code::text AS code, lm.logist_name AS name,
            lm.bitrix_user_id::text AS bx, lm.valid_from AS vf
       FROM va.logist_bitrix_map lm
      WHERE lm.valid_to IS NULL
      ORDER BY lm.logist_name`,
  )).rows.filter(r => /^\d+$/.test(r.bx));
  const ids = logists.map(r => r.bx);
  const froms = logists.map(r => new Date(r.vf).toISOString());

  const [allRows, dealRows, allLast, dealLast] = await Promise.all([
    // va.calls_logist — отдельная таблица звонков логистов (не va.calls): правило failed_at_stage к ней не относится.
    db.query<AggRow>(
      `SELECT lm.bitrix_user_id::text AS bx,
              max(c.started_at) AS last_at,
              count(*) FILTER (WHERE c.started_at >= now() - make_interval(days => $1))::int AS n7,
              count(*) FILTER (WHERE c.started_at >= now() - make_interval(days => $2))::int AS n14,
              count(*) FILTER (WHERE c.started_at >= now() - make_interval(days => $2) AND c.failed_code = '200')::int AS talk14,
              count(*) FILTER (WHERE c.started_at >= now() - make_interval(days => $2) AND c.failed_code = '200'
                                 AND c.transcription_status IS NOT NULL AND c.transcription_status <> 'no_recording')::int AS rec14,
              count(*) FILTER (WHERE c.started_at >= now() - make_interval(days => $2) AND c.transcription_status = 'transcribed')::int AS tr14,
              count(*)::int AS total
         FROM va.logist_bitrix_map lm
         JOIN va.calls_logist c ON c.portal_user_id = lm.bitrix_user_id AND c.started_at >= lm.valid_from
        WHERE lm.valid_to IS NULL
        GROUP BY 1`,
      [WINDOW_SHORT, WINDOW],
    ),
    ids.length ? db.query<AggRow>(
      `WITH u(bx, vf) AS (SELECT * FROM unnest($1::bigint[], $2::timestamptz[]))
       SELECT u.bx::text AS bx,
              max(c.called_at) AS last_at,
              count(*) FILTER (WHERE c.called_at >= now() - make_interval(days => $3))::int AS n7,
              count(*) FILTER (WHERE c.called_at >= now() - make_interval(days => $4))::int AS n14,
              count(*) FILTER (WHERE c.called_at >= now() - make_interval(days => $4) AND c.result::text = 'completed')::int AS talk14,
              count(*) FILTER (WHERE c.called_at >= now() - make_interval(days => $4) AND c.recording_file_id IS NOT NULL)::int AS rec14,
              count(*) FILTER (WHERE c.called_at >= now() - make_interval(days => $4) AND EXISTS (
                SELECT 1 FROM va.transcriptions t WHERE t.call_id = c.id AND length(coalesce(t.formatted_dialogue, t.raw_text)) > 10))::int AS tr14,
              count(*) FILTER (WHERE c.called_at >= now() - make_interval(days => $4) AND c.failed_at_stage::text = 'not_owner')::int AS not_owner14,
              count(*)::int AS total
         FROM u
         JOIN va.calls c ON c.manager_id = u.bx AND c.called_at >= u.vf
        -- ОСОЗНАННО (CLAUDE.md «Звонки: va.calls»): кроме failed_at_stage IS NULL — ещё not_owner (логист звонит по
        -- чужой сделке — это почти все его звонки) и not_cached (n8n не закэшировал запись — это и есть «без записи»).
        -- contact/company не берём. Диагностика источника, не метрика: в отчёты и бот это не идёт.
        WHERE (c.failed_at_stage IS NULL OR c.failed_at_stage::text IN ('not_owner', 'not_cached'))
        GROUP BY 1`,
      [ids, froms, WINDOW_SHORT, WINDOW],
    ) : Promise.resolve({ rows: [] as AggRow[] }),
    db.query<{ at: Date | null }>(`SELECT max(c.started_at) AS at FROM va.calls_logist c`),
    db.query<{ at: Date | null }>(`SELECT max(c.called_at) AS at FROM va.calls c WHERE c.failed_at_stage IS NULL`),
  ]);

  const now = Date.now();
  const info = (at: Date | null | undefined): SourceInfo => {
    const iso = at ? new Date(at).toISOString() : null;
    return { lastAt: iso, staleSince: !iso || now - new Date(iso).getTime() > STALE_HOURS * 3600_000 ? iso : null };
  };
  const sources = { all: info(allLast.rows[0]?.at), deals: info(dealLast.rows[0]?.at) };
  const allAlive = !!sources.all.lastAt && !sources.all.staleSince;

  const allBy = new Map(allRows.rows.map(r => [r.bx, r]));
  const dealBy = new Map(dealRows.rows.map(r => [r.bx, r]));
  const rows: LogistHealthRow[] = logists.map(l => {
    const deals = toAgg(dealBy.get(l.bx)), all = toAgg(allBy.get(l.bx));
    return {
      logistId: l.id, code: l.code, name: l.name ?? `Битрикс ${l.bx}`, bitrixId: l.bx, since: new Date(l.vf).toISOString(),
      deals, all, ...healthStatus(deals, all, allAlive),
    };
  });
  rows.sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || a.name.localeCompare(b.name, 'ru'));
  return { generatedAt: new Date().toISOString(), sources, rows };
}
