// Вызов Bitrix24 REST API через инкаминг-вебхуки. Два разных вебхука с разными
// правами: BITRIX_WEBHOOK_URL (CRM, только чтение — см. scripts/bitrix_backfill.mjs)
// и BITRIX_BOT_WEBHOOK_URL (создан отдельно под "Информировать сотрудников в чате",
// права "Создание и управление Чат-ботами (imbot)").
import type { BotMessageMeta } from '@/lib/activity/botLog';
import { noteQueryLimit } from './restLimiter';

// Счётчик запросов к Битриксу (владелец 23.10: «дёргать как можно меньше» — сначала измерить).
// Redis-хэш на час МСК: поле `<метод>` — HTTP-вызовов, `<метод>#cmd` — команд внутри batch,
// `<метод>#err` — ошибок. Живёт 14 дней, переживает деплои; смотреть — «Настройки → Битрикс-диагностика».
// Ошибки самого счётчика глотаются: он не должен ронять вызов.
export const BX_STATS_PREFIX = 'bx:calls:';
export function bxStatsHour(ms = Date.now()): string {
  return new Date(ms + 3 * 3600_000).toISOString().slice(0, 13).replace('T', ' ');
}
function countBx(method: string, params: Record<string, unknown>, failed: boolean): void {
  void (async () => {
    try {
      const { getRedis } = await import('@/lib/cache/redis');
      const r = getRedis();
      if (!r) return;
      const key = `${BX_STATS_PREFIX}${bxStatsHour()}`;
      const cmds = method === 'batch' && params.cmd && typeof params.cmd === 'object' ? Object.keys(params.cmd as object).length : 1;
      const m = r.multi().hincrby(key, method, 1).hincrby(key, `${method}#cmd`, cmds);
      if (failed) m.hincrby(key, `${method}#err`, 1);
      await m.expire(key, 14 * 86400).exec();
    } catch { /* счётчик не важнее вызова */ }
  })();
}

export async function bx(webhookUrl: string, method: string, params: Record<string, unknown>) {
  const webhook = webhookUrl.replace(/\/+$/, '');
  if (!webhook) throw new Error('Bitrix webhook URL не задан');

  const MAX = 3;
  let lastError: Error | null = null;
  for (let attempt = 1; attempt <= MAX; attempt++) {
    try {
      const res = await fetch(`${webhook}/${method}.json`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
        // 60с (было 15): mlt.sales.list за месяц отдаёт ~10 МБ — на 15 секундах
        // большой ответ мог не долиться (реальный пропуск отчёта 30.07).
        signal: AbortSignal.timeout(60_000),
      });
      const body = await res.json().catch(() => null);
      countBx(method, params, !(res.ok && body && !body.error));
      if (res.ok && body && !body.error) return body;

      // HTTP 200, но тело не распарсилось — оборванный/битый ответ (Битрикс режет
      // многомегабайтные payload'ы под нагрузкой). Это ТРАНЗИЕНТНАЯ ошибка: раньше
      // код считал её фатальной («Bitrix mlt.sales.list: HTTP 200») и не повторял —
      // из-за этого 30.07 потерялся ежедневный отчёт.
      const truncated = res.ok && body === null;
      const code = body?.error || (truncated ? 'BROKEN_RESPONSE' : `HTTP ${res.status}`);
      if (code === 'ACCESS_DENIED') {
        throw new Error(
          `Bitrix отказал в доступе к ${method} — у вебхука нет нужных прав. Проверьте настройки вебхука в Bitrix24.`
        );
      }
      // Общий лимитер (lib/bitrix/restLimiter.ts): превышение лимита от любого вызова ставит фоновых потребителей на паузу.
      if (code === 'QUERY_LIMIT_EXCEEDED') noteQueryLimit();
      const retryable = code === 'QUERY_LIMIT_EXCEEDED' || code === 'BROKEN_RESPONSE' || res.status >= 500;
      if (!retryable) throw new Error(`Bitrix ${method}: ${code} ${body?.error_description || ''}`);
      lastError = new Error(`Bitrix ${method}: ${code} после ${MAX} попыток`);
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('Bitrix')) throw e;
      countBx(method, params, true); // сеть/таймаут — ответа не было, но запрос ушёл
      lastError = e instanceof Error ? e : new Error(String(e));
    }
    if (attempt < MAX) await new Promise((r) => setTimeout(r, 1500));
  }
  throw lastError ?? new Error(`Bitrix ${method}: не удалось выполнить запрос`);
}

// Кнопки под сообщением бота. Клик приходит как ONIMCOMMANDADD — команда обязана быть
// зарегистрирована через imbot.command.register (для чатов по сделкам это 'bind_deal').
export interface BotKeyboardButton {
  TEXT: string;
  COMMAND: string;
  COMMAND_PARAMS: string;
  DISPLAY?: 'LINE' | 'BLOCK';
  BG_COLOR?: string;
  TEXT_COLOR?: string;
}

/** Возвращает id отправленного сообщения (нужен для корреляции ответов по REPLY_ID). */
// ── ПОКАНАЛЬНАЯ ГЛУШИЛКА (задача 09.08.2026) ────────────────────────────────
// Было: один флаг `BOT_SEND_ENABLED` в env — не задан, значит молчит ВСЁ, кроме
// ежедневных отчётов. Под это «всё» попал и «Контроль звонков», который к
// геймификации отношения не имеет, а поменять что-либо можно было только
// правкой start.sh с рестартом.
//
// Стало: у каждого отправителя канал, у каждого канала флажок в `bot_channels`,
// правится в админке. Разбиение ПО СМЫСЛУ, а не по ботам: у «Аналитика» под
// одним ботом живут и отчёт владельцу, и «ты получил награду», и вопрос РОПа по
// сделке — глушить их одним рубильником значило терять нужное вместе с ненужным.
//
// Два правила, которые важно не потерять при правках:
//   1. Канал указывает ВЫЗЫВАЮЩИЙ, а дефолт — 'gamification' (самый глухой из
//      реально используемых). Забытый канал в новом коде должен молчать, а не
//      прорываться наружу.
//   2. Не смогли прочитать настройки (БД недоступна, миграции нет) — считаем
//      канал ВЫКЛЮЧЕННЫМ. Fail-safe в сторону тишины, а не рассылки.
//
// `BOT_SEND_ENABLED=1` остаётся аварийным «включить всё» поверх БД: если
// админка недоступна, а разослать надо. Обратного (`=0`) намеренно нет —
// выключить всё можно флажками, и одно место управления лучше двух.
// С 09.09.2026 (задача владельца «каждую функцию бота включать, настраивать и
// выключать») строка bot_channels = ОДНА ФУНКЦИЯ, а не смысловая группа: ключ
// передаёт вызывающий, и он же виден владельцу в «Настройки → Боты → Аналитик».
// Все функции после миграции 181 выключены — включает владелец руками.
export const BOT_FUNCTION_KEYS = [
  'invite_link', 'direct_access_link', 'widget_script',
  'daily_moscow_report', 'daily_os_teams_report', 'report_schedules', 'weekly_weather',
  'manager_digest_daily', 'manager_digest_weekly', 'rop_digest', 'advice_feedback', 'scenarios',
  'gamification', 'deal_chats', 'repeat_tasks', 'repeat_morning',
  'how_are_we', 'b24_diag_alerts',
  // Сторож систем (ТЗ владельца 28.09): утренняя сводка «всё работает» + срочное
  // сообщение о новой поломке. Включён по умолчанию — выключенный сторож бесполезен.
  'system_health',
  // Канбан запросов логистам (S2, 19.11): менеджеру — «запрос ушёл / дополни черновик» по роботу стадии.
  // Миграция 271, выключено по умолчанию.
  'logist_requests',
  // S5 (19.11): логистам очереди — новый запрос / горит SLA / возврат / чат; РОПу — просрочка. Миграция 272, выключено.
  'logist_requests_staff',
  // «Увольнятор» (24.11): инициатору — итог прогона. Миграция 287, включено (сообщение только тому, кто запустил).
  'dismissal',
  // «Большой брат», сторож МОПов (25.11): «N часов нет звонков, движения сделок и задач». Миграция 295, включено —
  // свои enabled/dry_run у сторожа (/big-brother/watch).
  'idle_watch',
  // «Большой брат», дайджест директору (26.11, поток G): понедельник утром, только отклонения. Миграция 298, выключено;
  // получатели и режим «предпросмотр» — config, правится на /big-brother/signals.
  'big_brother_digest',
  // Задачник: «вам назначен тест» (26.11). Миграция 300, включено — пишет только назначенному менеджеру.
  'tasker_tests',
  // Задачник: менеджеру — «с вами работа (Практика/занятие) с–по», перенос, отмена, смена темы, напоминание (собрание 26.11).
  // Миграция 302, включено — пишет только самому менеджеру.
  'tasker_manager_notify',
  // Задачник: исполнителю (РОП/тренер) — «когда возьмёте в работу?», утренний список «сегодня с кем работа», «сегодня срок»
  // (собрание 30.11, п.3). Миграция 305, включено — пишет только исполнителю своих задач.
  'tasker_executor_notify',
  // Задачник: опрос участников-менеджеров после планёрки (ТЗ 30.11 п.8, решение владельца 01.12). Миграция 307, ВЫКЛЮЧЕНО —
  // включает владелец после проверки; организатору не пишет.
  'tasker_meeting_polls',
  // «Висяки» канбана РОПа (контроль циклов, 01.12): директору — отчёт по РОПам 12:15/16:15/17:45. Миграция 310, ВЫКЛЮЧЕНО;
  // config { recipients, mode: preview|live, previewTo } — preview уходит только владельцу.
  'rop_cycles',
  // «Большой чек по газобетону» (14.12): исполнителю — «новый большой чек по газобетону» со ссылкой на задачу Задачника.
  // Миграция 327, включено (формат согласован владельцем) — пишет только исполнителю из tasker_settings.big_gasbeton.
  'big_gasbeton',
  // Стоп-лист номеров (21.12): новая карточка контакта/компании с номером из crm_phone_stoplist → Осипову и Коваленко
  // (config.recipients). Миграция 338, включено (решение владельца). features/phone-stoplist.
  'phone_stoplist',
] as const;
export type BotChannel = (typeof BOT_FUNCTION_KEYS)[number];

/** Настройки функции: получатели (bitrix id) и час МСК — что именно значат поля,
 *  решает функция-потребитель; пустые значения = прежнее поведение (env/константы). */
export interface BotFunctionConfig {
  recipients?: string[];
  hour?: number;
}
interface BotFunctionRow { enabled: boolean; config: BotFunctionConfig }

// Общий рубильник «Аналитика» (bot_settings.killed, миграция 183; панель
// /settings/bots/analitik, кнопка «Вырубить бота»): true — молчит ВСЁ, сколько бы
// функций ни было включено. Живёт в том же кэше, что реестр функций.
let _killed = false;

let _channelCache: { map: Map<string, BotFunctionRow>; at: number } | null = null;
const CHANNEL_CACHE_TTL_MS = 30_000;

/** Сбросить кэш функций — зовётся из админки сразу после сохранения, чтобы
 *  владелец увидел эффект переключателя, а не ждал 30 секунд. */
export function invalidateBotChannelCache(): void { _channelCache = null; }

async function loadFunctions(): Promise<Map<string, BotFunctionRow> | null> {
  if (_channelCache && Date.now() - _channelCache.at < CHANNEL_CACHE_TTL_MS) return _channelCache.map;
  const map = new Map<string, BotFunctionRow>();
  try {
    // Динамический импорт: notify.ts тянут и сборщики, которым пул БД не нужен.
    const { systemDb } = await import('@/lib/db/clients');
    const r = await systemDb().query<{ key: string; enabled: boolean; config: BotFunctionConfig | null }>(
      'SELECT key, enabled, config FROM bot_channels',
    );
    for (const row of r.rows) map.set(row.key, { enabled: row.enabled, config: row.config ?? {} });
    // Колонка появилась миграцией 183; до неё — считаем «не вырублен» (реестр
    // функций и так всё режет), чтобы отсутствие колонки не глушило бота молча.
    const k = await systemDb().query<{ killed: boolean }>('SELECT killed FROM bot_settings WHERE id = 1').catch(() => null);
    _killed = k?.rows[0]?.killed ?? false;
    _channelCache = { map, at: Date.now() };
    return map;
  } catch {
    // Миграции нет или БД недоступна — молчим. Кэш НЕ ставим: иначе при разовом
    // сбое связи бот замолчал бы на полминуты уже после починки.
    return null;
  }
}

/** Настройки функции для её потребителя (получатели ежедневных отчётов и т.п.).
 *  Недоступная БД → {} — вызывающий падает на свой прежний дефолт. */
export async function getBotFunctionConfig(channel: BotChannel): Promise<BotFunctionConfig> {
  const map = await loadFunctions();
  return map?.get(channel)?.config ?? {};
}

/** Включена ли функция. Экспорт — для джоб, которые дорого СЧИТАТЬ (дайджесты,
 *  отчёты) и незачем считать, если отправка всё равно заглушена. */
export async function channelEnabled(channel: BotChannel): Promise<boolean> {
  const map = await loadFunctions();
  // Общий рубильник сильнее аварийного env: «Вырубить бота» из панели обязано
  // работать и когда на сервере поднят BOT_SEND_ENABLED=1.
  if (map && _killed) return false;
  if (process.env.BOT_SEND_ENABLED === '1') return true;   // аварийное «включить всё»
  return map?.get(channel)?.enabled ?? false;
}

/** Состояние общего рубильника — для панели (после loadFunctions актуально). */
export async function isBotKilled(): Promise<boolean> {
  await loadFunctions();
  return _killed;
}

export async function sendBitrixBotMessage(
  bitrixUserId: string,
  message: string,
  keyboard?: BotKeyboardButton[],
  channel: BotChannel = 'gamification',
  meta?: BotMessageMeta,
): Promise<number> {
  if (!(await channelEnabled(channel))) {
    console.warn(`[bot] канал «${channel}» выключен: сообщение для ${bitrixUserId} не отправлено, ${message.length} симв.`);
    void import('@/lib/activity/botLog').then(m => m.openBotMessage(channel, bitrixUserId, meta, false, 'disabled')).catch(() => null);
    return 0;
  }
  const webhook = process.env.BITRIX_BOT_WEBHOOK_URL || '';
  const botId = process.env.BITRIX_BOT_ID || '';
  const clientId = process.env.BITRIX_BOT_CLIENT_ID || '';
  if (!webhook || !botId || !clientId) {
    throw new Error('BITRIX_BOT_WEBHOOK_URL/BITRIX_BOT_ID/BITRIX_BOT_CLIENT_ID не заданы — бот "Аналитик" ещё не зарегистрирован');
  }
  // Журнал «Большого брата» (bot_message_log, миграция 297): ссылки Монолитики получают ?src=bot&m=<id>.
  const { withBotLog } = await import('@/lib/activity/botLog');
  return withBotLog(channel, bitrixUserId, message, false, meta, async text => {
    const body = await bx(webhook, 'imbot.message.add', {
      CLIENT_ID: clientId,
      BOT_ID: botId,
      DIALOG_ID: bitrixUserId,
      MESSAGE: text,
      ...(keyboard?.length ? { KEYBOARD: { BUTTONS: keyboard } } : {}),
    });
    return Number(body?.result) || 0;
  });
}

/** Правка уже отправленного сообщения бота (опрос после планёрки, 01.12): новый текст и без кнопок — так повторный клик
 *  по ответу невозможен. Это ответ на действие человека, поэтому гейт — только общий рубильник, не функция. Не бросает. */
export async function updateBitrixBotMessage(messageId: number, message: string): Promise<boolean> {
  if (!messageId || await isBotKilled()) return false;
  const webhook = process.env.BITRIX_BOT_WEBHOOK_URL || '';
  const botId = process.env.BITRIX_BOT_ID || '';
  const clientId = process.env.BITRIX_BOT_CLIENT_ID || '';
  if (!webhook || !botId || !clientId) return false;
  try {
    const body = await bx(webhook, 'imbot.message.update', {
      CLIENT_ID: clientId, BOT_ID: botId, MESSAGE_ID: messageId, MESSAGE: message, KEYBOARD: 'N',
    });
    return !!body?.result;
  } catch (e) {
    console.warn(`[bot] правка сообщения ${messageId} не удалась:`, e instanceof Error ? e.message : e);
    return false;
  }
}

/** Сообщение с картинкой-вложением (дайджест «Как дела?», 15.09): Битрикс сам
 *  скачивает картинку по публичному URL и показывает превью под текстом. Блок
 *  ATTACH — штатный формат imbot.message.add; текст остаётся обычным MESSAGE с
 *  bbcode. Картинка ОБЯЗАНА быть доступна без сессии — см. /api/how-are-we/chart. */
export async function sendBitrixBotMessageWithImage(
  bitrixUserId: string,
  message: string,
  imageUrl: string,
  channel: BotChannel,
  opts: {
    /** Пробная отправка явному адресату или ответ на его же клик — идёт и при выключенной функции (общий рубильник всё равно сильнее). */
    test?: boolean;
    keyboard?: BotKeyboardButton[];
    /** Журнал «Большого брата»: что за сообщение (по умолчанию kind = channel). */
    meta?: BotMessageMeta;
  } = {},
): Promise<number> {
  if (!(opts.test ? !(await isBotKilled()) : await channelEnabled(channel))) {
    console.warn(`[bot] канал «${channel}» выключен: сообщение для ${bitrixUserId} не отправлено, ${message.length} симв.`);
    void import('@/lib/activity/botLog').then(m => m.openBotMessage(channel, bitrixUserId, opts.meta, !!imageUrl, 'disabled')).catch(() => null);
    return 0;
  }
  const webhook = process.env.BITRIX_BOT_WEBHOOK_URL || '';
  const botId = process.env.BITRIX_BOT_ID || '';
  const clientId = process.env.BITRIX_BOT_CLIENT_ID || '';
  if (!webhook || !botId || !clientId) {
    throw new Error('BITRIX_BOT_WEBHOOK_URL/BITRIX_BOT_ID/BITRIX_BOT_CLIENT_ID не заданы — бот "Аналитик" ещё не зарегистрирован');
  }
  const { withBotLog } = await import('@/lib/activity/botLog');
  return withBotLog(channel, bitrixUserId, message, !!imageUrl, opts.meta, async text => {
    const body = await bx(webhook, 'imbot.message.add', {
      CLIENT_ID: clientId,
      BOT_ID: botId,
      DIALOG_ID: bitrixUserId,
      MESSAGE: text,
      ...(imageUrl ? { ATTACH: [{ IMAGE: { LINK: imageUrl } }] } : {}),
      ...(opts.keyboard?.length ? { KEYBOARD: { BUTTONS: opts.keyboard } } : {}),
    });
    return Number(body?.result) || 0;
  });
}

// Бот «Контроль звонков» (BOT_ID 15010) — отдельный, давно зарегистрированный бот
// missedcalls-робота. Свой вебхук/CLIENT_ID (env CALL_CONTROL_*), НЕ переиспользует
// креды «Аналитика»: у ботов разные владельцы-вебхуки и разные аватары/имена в чате.
/** Всегда true (сигнатура сохранена ради вызывающих). Рубильника у этого бота НЕТ
 *  намеренно — правка владельца 09.09: «у Контроля звонков одна функция —
 *  уведомления о пропущенных, он должен работать всегда; его настройки — только на
 *  /settings/bots/call-control». Реестр функций (bot_channels) — про «Аналитика».
 *  История: 09.08 канал call_control завели, чтобы он не глох вместе с
 *  геймификацией; 09.09 реестр стал пофункциональным и рубильник для отдельного
 *  бота с одной функцией потерял смысл (миграция 182 удалила строку). */
export async function sendCallControlBotMessage(bitrixUserId: string, message: string): Promise<boolean> {
  const webhook = process.env.CALL_CONTROL_WEBHOOK_URL || '';
  const botId = process.env.CALL_CONTROL_BOT_ID || '';
  const clientId = process.env.CALL_CONTROL_CLIENT_ID || '';
  if (!webhook || !botId || !clientId) {
    throw new Error('CALL_CONTROL_WEBHOOK_URL/CALL_CONTROL_BOT_ID/CALL_CONTROL_CLIENT_ID не заданы — см. start.sh на сервере');
  }
  await bx(webhook, 'imbot.message.add', {
    CLIENT_ID: clientId,
    BOT_ID: botId,
    DIALOG_ID: bitrixUserId,
    MESSAGE: message,
  });
  return true;
}
