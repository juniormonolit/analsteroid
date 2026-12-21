// Бот «Контроль звонков» — порт missedcalls-робота в Монолитику (задача Иосифа, 13.07).
// ИСТОЧНИК ДАННЫХ (решение Иосифа 13.07 вечером, после сверки): Мишина va.calls.
// Сверка показала: va.calls получает те же звонки, что и наш вебхук, НО только
// связанные со сделкой (n8n резолвит сделку сразу), лаг p50 ~0 мин / p90 ~11 мин.
// Звонок без сделки (жена/спамер/8800) в va.calls не попадает — и по бизнес-правилу
// такие пропущенные игнорируются. Синк перекладывает новые строки va.calls в наш
// call_events (event_name='VA_CALLS_SYNC', дедуп по (bitrix_call_id, event_name),
// TTL 7 дней) — вся механика курсора/кейсов переиспользуется. События вебхука
// (/api/telephony/webhook) движок ИГНОРИРУЕТ — приём оставлен как запасной канал.
// Риск: пайплайн n8n может встать на часы (наблюдали 5-часовой разрыв) — за этим
// следит сторожок свежести (warn в зеркало раз в час в рабочее время).
// Цикл (тик раз в минуту из instrumentation.ts, Redis-замок):
//   синк va.calls → новые события → кейсы (телефон+менеджер) → резолв успешным
//   исходящим → оценка правил (кол-во пропущенных / минуты без перезвона / И-ИЛИ) →
//   рендер кастомного шаблона → отправка ботом Bitrix «Контроль звонков» (BOT_ID 15010).
// Гардрейлы: enabled (выкл из коробки), dry_run (по умолчанию), зеркало-дубль.

import { systemDb, analyticsDb } from '@/lib/db/clients';
import { effectiveRecipients, loadRecipientOverrides, type OverrideRole } from '@/lib/org/callControlScope';
import { sendCallControlBotMessage } from '@/lib/bitrix/notify';
// DEAL_URL_PREFIX живёт в callControlAdmin (клиент-безопасный модуль): страница
// отчёта импортирует его в браузерный бандл, а этот файл тянет pg/fs.
import { DEAL_URL_PREFIX, managerChatUrl } from '@/lib/bots/callControlAdmin';
import { loadStoplistHashes } from '@/features/phone-stoplist/lookup';
import { isStoplistedPhone } from '@/features/phone-stoplist/rules';

export { DEAL_URL_PREFIX };

export interface CallControlSettings {
  enabled: boolean;
  dryRun: boolean;
  mirrorBitrixUserId: string | null;
  lastProcessedEventId: number;
}

export interface CallControlRule {
  id: number;
  sortOrder: number;
  name: string;
  missedCountGte: number | null;
  minutesWithoutCallback: number | null;
  operator: 'and' | 'or';
  recipient: 'manager' | 'rop' | 'department_director' | 'company_director' | 'fixed';
  fixedBitrixUserId: string | null;
  templateId: number | null;
  isActive: boolean;
}

interface CaseRow {
  id: string;
  phone_normalized: string;
  manager_bitrix_user_id: string | null;
  deal_id: string | null;
  missed_count: number;
  first_missed_at: Date | null;
  last_missed_at: Date | null;
  last_outgoing_at: Date | null;
}

interface OrgRow {
  manager_name: string | null;
  department_id: string | null;
  department_name: string | null;
  rop_bitrix_user_id: string | null;
  rop_name: string | null;
  department_director_bitrix_user_id: string | null;
  department_director_name: string | null;
  company_director_bitrix_user_id: string | null;
}

// Телефон к каноническому виду: только цифры, ПОСЛЕДНИЕ 11 (АТС дописывает мусорные
// префиксы линий, реальный номер — хвост: жалоба Иосифа на «+024789111500177»),
// 8XXXXXXXXXX → 7XXXXXXXXXX, префикс '+'. Совпадает с форматом va.calls.phone_number.
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let digits = String(raw).replace(/\D/g, '');
  if (!digits) return null;
  if (digits.length > 11) digits = digits.slice(-11);
  if (digits.length === 11 && digits.startsWith('8')) digits = `7${digits.slice(1)}`;
  if (digits.length === 10) digits = `7${digits}`;
  return `+${digits}`;
}

// Для сообщений: +79181286521 → «+7 (918) 128-65-21» (формат старого missedcalls-бота).
export function formatPhoneDisplay(phone: string | null | undefined): string {
  const m = /^\+7(\d{3})(\d{3})(\d{2})(\d{2})$/.exec(phone ?? '');
  return m ? `+7 (${m[1]}) ${m[2]}-${m[3]}-${m[4]}` : (phone ?? '—');
}

export async function loadCallControlSettings(): Promise<CallControlSettings> {
  const db = systemDb();
  const res = await db.query(
    `SELECT enabled, dry_run, mirror_bitrix_user_id, last_processed_event_id
     FROM call_control_settings WHERE id = 1`
  );
  const r = res.rows[0];
  return {
    enabled: !!r?.enabled,
    dryRun: r ? !!r.dry_run : true,
    mirrorBitrixUserId: r?.mirror_bitrix_user_id || null,
    lastProcessedEventId: Number(r?.last_processed_event_id ?? 0),
  };
}

export function renderTemplate(body: string, vars: Record<string, string>): string {
  return body.replace(/\{(\w+)\}/g, (_, key: string) => vars[key] ?? '—');
}

// floor, не round: 19м31с — это ЕЩЁ НЕ 20 минут (инцидент 14.07 — правило «≥20»
// сработало на 19-й минуте из-за округления вверх).
function minutesBetween(from: Date, to: Date): number {
  return Math.max(0, Math.floor((to.getTime() - from.getTime()) / 60_000));
}

// Успешный исходящий = дозвонились (для резолва кейса). Порог 5с отсекает
// мгновенные сбросы, которые АТС всё равно репортит с duration 1-2с.
const SUCCESS_MIN_DURATION_SEC = 5;

// --- Синк из va.calls ---
const VA_EVENT_NAME = 'VA_CALLS_SYNC';
// Перекрытие окна курсора: строки с одинаковым created_at на границе не теряются,
// дубли отсекает unique (bitrix_call_id, event_name).
const VA_SYNC_OVERLAP_MS = 60_000;
// Сторожок свежести: порог отставания и рабочее окно МСК.
const VA_STALE_MINUTES = 60;
const WORK_HOURS_MSK: [number, number] = [9, 21];
let lastStaleWarnAt = 0; // in-memory антиспам (процесс на инстанс один)
// Возврат после простоя: разрыв курсора с va.calls больше суток → не догонять историю.
const VA_RESUME_GAP_MS = 24 * 60 * 60 * 1000;
const VA_RESUME_WINDOW_MS = 30 * 60 * 1000;
// Самый старый пропущенный, по которому ещё открываем кейс (лаг n8n/Roan бывал до 5 ч).
const VA_MISSED_MAX_AGE_MS = 6 * 60 * 60 * 1000;

function mskHour(): number {
  const msk = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Moscow' });
  return parseInt(msk.slice(11, 13), 10);
}

/**
 * Возврат после простоя бота (инцидент YC 08.10: прод ушёл на копию system от 04.08,
 * фоновые джобы выключены неделю). Если курсор отстал от va.calls больше чем на
 * VA_RESUME_GAP_MS — звонки шли, а бот лежал: прогнать эту историю значит разослать
 * лавину «срочно перезвони» по давно отработанным звонкам. Поэтому курсор → последние
 * VA_RESUME_WINDOW_MS (свежие пропущенные ещё актуальны), открытые кейсы старше окна
 * закрываются без уведомлений. Тихие выходные сюда не попадают: курсор старый, но и
 * в va.calls нового нет — сравниваем с max(created_at) va, а не с часами.
 */
async function resumeAfterDowntime(
  db: ReturnType<typeof systemDb>,
  an: ReturnType<typeof analyticsDb>,
  cursor: Date
): Promise<Date> {
  const res = await an.query(`SELECT max(created_at) AS last FROM va.calls WHERE failed_at_stage IS NULL`);
  const last: Date | null = res.rows[0]?.last ?? null;
  if (!last || last.getTime() - cursor.getTime() <= VA_RESUME_GAP_MS) return cursor;

  const resumeFrom = new Date(Date.now() - VA_RESUME_WINDOW_MS);
  const closed = await db.query(
    `UPDATE call_control_cases SET status = 'resolved', resolved_at = now(), updated_at = now()
     WHERE status = 'open' AND last_missed_at < $1`,
    [resumeFrom]
  );
  // Курсор событий — туда же: иначе накопленные за простой события вебхука (выкат
  // 14.10: ~111 тыс.) разбираются по 2000 в минуту, и свежие пропущенные ждут в
  // хвосте очереди около часа. Старые события ничего не дают: кейсов до окна нет,
  // а перезвоны всё равно ловит сверка по 48 ч (шаг 1б).
  await db.query(
    `UPDATE call_control_settings
     SET va_sync_cursor = $1,
         last_processed_event_id = GREATEST(last_processed_event_id,
           COALESCE((SELECT max(id) FROM call_events WHERE received_at < $1), 0)),
         updated_at = now()
     WHERE id = 1`,
    [resumeFrom]
  );
  console.warn(
    `[callControl] возврат после простоя: курсор ${cursor.toISOString()} → ${resumeFrom.toISOString()}, ` +
      `закрыто старых кейсов: ${closed.rowCount ?? 0} (история не эскалируется)`
  );
  return resumeFrom;
}

/** Перекладывает новые строки va.calls в call_events. Возвращает max(created_at) va. */
async function syncFromVaCalls(db: ReturnType<typeof systemDb>): Promise<Date | null> {
  const an = analyticsDb();
  const cur = await db.query(`SELECT va_sync_cursor FROM call_control_settings WHERE id = 1`);
  // Первый запуск: берём с текущего момента (историю не превращаем в эскалации).
  let cursor: Date = cur.rows[0]?.va_sync_cursor ?? new Date();
  if (Date.now() - cursor.getTime() > VA_RESUME_GAP_MS) cursor = await resumeAfterDowntime(db, an, cursor);

  const rows = await an.query(
    `SELECT bitrix_call_id, deal_id, manager_id, direction::text AS direction,
            result::text AS result, phone_number, duration_seconds, called_at, created_at
     FROM va.calls
     WHERE created_at > $1
       AND failed_at_stage IS NULL -- #10823: размеченные n8n-строки (not_cached/not_owner/contact/company) бот не видит
     ORDER BY created_at
     LIMIT 2000`,
    [new Date(cursor.getTime() - VA_SYNC_OVERLAP_MS)]
  );

  let maxCreated: Date | null = null;
  for (const r of rows.rows) {
    const direction = r.direction === 'inbound' ? 'inbound' : r.direction === 'outbound' ? 'outbound' : null;
    // Правило «без сделки — игнор» здесь избыточно (в va.calls без сделки не бывает),
    // но подстрахуемся: пропущенным считаем только missed-входящий СО сделкой.
    // Пропуск старше VA_MISSED_MAX_AGE_MS кейс не открывает: если источник (Roan, дыра
    // 31.10–11.11) дольёт старые звонки со свежим created_at, каждый такой «пропуск» уже
    // старше 30 минут и разом ушёл бы эскалацией менеджерам. Событие всё равно пишем —
    // для резолва и таймеров перезвона оно безвредно.
    const calledAt: Date | null = r.called_at ?? null;
    const tooOld = calledAt != null && Date.now() - calledAt.getTime() > VA_MISSED_MAX_AGE_MS;
    const isMissed = direction === 'inbound' && r.result === 'missed' && r.deal_id != null && !tooOld;
    await db.query(
      `INSERT INTO call_events
         (event_name, bitrix_call_id, direction, call_type_raw, phone_normalized, phone_raw,
          manager_bitrix_user_id, duration_seconds, failed_code, is_missed_inbound,
          crm_deal_id, call_started_at, raw)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (bitrix_call_id, event_name) WHERE bitrix_call_id IS NOT NULL DO NOTHING`,
      [
        VA_EVENT_NAME, r.bitrix_call_id, direction, null,
        normalizePhone(r.phone_number), r.phone_number,
        r.manager_id != null ? String(r.manager_id) : null,
        r.duration_seconds, r.result, isMissed, r.deal_id, r.called_at,
        JSON.stringify({ source: 'va.calls', result: r.result }),
      ]
    );
    maxCreated = r.created_at;
  }
  if (maxCreated) {
    await db.query(`UPDATE call_control_settings SET va_sync_cursor = $1, updated_at = now() WHERE id = 1`, [maxCreated]);
  }
  return maxCreated;
}

/** Сторожок: va.calls отстаёт > часа в рабочее время → warn в зеркало (раз в час). */
async function warnIfVaStale(mirrorBitrixUserId: string | null): Promise<void> {
  const h = mskHour();
  if (h < WORK_HOURS_MSK[0] || h >= WORK_HOURS_MSK[1]) return;
  if (Date.now() - lastStaleWarnAt < 60 * 60 * 1000) return;
  try {
    const an = analyticsDb();
    const res = await an.query(`SELECT max(created_at) AS last FROM va.calls WHERE failed_at_stage IS NULL`);
    const last: Date | null = res.rows[0]?.last ?? null;
    const staleMin = last ? Math.round((Date.now() - last.getTime()) / 60_000) : Infinity;
    if (staleMin <= VA_STALE_MINUTES) return;
    lastStaleWarnAt = Date.now();
    console.warn(`[callControl] va.calls отстаёт на ${staleMin} мин — бот слеп до восстановления пайплайна`);
    if (mirrorBitrixUserId) {
      await sendCallControlBotMessage(
        mirrorBitrixUserId,
        `[СТОРОЖОК] va.calls не обновлялась ${staleMin} мин (рабочее время). ` +
          `Пайплайн n8n, похоже, стоит — бот «Контроль звонков» не видит новые звонки, пропущенные копятся без уведомлений.`
      );
    }
  } catch (e) {
    console.warn('[callControl] сторожок свежести не отработал:', e instanceof Error ? e.message : e);
  }
}

// TTL сырых событий: вебхук может лить и лишние типы (CALLINIT/CALLSTART, CRM-события),
// БД system не должна расти бесконтрольно (требование Иосифа, 13.07). Кейсы/доставки
// не трогаем — это рабочая история бота, она на порядки меньше.
const EVENTS_TTL_DAYS = 7;

/** Полный цикл. Возвращает краткую сводку для лога. */
export async function runCallControlCycle(): Promise<string> {
  const db = systemDb();

  // Чистка ДО гейта enabled: события копятся вебхуком независимо от того, включён ли бот.
  await db.query(`DELETE FROM call_events WHERE received_at < now() - interval '${EVENTS_TTL_DAYS} days'`);

  const settings = await loadCallControlSettings();
  if (!settings.enabled) return 'disabled';

  // --- 0. Синк источника: va.calls → call_events. Падение Мишиной БД не роняет
  // цикл (уже принятые события продолжают эскалироваться), но сторожок доложит.
  try {
    await syncFromVaCalls(db);
  } catch (e) {
    console.warn('[callControl] синк va.calls не удался:', e instanceof Error ? e.message : e);
  }
  await warnIfVaStale(settings.mirrorBitrixUserId);
  // Синк мог перемотать курсор событий (возврат после простоя) — перечитываем.
  {
    const r = await db.query(`SELECT last_processed_event_id FROM call_control_settings WHERE id = 1`);
    settings.lastProcessedEventId = Number(r.rows[0]?.last_processed_event_id ?? settings.lastProcessedEventId);
  }

  // --- 1. Обработка новых событий (по курсору, в порядке id). ГИБРИД (инцидент
  // 14.07, ложное уведомление успевшему менеджеру): ПРОПУЩЕННЫЕ — только из синка
  // va.calls (фильтр «со сделкой» + deal_id), а ИСХОДЯЩИЕ — из ОБОИХ источников:
  // вебхук Bitrix даёт реалтайм (INIT приходит через секунду после набора), va —
  // дублирует с лагом. Дубль-обработка одного звонка безопасна: таймер — GREATEST,
  // резолв идемпотентен. Прочие вебхук-события (входящие) в кейсы не попадают.
  const events = await db.query(
    `SELECT id, event_name, direction, phone_normalized, manager_bitrix_user_id,
            duration_seconds, is_missed_inbound, crm_deal_id, call_started_at, received_at
     FROM call_events
     WHERE id > $1 AND phone_normalized IS NOT NULL
       AND (event_name = '${VA_EVENT_NAME}' OR direction = 'outbound')
     ORDER BY id
     LIMIT 2000`,
    [settings.lastProcessedEventId]
  );

  let opened = 0;
  let resolved = 0;
  for (const ev of events.rows) {
    const at: Date = ev.call_started_at ?? ev.received_at;
    if (ev.is_missed_inbound && ev.event_name === VA_EVENT_NAME) {
      // Пропущенный входящий: открыть/пополнить кейс (телефон+менеджер).
      await db.query(
        `INSERT INTO call_control_cases
           (phone_normalized, manager_bitrix_user_id, deal_id, missed_count, first_missed_at, last_missed_at)
         VALUES ($1, $2, $3, 1, $4, $4)
         ON CONFLICT (phone_normalized, manager_bitrix_user_id) WHERE status = 'open'
         DO UPDATE SET
           missed_count = call_control_cases.missed_count + 1,
           last_missed_at = GREATEST(call_control_cases.last_missed_at, EXCLUDED.last_missed_at),
           deal_id = COALESCE(call_control_cases.deal_id, EXCLUDED.deal_id),
           updated_at = now()`,
        [ev.phone_normalized, ev.manager_bitrix_user_id ?? '', ev.crm_deal_id, at]
      );
      opened++;
    } else if (ev.direction === 'inbound' && !ev.is_missed_inbound && (ev.duration_seconds ?? 0) >= SUCCESS_MIN_DURATION_SEC) {
      // Клиент сам дозвонился и поговорил — контакт состоялся, кейсы закрываются
      // (кейс 1782db96, 14.07: клиент дозвонился в 10:01, а бот в 10:28 всё равно
      // отправил «срочно перезвони»).
      const r = await db.query(
        `UPDATE call_control_cases
         SET status = 'resolved', resolved_at = $2, resolved_call_event_id = $3, updated_at = now()
         WHERE phone_normalized = $1 AND status = 'open'`,
        [ev.phone_normalized, at, ev.id]
      );
      resolved += r.rowCount ?? 0;
    } else if (ev.direction === 'outbound') {
      // Любая попытка исходящего — обновляет таймер «без исходящего» по всем
      // открытым кейсам этого телефона (перезвонить может и коллега).
      await db.query(
        `UPDATE call_control_cases
         SET last_outgoing_at = GREATEST(COALESCE(last_outgoing_at, 'epoch'::timestamptz), $2), updated_at = now()
         WHERE phone_normalized = $1 AND status = 'open'`,
        [ev.phone_normalized, at]
      );
      // Успешный исходящий — резолвит кейсы по телефону.
      if ((ev.duration_seconds ?? 0) >= SUCCESS_MIN_DURATION_SEC) {
        const r = await db.query(
          `UPDATE call_control_cases
           SET status = 'resolved', resolved_at = $2, resolved_call_event_id = $3, updated_at = now()
           WHERE phone_normalized = $1 AND status = 'open'`,
          [ev.phone_normalized, at, ev.id]
        );
        resolved += r.rowCount ?? 0;
      }
    }
  }
  if (events.rows.length > 0) {
    await db.query(
      `UPDATE call_control_settings SET last_processed_event_id = $1, updated_at = now() WHERE id = 1`,
      [events.rows[events.rows.length - 1].id]
    );
  }

  // --- 1б. Сверка-ретроспектива (кейс 1782db96, 14.07): события приходят в
  // ПРОИЗВОЛЬНОМ порядке (va отдала перезвон РАНЬШЕ самого пропущенного, лаг 31 мин)
  // — последовательный курсор такое не ловит: перезвон обработан, когда кейса ещё
  // не было. Поэтому каждый тик, ДО оценки правил, идемпотентная сверка по всей
  // недавней истории call_events (оба источника): состоявшийся контакт (исходящий
  // ≥5с ИЛИ отвеченный входящий ≥5с) после последнего пропуска → кейс резолвится;
  // любая исходящая попытка после пропуска → обновляет last_outgoing_at.
  const reconciled = await db.query(
    `WITH contacts AS (
       SELECT phone_normalized, max(COALESCE(call_started_at, received_at)) AS at
       FROM call_events
       WHERE received_at > now() - interval '48 hours'
         AND duration_seconds >= ${SUCCESS_MIN_DURATION_SEC}
         AND (direction = 'outbound' OR (direction = 'inbound' AND NOT is_missed_inbound))
       GROUP BY phone_normalized
     )
     UPDATE call_control_cases c
     SET status = 'resolved', resolved_at = s.at, updated_at = now()
     FROM contacts s
     WHERE c.status = 'open' AND c.phone_normalized = s.phone_normalized
       AND s.at >= c.last_missed_at`
  );
  resolved += reconciled.rowCount ?? 0;
  await db.query(
    `WITH attempts AS (
       SELECT phone_normalized, max(COALESCE(call_started_at, received_at)) AS at
       FROM call_events
       WHERE received_at > now() - interval '48 hours' AND direction = 'outbound'
       GROUP BY phone_normalized
     )
     UPDATE call_control_cases c
     SET last_outgoing_at = s.at, updated_at = now()
     FROM attempts s
     WHERE c.status = 'open' AND c.phone_normalized = s.phone_normalized
       AND s.at >= c.last_missed_at
       AND (c.last_outgoing_at IS NULL OR s.at > c.last_outgoing_at)`
  );

  // --- 2. Оценка правил по открытым кейсам ---
  const [rulesRes, templatesRes, casesRes] = await Promise.all([
    db.query(
      `SELECT id, sort_order, name, missed_count_gte, minutes_without_callback, operator,
              recipient, fixed_bitrix_user_id, template_id, is_active
       FROM call_control_rules WHERE is_active ORDER BY sort_order, id`
    ),
    db.query(`SELECT id, body FROM call_control_templates`),
    db.query(
      `SELECT id, phone_normalized, manager_bitrix_user_id, deal_id, missed_count,
              first_missed_at, last_missed_at, last_outgoing_at
       FROM call_control_cases WHERE status = 'open'`
    ),
  ]);
  const templateById = new Map<number, string>(templatesRes.rows.map((t) => [t.id, t.body]));
  const cases: CaseRow[] = casesRes.rows;
  if (cases.length === 0) return `events=${events.rows.length} opened+=${opened} resolved=${resolved} cases=0`;

  // Обогащение сделкой из Мишиной va.calls по номеру телефона (Bitrix-вебхук ссылку
  // на сделку не шлёт, а дёргать Bitrix REST запрещено — решение Иосифа 13.07).
  // va.calls наполняется с лагом в часы, поэтому: в первом уведомлении (30 мин)
  // сделки может не быть — она подтянется к моменту следующих эскалаций.
  // Номер из стоп-листа (посредник, один номер у многих клиентов — 21.12): «последний звонок с номером» указывает на
  // случайного клиента, сделку по номеру не подставляем — кейс остаётся без сделки.
  const stoplist = await loadStoplistHashes();
  const needDeal = cases.filter((c) => !c.deal_id && !isStoplistedPhone(c.phone_normalized, stoplist));
  if (needDeal.length > 0) {
    try {
      const an = analyticsDb();
      const found = await an.query(
        `SELECT DISTINCT ON (phone_number) phone_number, deal_id
         FROM va.calls
         WHERE phone_number = ANY($1) AND deal_id IS NOT NULL AND failed_at_stage IS NULL
         ORDER BY phone_number, called_at DESC`,
        [needDeal.map((c) => c.phone_normalized)]
      );
      const dealByPhone = new Map<string, string>(found.rows.map((r) => [r.phone_number, String(r.deal_id)]));
      for (const c of needDeal) {
        const dealId = dealByPhone.get(c.phone_normalized);
        if (!dealId) continue;
        c.deal_id = dealId;
        await db.query(`UPDATE call_control_cases SET deal_id = $2, updated_at = now() WHERE id = $1`, [c.id, dealId]);
      }
    } catch (e) {
      // Недоступность Мишиной БД не должна останавливать эскалацию — шлём без сделки.
      console.warn('[callControl] обогащение сделкой из va.calls не удалось:', e instanceof Error ? e.message : e);
    }
  }

  // Оргиерархия одним запросом по всем менеджерам открытых кейсов.
  const managerIds = [...new Set(cases.map((c) => c.manager_bitrix_user_id).filter(Boolean))] as string[];
  const orgByManager = new Map<string, OrgRow>();
  if (managerIds.length > 0) {
    const org = await db.query(
      `SELECT manager_bitrix_user_id, manager_name, department_id, department_name,
              rop_bitrix_user_id, rop_name,
              department_director_bitrix_user_id, department_director_name,
              company_director_bitrix_user_id
       FROM org_resolved_hierarchy
       WHERE manager_bitrix_user_id = ANY($1) AND is_active`,
      [managerIds]
    );
    for (const row of org.rows) orgByManager.set(row.manager_bitrix_user_id, row);
  }

  // Ручные переопределения получателей по отделам (миграция 100): если для
  // (отдел менеджера, роль) назначен человек — шлём ему в обход оргструктуры.
  // С миграции 273 на (отдел, роль) может быть НЕСКОЛЬКО ручных получателей — шлём каждому.
  const overrideByDeptRole = await loadRecipientOverrides();
  // Имена получателей для зеркала/доставок — тоже из org_resolved_hierarchy.
  const nameByUserId = new Map<string, string>();
  {
    const ids = new Set<string>();
    for (const o of orgByManager.values()) {
      for (const id of [o.rop_bitrix_user_id, o.department_director_bitrix_user_id, o.company_director_bitrix_user_id]) {
        if (id) ids.add(id);
      }
    }
    for (const list of overrideByDeptRole.values()) for (const id of list) ids.add(id);
    for (const r of rulesRes.rows) if (r.fixed_bitrix_user_id) ids.add(r.fixed_bitrix_user_id);
    if (ids.size > 0) {
      const res = await db.query(
        `SELECT DISTINCT manager_bitrix_user_id, manager_name FROM org_resolved_hierarchy
         WHERE manager_bitrix_user_id = ANY($1)`,
        [[...ids]]
      );
      for (const r of res.rows) if (r.manager_name) nameByUserId.set(r.manager_bitrix_user_id, r.manager_name);
    }
  }

  const now = new Date();

  // Гейт данных для МИНУТНЫХ правил (гонка 14.07: перезвон был, но данные о нём
  // опоздали). «Не перезвонил» можно утверждать, если: вебхук жив (события идут —
  // попытка исходящего была бы видна через секунды) ИЛИ va-фронтир (max время
  // звонка в синке) перевалил за дедлайн — все звонки до дедлайна уже в базе.
  // Ночью оба источника молчат → минутные правила ждут утра (и это правильно).
  const [webhookLast, vaFrontierRes] = await Promise.all([
    db.query(`SELECT max(received_at) AS last FROM call_events WHERE event_name <> '${VA_EVENT_NAME}'`),
    db.query(`SELECT max(call_started_at) AS frontier FROM call_events WHERE event_name = '${VA_EVENT_NAME}'`),
  ]);
  const WEBHOOK_FRESH_MS = 15 * 60 * 1000;
  const webhookFresh =
    webhookLast.rows[0]?.last != null &&
    now.getTime() - new Date(webhookLast.rows[0].last).getTime() < WEBHOOK_FRESH_MS;
  const vaFrontier: Date | null = vaFrontierRes.rows[0]?.frontier ?? null;

  let sent = 0;
  for (const c of cases) {
    const org = c.manager_bitrix_user_id ? orgByManager.get(c.manager_bitrix_user_id) : undefined;
    const minutesSince = c.last_missed_at ? minutesBetween(c.last_missed_at, now) : 0;
    // Диалог с менеджером кейса (в кейсе id может быть пустой строкой — см. INSERT выше).
    const caseManagerChatUrl = managerChatUrl(c.manager_bitrix_user_id);

    // Эффективные РОП/директор отдела менеджера: ручное назначение по отделу
    // (миграция 100) имеет приоритет НАД оргструктурой — и для маршрутизации,
    // и для плейсхолдеров {rop_name}/{director_name} (решение Иосифа 14.07).
    // Ручных может быть несколько (миграция 273) — имена в плейсхолдерах через запятую.
    const manualNames = (role: OverrideRole): string | null => {
      const list = org?.department_id ? overrideByDeptRole.get(`${org.department_id}:${role}`) : undefined;
      return list?.length ? list.map((id) => nameByUserId.get(id) ?? id).join(', ') : null;
    };
    const effRopIds = effectiveRecipients(overrideByDeptRole, org?.department_id, 'rop', org?.rop_bitrix_user_id);
    const effRopName = manualNames('rop') ?? org?.rop_name ?? null;
    const effDirectorIds = effectiveRecipients(overrideByDeptRole, org?.department_id, 'department_director', org?.department_director_bitrix_user_id);
    const effDirectorName = manualNames('department_director') ?? org?.department_director_name ?? null;

    for (const rule of rulesRes.rows as Array<Record<string, unknown>>) {
      const missedGte = rule.missed_count_gte as number | null;
      const minutesGte = rule.minutes_without_callback as number | null;
      if (missedGte == null && minutesGte == null) continue; // пустое правило

      const condCount = missedGte == null ? null : c.missed_count >= missedGte;
      // Минутное условие (семантика старого missedcalls-бота): N минут без исходящей
      // ПОПЫТКИ после пропуска. Менеджер набрал клиента — правило молчит (кейс при
      // этом закрывается только УСПЕШНЫМ дозвоном ≥5с). Плюс гейт данных: шлём,
      // только когда источники позволяют утверждать «не перезвонил» (см. выше).
      let condTime: boolean | null = null;
      if (minutesGte != null) {
        const noAttemptSinceMiss =
          c.last_outgoing_at == null ||
          (c.last_missed_at != null && c.last_outgoing_at < c.last_missed_at);
        const deadline = c.last_missed_at
          ? new Date(c.last_missed_at.getTime() + minutesGte * 60_000)
          : null;
        const dataGateOk = webhookFresh || (vaFrontier != null && deadline != null && vaFrontier >= deadline);
        condTime = minutesSince >= minutesGte && noAttemptSinceMiss && dataGateOk;
      }
      const conds = [condCount, condTime].filter((v): v is boolean => v !== null);
      const fired = rule.operator === 'or' ? conds.some(Boolean) : conds.every(Boolean);
      if (!fired) continue;

      // Получатель по уровню правила (эффективные РОП/директор — см. выше).
      const kind = rule.recipient as CallControlRule['recipient'];
      let recipientIds: Array<string | null> = [];
      if (kind === 'manager') recipientIds = [c.manager_bitrix_user_id];
      else if (kind === 'rop') recipientIds = effRopIds;
      else if (kind === 'department_director') recipientIds = effDirectorIds;
      else if (kind === 'company_director') recipientIds = [org?.company_director_bitrix_user_id ?? null];
      else if (kind === 'fixed') recipientIds = [(rule.fixed_bitrix_user_id as string | null) ?? null];
      // Никого не нашли — одна доставка с recipient=null: в журнале будет «получатель не разрешился».
      if (recipientIds.length === 0) recipientIds = [null];

      for (const recipientId of recipientIds) {

      const recipientName =
        (recipientId && nameByUserId.get(recipientId)) ||
        (kind === 'manager' ? org?.manager_name ?? null : null) ||
        recipientId || '—';

      // Ссылка на диалог с менеджером нужна тому, КОМУ эскалировали (РОП, директор,
      // собственник, fixed): чтобы написать «возьми трубку» в один клик. Самому
      // менеджеру ссылка на чат с собой бессмысленна — там '—'.
      const chatUrlForRecipient =
        caseManagerChatUrl && kind !== 'manager' && recipientId !== c.manager_bitrix_user_id
          ? caseManagerChatUrl
          : null;

      // Ссылку не вешаем отдельным пунктом — прячем в САМО ИМЯ менеджера BB-кодом
      // Битрикса (решение Иосифа 04.08, после боевой проверки: строка «Написать
      // менеджеру: <url>» выглядела приблудой). Шаблоны не трогаем: везде, где стоит
      // {manager_name}, руководитель получает кликабельное имя, ведущее в чат с ним.
      // Менеджеру самому себе — обычный текст, без ссылки.
      const managerDisplay = org?.manager_name ?? c.manager_bitrix_user_id ?? '—';

      const body = templateById.get(rule.template_id as number) ?? '';
      const message = renderTemplate(body, {
        manager_name: chatUrlForRecipient
          ? `[URL=${chatUrlForRecipient}]${managerDisplay}[/URL]`
          : managerDisplay,
        department: org?.department_name ?? '—',
        rop_name: effRopName ?? '—',
        director_name: effDirectorName ?? '—',
        phone: formatPhoneDisplay(c.phone_normalized),
        deal_url: c.deal_id ? `${DEAL_URL_PREFIX}${c.deal_id}/` : '—',
        missed_count: String(c.missed_count),
        minutes: String(minutesSince),
        case_id: c.id,
        recipient_name: recipientName,
        // Голый URL — на случай, если в шаблоне захочется своя формулировка.
        manager_chat_url: chatUrlForRecipient ?? '—',
      });

      // Уникальность (case_id, rule_id, получатель) — миграция 273: правило по кейсу срабатывает один раз на каждого получателя. Вставка
      // ДО отправки — при гонке двух тиков второй просто не пройдёт по конфликту.
      const ins = await db.query(
        `INSERT INTO call_control_deliveries
           (case_id, rule_id, recipient_kind, recipient_bitrix_user_id, recipient_name, message, dry_run)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (case_id, rule_id, (COALESCE(recipient_bitrix_user_id, ''))) DO NOTHING
         RETURNING id`,
        [c.id, rule.id, kind, recipientId, recipientName, message, settings.dryRun]
      );
      if (ins.rowCount === 0) continue; // этому получателю по этому правилу уже слали

      let sendError: string | null = null;
      if (!settings.dryRun) {
        if (!recipientId || !body) {
          sendError = !body ? 'шаблон не задан' : 'получатель не разрешился (нет в оргструктуре)';
        } else {
          try {
            // Канал может быть выключен в «Настройки → Боты». Раньше это
            // выглядело в журнале как успешная доставка — теперь пишем причину,
            // иначе «почему не пришло» опять придётся выяснять по логам сервера.
            const delivered = await sendCallControlBotMessage(recipientId, message);
            if (delivered) sent++;
            else sendError = 'канал «Контроль звонков» выключен в настройках — не отправлено';
          } catch (e) {
            sendError = e instanceof Error ? e.message : String(e);
          }
        }
      }

      // Зеркало-дубль (как у старого бота): и в dry_run тоже — это способ обкатки.
      let mirrored = false;
      if (settings.mirrorBitrixUserId) {
        const mirrorMsg =
          `[Дубль уведомления${settings.dryRun ? ', DRY RUN — получателю НЕ отправлено' : ''}]\n` +
          `Основной получатель: ${recipientName} (${kind})\nCase ID: ${c.id}\n\n${message}`;
        try {
          await sendCallControlBotMessage(settings.mirrorBitrixUserId, mirrorMsg);
          mirrored = true;
        } catch (e) {
          sendError = sendError ?? `зеркало: ${e instanceof Error ? e.message : String(e)}`;
        }
      }

      await db.query(
        `UPDATE call_control_deliveries SET mirrored = $2, error = $3 WHERE id = $1`,
        [ins.rows[0].id, mirrored, sendError]
      );
      }
    }
  }

  return `events=${events.rows.length} opened+=${opened} resolved=${resolved} cases=${cases.length} sent=${sent}`;
}
