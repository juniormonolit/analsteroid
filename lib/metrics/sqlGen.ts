import type { Metric, MetricFilter } from './types';
import { dealHasGoodsWhere } from './serviceGroups';
import { isNewPurchaseSql } from './repeatRule';
import { kcGoodsMatchSql } from '../reports/kcGoods';

// ── Реестр «виртуальных» полей повторности / n-й сделки клиента ──────────────
// Ключ — имя поля в фильтре метрики (по конвенции с ведущим «_»). Значение —
// как развернуть это поле в подзапрос по ИСТОРИИ КЛИЕНТА (PARTITION BY contact_id
// + порядковая дата). Эти поля НЕ являются колонками таблицы deals: их НЕЛЬЗЯ
// клеить как d.<field> (Postgres даст 42703 «column does not exist»). ЕДИНАЯ
// точка перевода — resolveFilterClause ниже сверяется с этим реестром ПЕРВЫМ
// делом, поэтому ни один путь построения SQL не эмитит голое d.<виртуальное_поле>.
//
// contact_id IS NOT NULL обязателен: без него все NULL-контакты падают в одну
// партицию и ROW_NUMBER() внутри неё даёт ложные «вторые» сделки (баг №2, Маркус).
//
// _ppo/_ppb/_pppb — ВТОРАЯ по счёту (rn=2) отгрузка/бронь/подтв.бронь.
// _ppp (ППП) считается иначе — см. pppSubquery ниже: вторая продажа ПОСЛЕ ОТГРУЗКИ.
// _primary_hist/_repeat_hist — первая (rn=1) / повторная (rn>=2) ПРОДАЖА клиента
//   по истории (sold_at), а не по воронке Bitrix (funnels.is_repeat). Повторная
//   покупка может пройти через обычную воронку — funnel-счётчик её теряет (#1556).
// _primary_deliv_hist/_repeat_deliv_hist — то же для ОТГРУЗОК (delivered_at):
//   первая / повторная отгрузка клиента по истории доставок.
const CLIENT_HISTORY_FIELDS: Record<string, { orderBy: string; rn: string }> = {
  _ppo:                { orderBy: 'delivered_at', rn: '= 2'  },
  _ppb:                { orderBy: 'reserved_at',  rn: '= 2'  },
  _pppb:               { orderBy: 'confirmed_at', rn: '= 2'  },
  _primary_hist:       { orderBy: 'sold_at',      rn: '= 1'  },
  _repeat_hist:        { orderBy: 'sold_at',      rn: '>= 2' },
  _primary_deliv_hist: { orderBy: 'delivered_at', rn: '= 1'  },
  _repeat_deliv_hist:  { orderBy: 'delivered_at', rn: '>= 2' },
};

function clientHistorySubquery(field: string, cfg: { orderBy: string; rn: string }): string {
  const col = cfg.orderBy;
  return `d.deal_id IN (
      SELECT deal_id FROM (
        SELECT deal_id, ROW_NUMBER() OVER (PARTITION BY contact_id ORDER BY ${col}) AS rn
        FROM sa.deals WHERE ${col} IS NOT NULL AND contact_id IS NOT NULL
      ) ${field}_ranked WHERE rn ${cfg.rn}
    )`;
}

// _complex_client — виртуальное поле «комплексного» клиента: contact_id, у которого
// за ВСЮ историю отгрузок (delivered_at) есть 2+ РАЗНЫЕ товарные группы head_group_name
// (шкала by_max). Не про дату/порядок сделки, поэтому НЕ ложится в шаблон ROW_NUMBER
// выше — отдельная логика по DISTINCT-категориям. Семантика восстановлена из
// прод-определения метрики complex_clients («Кол-во (Повторные разных категорий
// товаров)», категория «Повторные», count_distinct contact_id по delivered_at,
// числитель «% комплексных клиентов», ТЗ #1725). Фильтр по воронкам (funnel_id NOT IN
// (4,7)) метрика несёт ОТДЕЛЬНЫМ фильтром — он обрабатывается общим путём not_in ниже.
// ── Виртуальные поля раздела «Клиенты» (задача владельца 10.08.2026) ─────────
// Отличие от CLIENT_HISTORY_FIELDS выше: там порядок сделок клиента считается по
// ВСЕМ отгрузкам, здесь — только по ТОВАРНЫМ (в сделке есть хотя бы одна
// несервисная позиция, см. lib/metrics/serviceGroups.ts). Это принципиально:
// на проде у 220 клиентов из 19 728 самая первая отгрузка — чистая перевозка,
// и по общему счёту их первая реальная покупка получала rn=2, то есть клиент
// никогда не попадал в «новых» и сразу считался повторным.
//
//   _has_goods           — в сделке есть хотя бы одна товарная позиция;
//   _first_goods_deliv   — это ПЕРВАЯ товарная отгрузка клиента за всю историю;
//   _repeat_goods_deliv  — вторая и далее (rn >= 2).
function goodsDeliverySubquery(rn: string): string {
  return `d.deal_id IN (
      SELECT deal_id FROM (
        SELECT deal_id, ROW_NUMBER() OVER (PARTITION BY contact_id ORDER BY delivered_at) AS rn
        FROM sa.deals _gd
        WHERE _gd.delivered_at IS NOT NULL AND _gd.contact_id IS NOT NULL
          AND ${dealHasGoodsWhere('_gd')}
      ) _goods_ranked WHERE rn ${rn}
    )`;
}

// _no_repeat_after_deliv — «Отгрузки без повторных продаж» (задача владельца
// 19.10.2026): отгрузка, после которой у заказчика (contact_id) не случилось
// НИКАКОЙ новой покупки — ни отгрузки, ни продажи — до сегодняшнего дня.
//
// Лента заказчика = все его отгрузки (delivered_at) и продажи, ещё не отгруженные
// (sold_at, без отказа: продажа, ушедшая в отказ, покупкой не считается). Дата
// события — COALESCE(delivered_at, sold_at). Лента режется на ПОКУПКИ правилом
// склейки (lib/metrics/repeatRule.ts): та же головная группа и < 7 дней от
// предыдущего события — это та же покупка (песок десятью машинами), а не повтор.
// Отгрузка подходит, если её покупка — ПОСЛЕДНЯЯ у заказчика. Все части
// последней покупки подходят вместе: ни у одной повторной продажи не было.
//
// Свежие отгрузки попадают сюда естественно — у заказчика ещё не было времени
// вернуться. Окна «прожил N дней» нет сознательно: определение владельца —
// «не случилось никакой повторной продажи».
function noRepeatAfterDeliverySubquery(): string {
  return `d.deal_id IN (
      SELECT deal_id FROM (
        SELECT deal_id, is_ship, pno, max(pno) OVER (PARTITION BY contact_id) AS last_pno
        FROM (
          SELECT deal_id, contact_id, is_ship,
                 sum(is_new) OVER (PARTITION BY contact_id ORDER BY at, deal_id ROWS UNBOUNDED PRECEDING) AS pno
          FROM (
            SELECT e.*, ${isNewPurchaseSql('e.at', 'e.grp', 'lag(e.at) OVER w', 'lag(e.grp) OVER w')} AS is_new
            FROM (
              SELECT deal_id, contact_id, COALESCE(delivered_at, sold_at) AS at,
                     head_group_name AS grp, (delivered_at IS NOT NULL) AS is_ship
              FROM sa.deals
              WHERE contact_id IS NOT NULL
                AND (delivered_at IS NOT NULL OR (sold_at IS NOT NULL AND lost_at IS NULL))
            ) e
            WINDOW w AS (PARTITION BY e.contact_id ORDER BY e.at, e.deal_id)
          ) _nr_new
        ) _nr_pno
      ) _nr WHERE is_ship AND pno = last_pno
    )`;
}

// _ppp — ППП (определение владельца 29.10.2026, дословно: «ППП — это вторая
// ПРОДАЖА после первичной отгрузки. Не после продажи»). Сделка — ПЕРВАЯ продажа
// заказчика (contact_id), случившаяся ПОСЛЕ его первой отгрузки (min delivered_at
// по всей истории, любая воронка). Решения владельца там же: продажи, потом
// ушедшие в отказ, считаются; довоз (та же группа, < 7 дней) — тоже ППП, без склейки.
// Было до 29.10: rn=2 по sold_at — вторая продажа по истории, в т.ч. сделанная до
// первой отгрузки (сентябрь 2026: 353 по-старому → 314 по-новому).
function pppSubquery(): string {
  return `d.deal_id IN (
      SELECT DISTINCT ON (_pd.contact_id) _pd.deal_id
        FROM sa.deals _pd
        JOIN (SELECT contact_id, min(delivered_at) AS first_ship FROM sa.deals
               WHERE delivered_at IS NOT NULL AND contact_id IS NOT NULL GROUP BY 1) _fs
          ON _fs.contact_id = _pd.contact_id
       WHERE _pd.sold_at > _fs.first_ship
       ORDER BY _pd.contact_id, _pd.sold_at, _pd.deal_id
    )`;
}

function complexClientSubquery(): string {
  return `d.contact_id IN (
      SELECT contact_id FROM sa.deals
      WHERE delivered_at IS NOT NULL AND contact_id IS NOT NULL AND head_group_name IS NOT NULL
      GROUP BY contact_id
      HAVING COUNT(DISTINCT head_group_name) >= 2
    )`;
}

// ── Защита от «хранимой SQL-конструкции» (аудит 29.09, #8256, находка D3) ────
// Определения метрик (id, agg_field, date_field, filters[].field/value) лежат в
// таблице metrics и правятся из админки — раньше они вставлялись в SQL сырыми
// (`'${f.value}'`, `d.${f.field}`, `AS ${m.id}`). Теперь имена — только
// SQL-идентификаторы, значения — литералы с экранированием кавычки (при
// standard_conforming_strings=on, как на обеих БД, этого достаточно), прочее —
// исключение, а не тихо битый/опасный SQL. Та же проверка стоит на записи
// метрики (lib/metrics/metricValidation.ts) — там это 400 вместо сохранения.
const SQL_IDENT_RE = /^[a-z_][a-z0-9_]{0,62}$/i;
export function isSqlIdent(v: unknown): v is string {
  return typeof v === 'string' && SQL_IDENT_RE.test(v);
}
function sqlIdent(v: unknown, what: string): string {
  if (!isSqlIdent(v)) throw new Error(`sqlGen: недопустимое имя (${what})`);
  return v;
}
function sqlLit(v: unknown): string {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('sqlGen: недопустимое числовое значение фильтра');
    return String(v);
  }
  if (typeof v === 'boolean') return `'${v}'`;
  if (typeof v === 'string') return `'${v.replace(/'/g, "''")}'`;
  throw new Error('sqlGen: недопустимое значение фильтра');
}

// ── Виртуальные ДАТЫ метрик (date_field с ведущим «_») ────────────────────────
// Обычный date_field — колонка sa.deals (sold_at, reserved_at…). Виртуальная дата —
// момент, которого в sa.deals нет, но который выводится из истории стадий
// sa.deal_events. Каждая разворачивается в ДВА выражения:
//   expr  — сама дата для сделки (коррелированный MIN по событиям; ею бьётся период
//           в CASE метрики и бакет в «По периодам»/графике);
//   scope — дешёвое надмножество «дата может попасть в $1..$2» для WHERE охвата
//           (полусоединение без корреляции; точный отбор всё равно делает expr).
// ЕДИНАЯ точка перевода — dateFieldExpr/dateFieldScope ниже; все движки, что клеят
// `d.<date_field>`, обязаны идти через них (иначе Postgres 42703).
//
// _repeat_qualified_at — «Кол-во квал. сделок (повт.)» (задача владельца 23.11.2026,
// дословно: «Квалифицированной считается любая сделка в повторной воронке, которая в
// "созвонился и уточнил следующие материалы" и дальше в любой повторной воронке B2C и
// B2B»). Дата квалификации = ПЕРВЫЙ вход сделки в любую стадию из набора ниже — так
// же, как продажа датируется sold_at. Сделка, ушедшая потом в отказ, остаётся
// квалифицированной (история событий её помнит). Стадии сверены с
// crm.dealcategory.stage.list (REPEAT_KANBAN_SPEC, features/repeat-kanban/engine/
// config.ts); id обманчивы: C3:1 — «Продано», а C2:1 — отказ. Вне набора: входные
// C2:NEW/C3:NEW и отказы C2:LOSE/APOLOGY/1/2, C3:LOSE/APOLOGY/2.
// Ограничение: события стадий собираются с 03.04.2026 (DEAL_EVENTS_DATA_START) —
// раньше метрика недосчитывает (сделок без событий у неё нет).
export const REPEAT_QUALIFIED_STAGE_IDS: readonly string[] = [
  // B2C (воронка 2): созвонился/уточнил → запрос снабженцу → заполнил материалы →
  // цена дешевле → забронировано → подтв. бронь → продано → отгружено
  'C2:3', 'C2:PREPARATION', 'C2:PREPAYMENT_INVOICE', 'C2:4', 'C2:EXECUTING', 'C2:5', 'C2:FINAL_INVOICE', 'C2:WON',
  // B2B (воронка 3): созвонился/уточнил → запрос снабженцу → отправил КП →
  // цена дешевле → отправил счёт (бронь) → подтв. → продано → отгружено
  'C3:3', 'C3:PREPARATION', 'C3:PREPAYMENT_INVOICE', 'C3:4', 'C3:EXECUTING', 'C3:FINAL_INVOICE', 'C3:1', 'C3:WON',
];
const QUAL_STAGES_SQL = REPEAT_QUALIFIED_STAGE_IDS.map(s => `'${s}'`).join(', ');

// _taken_at — «взято в работу» (решение владельца 17.12, вариант A; жалоба Небоги: «поставила около 40
// задач, а по отчёту всего 8»). Канбан повторных при задаче по «1 отгрузка» не создаёт сделку, а
// возвращает в работу прошлую повторную сделку заказчика из отказа (стадия → C2:NEW/C3:NEW, created_at
// старый) — и «Кол-во сделок (повт.)» по created_at её не видело. Теперь у сделки НЕСКОЛЬКО моментов
// «взята в работу»: создание + каждый возврат в «Новую» повторной воронки позже часа после создания
// (возврат = вход в C2:NEW/C3:NEW по sa.deal_events; замер 17.12: 603 из 604 возвратов канбана там видны,
// плюс ~100 возвратов руками в Битриксе, которых журнал канбана не знает). Сделка попадает в период, если
// хоть один момент в нём — созданная и возвращённая в одном периоде считается один раз (count distinct).
// Создание по deal_events не определить (9 % новых повторных начинаются не с NEW или без события) — оно
// по created_at. Первичные воронки возвратов не имеют: для них _taken_at ≡ created_at.
// Ограничения: deal_events — с 03.04.2026 (раньше возвраты не видны); «По периодам»/график кладут сделку
// в КАЖДЫЙ бакет, где у неё был момент (dateBucket ниже), поэтому сумма бакетов может быть больше
// счётчика за всё окно — как и должно быть у «взято в работу».
export const TAKEN_RETURN_STAGE_IDS: readonly string[] = ['C2:NEW', 'C3:NEW'];
const TAKEN_STAGES_SQL = TAKEN_RETURN_STAGE_IDS.map(s => `'${s}'`).join(', ');
/** Моменты «взята в работу» сделки `a`: (at). */
const takenStarts = (a: string) =>
  `SELECT ${a}.created_at AS at UNION ALL SELECT _tr.event_at FROM deal_events _tr WHERE _tr.deal_id = ${a}.deal_id AND _tr.stage_id IN (${TAKEN_STAGES_SQL}) AND _tr.event_at > ${a}.created_at + interval '1 hour'`;
// _taken_called_at — числитель «Доли прозвона повторных» на той же базе: моменты «взята в работу», после
// которых по ЭТОЙ сделке был звонок (va.calls, failed_at_stage IS NULL — правило #10823). Раньше хватало
// любого звонка по сделке; для возвращённой старой сделки это засчитывало бы звонки до возврата.
const takenCalledStarts = (a: string) =>
  `SELECT _ts.at FROM (${takenStarts(a)}) _ts WHERE EXISTS (SELECT 1 FROM va.calls _tc WHERE _tc.failed_at_stage IS NULL AND _tc.deal_id = ${a}.deal_id AND _tc.called_at >= _ts.at)`;

/** Виртуальная дата с НЕСКОЛЬКИМИ моментами на сделку (starts): expr — первый момент внутри $1..$2. */
const multiDate = (starts: (a: string) => string): VirtualDate => ({
  expr: a => `(SELECT MIN(_m.at) FROM (${starts(a)}) _m WHERE _m.at >= $1 AND _m.at < $2)`,
  scope: a => `(${a}.created_at >= $1 AND ${a}.created_at < $2 OR ${a}.deal_id IN (SELECT _ms.deal_id FROM deal_events _ms WHERE _ms.stage_id IN (${TAKEN_STAGES_SQL}) AND _ms.event_at >= $1 AND _ms.event_at < $2))`,
  candidates: () => `SELECT _c.deal_id FROM deals _c WHERE _c.created_at >= $1 AND _c.created_at < $2
  UNION
  SELECT _ms.deal_id FROM deal_events _ms WHERE _ms.stage_id IN (${TAKEN_STAGES_SQL}) AND _ms.event_at >= $1 AND _ms.event_at < $2`,
  // Пачки: периода нет ($1 — список сделок) — «момент вообще был».
  batchCond: a => `EXISTS (${starts(a)})`,
  bucketJoin: a => `JOIN LATERAL (SELECT _b.at FROM (${starts(a)}) _b WHERE _b.at >= $1 AND _b.at < $2) _bk ON true`,
});

interface VirtualDate {
  expr: (a: string) => string;
  scope: (a: string) => string;
  candidates: () => string;
  /** Условие для режима пачек (без $1/$2). Нет — `expr IS NOT NULL` (expr без параметров периода). */
  batchCond?: (a: string) => string;
  /** Несколько моментов на сделку: строка на каждый момент окна, бакет — по `_bk.at`. */
  bucketJoin?: (a: string) => string;
}

const VIRTUAL_DATE_FIELDS: Record<string, VirtualDate> = {
  _taken_at: multiDate(takenStarts),
  _taken_called_at: multiDate(takenCalledStarts),
  _repeat_qualified_at: {
    expr: a => `(SELECT MIN(_q.event_at) FROM deal_events _q WHERE _q.deal_id = ${a}.deal_id AND _q.stage_id IN (${QUAL_STAGES_SQL}))`,
    scope: a => `${a}.deal_id IN (SELECT _qs.deal_id FROM deal_events _qs WHERE _qs.stage_id IN (${QUAL_STAGES_SQL}) AND _qs.event_at >= $1 AND _qs.event_at < $2)`,
    candidates: () => `SELECT _qs.deal_id FROM deal_events _qs WHERE _qs.stage_id IN (${QUAL_STAGES_SQL}) AND _qs.event_at >= $1 AND _qs.event_at < $2`,
  },
};

/** id сделок, у которых дата `field` в периоде, — отдельным запросом по индексу этой даты
 *  (кандидаты основного запроса отчёта, см. buildCollectedSQL). */
function dateFieldCandidates(field: string): string {
  const v = VIRTUAL_DATE_FIELDS[field];
  if (v) return v.candidates();
  const c = `_c.${sqlIdent(field, 'date_field')}`;
  return `SELECT _c.deal_id FROM deals _c WHERE ${c} >= $1 AND ${c} < $2`;
}

/** SQL-выражение даты метрики для сделки `alias` (колонка или виртуальная дата). */
export function dateFieldExpr(field: string | null | undefined, alias = 'd'): string {
  const v = field ? VIRTUAL_DATE_FIELDS[field] : undefined;
  if (v) return v.expr(alias);
  return `${alias}.${sqlIdent(field, 'date_field')}`;
}

/** «Дата метрики сделки `alias` лежит в $1..$2» целиком (охват + точная проверка). У дат с несколькими
 *  моментами expr уже ограничен периодом — достаточно IS NOT NULL (подзапрос считается один раз, не два). */
export function dateFieldInPeriod(field: string, alias = 'd'): string {
  const v = VIRTUAL_DATE_FIELDS[field];
  const dt = dateFieldExpr(field, alias);
  if (v?.bucketJoin) return `${v.scope(alias)} AND ${dt} IS NOT NULL`;
  if (v) return `${v.scope(alias)} AND ${dt} >= $1 AND ${dt} < $2`;
  return `${dt} >= $1 AND ${dt} < $2`;
}

/** Режим пачек (периода нет, $1 — список сделок): «дата метрики у сделки вообще есть». */
export function dateFieldBatchCond(field: string | null | undefined, alias = 'd'): string {
  const v = field ? VIRTUAL_DATE_FIELDS[field] : undefined;
  return v?.batchCond ? v.batchCond(alias) : `${dateFieldExpr(field, alias)} IS NOT NULL`;
}

/** Бакетирование по дате метрики («По периодам», график, квесты, дашборд): выражение даты для
 *  date_trunc и JOIN, который его даёт. Для дат с несколькими моментами (_taken_at) сделка даёт строку
 *  на каждый момент окна $1..$2 — иначе возвращённая в декабре сделка, созданная в октябре, попала бы
 *  только в октябрьский бакет. Остальные даты — как раньше, без JOIN. */
export function dateBucket(field: string | null | undefined, alias = 'd'): { expr: string; join: string } {
  const v = field ? VIRTUAL_DATE_FIELDS[field] : undefined;
  if (v?.bucketJoin) return { expr: '_bk.at', join: v.bucketJoin(alias) };
  return { expr: dateFieldExpr(field, alias), join: '' };
}

/** Условие охвата «дата сделки может лежать в $1..$2» (для WHERE движков). */
export function dateFieldScope(field: string, alias = 'd'): string {
  const v = VIRTUAL_DATE_FIELDS[field];
  if (v) return v.scope(alias);
  const c = `${alias}.${sqlIdent(field, 'date_field')}`;
  return `(${c} >= $1 AND ${c} < $2)`;
}

export interface DimensionConfig {
  idExpr: string;           // SQL expr for the ID column, e.g. "d.current_manager_id::text"
  nameExpr?: string;        // SQL expr for name (optional, e.g. for product groups)
  extraJoins?: string;      // Additional JOINs
  groupBy: string;          // GROUP BY clause (must include funnel_id if funnelBreakdown=true)
  notNullWhere?: string;    // Extra WHERE condition
  funnelBreakdown?: boolean; // Add d.funnel_id to SELECT for pill filtering
}

export function resolveFilterClause(f: MetricFilter, tableAlias: string): string {
  const a = tableAlias;
  // Виртуальные поля повторности / n-й сделки клиента (см. CLIENT_HISTORY_FIELDS выше).
  // ЕДИНАЯ точка перевода: любое такое поле разворачивается в подзапрос по истории
  // клиента, а НЕ клеится как колонка d.<field> (иначе Postgres 42703). Этот блок
  // ОБЯЗАН стоять первым — чтобы виртуальное поле не провалилось в generic switch внизу.
  const chCfg = CLIENT_HISTORY_FIELDS[f.field];
  if (chCfg) return clientHistorySubquery(f.field, chCfg);
  // «Комплексный» клиент (2+ товарных группы за историю отгрузок) — своя логика по
  // DISTINCT-категориям, тоже через подзапрос (см. complexClientSubquery).
  if (f.field === '_complex_client') return complexClientSubquery();
  // ППП — первая продажа после первой отгрузки (см. pppSubquery).
  if (f.field === '_ppp') return pppSubquery();
  // Раздел «Клиенты»: товарность сделки и порядок ТОВАРНЫХ отгрузок клиента
  // (см. goodsDeliverySubquery выше).
  if (f.field === '_has_goods') return dealHasGoodsWhere('d');
  // «Товары КЦ в сделке» (миграция 325): среди позиций есть товар КЦ-категории сделки по таблице
  // kc_goods_map. То же правило в коде — classifyKcGoods (lib/reports/kcGoods.ts).
  if (f.field === '_kc_goods_match') return kcGoodsMatchSql(a);
  // «Доля прозвона повторных продаж» (задача владельца 24.08, миграция 184):
  // _has_call — по сделке есть хотя бы один звонок (va.calls, та же SA-БД).
  // ПРАВИЛО (#10823): любое чтение va.calls по умолчанию фильтруется `failed_at_stage IS NULL` —
  // n8n размечает там not_cached/not_owner/contact/company; в метрики и отчёты они не входят.
  // Тот же фильтр добавляйте во всякий SQL по va.calls (в т.ч. сгенерированный ИИ).
  // Определение владельца дословно («есть хотя бы 1 звонок») — направление и
  // результат сознательно не фильтруются; захочет «исходящий состоявшийся» —
  // добавить сюда direction/result (замеры июля: любой 47,3 %, исходящий
  // 44,2 %, исходящий состоявшийся 39,5 %).
  if (f.field === '_has_call') {
    return `EXISTS (SELECT 1 FROM va.calls _hc WHERE _hc.failed_at_stage IS NULL AND _hc.deal_id = ${a}.deal_id)`;
  }
  // _lost_within_1h — сделка забракована в течение часа после создания
  // (автобраковка повторки: июль — 290 из 1 369 отказов, 210 из них в первые
  // 5 минут, звонок был лишь у 8).
  if (f.field === '_lost_within_1h') {
    return `(${a}.lost_at IS NOT NULL AND ${a}.lost_at < ${a}.created_at + interval '1 hour')`;
  }
  if (f.field === '_first_goods_deliv') return goodsDeliverySubquery('= 1');
  if (f.field === '_repeat_goods_deliv') return goodsDeliverySubquery('>= 2');
  // «Отгрузки без повторных продаж» — см. noRepeatAfterDeliverySubquery выше.
  if (f.field === '_no_repeat_after_deliv') return noRepeatAfterDeliverySubquery();
  // Защита: любое иное поле с ведущим «_» — тоже виртуальное и НЕ является колонкой БД.
  // Если оно дошло сюда — его забыли добавить в CLIENT_HISTORY_FIELDS. Бросаем явную
  // ошибку вместо тихого битого SQL «d.<field>» (регрессия #repeat_deliv: 42703 без
  // сообщения). Так пробел в реестре виден сразу, а не как загадочный 500 на проде.
  if (f.field.startsWith('_')) {
    throw new Error(
      `resolveFilterClause: незарегистрированное виртуальное поле «${f.field}» — ` +
      `добавьте его в CLIENT_HISTORY_FIELDS; эмитить как колонку d.${f.field} нельзя (42703)`,
    );
  }
  if (f.field === 'funnel_type') {
    const v = f.value as string;
    if (v === 'primary') return `${a}.funnel_id IN (SELECT id FROM funnels WHERE is_repeat = false)`;
    if (v === 'repeat')  return `${a}.funnel_id IN (SELECT id FROM funnels WHERE is_repeat = true)`;
    if (v === 'b2c')     return `${a}.funnel_id IN (0, 2)`;
    if (v === 'b2b')     return `${a}.funnel_id IN (1, 3)`;
    return '';
  }
  if (f.field === 'event_type') {
    return `de.stage_id IN (SELECT id FROM stages WHERE event_type = ${sqlLit(f.value)})`;
  }
  // stage_type — это КОЛОНКА stages.stage_type (NEW/WORK/WON/LOSS), а не event_type.
  // Баг, найденный по жалобе владельца 11.08: здесь стояло `event_type = '<value>'`,
  // а метрики «Кол-во необраб. сделок» приходят из каталога со значением 'new' —
  // ни одна стадия не имеет event_type='new' (там created/called/reserved/confirmed/
  // sold/shipped/lost), поэтому предикат не совпадал НИ С ЧЕМ и метрика показывала
  // ровно 0 всегда. Проверено на живой sa.stages: event_type='new' → 0 стадий,
  // stage_type='NEW' → 6 стадий, а по сделкам с 01.07.2026 — 0 против 982.
  // Регистр приводим с обеих сторон: в каталоге значение записано строчными
  // ('new'), в БД — прописными ('NEW'), и переучивать одно под другое значит
  // ждать той же ошибки при следующей метрике.
  if (f.field === 'stage_type') {
    const v = String(f.value);
    if (!/^[a-z_]+$/i.test(v)) return '';
    return `${a}.stage_id IN (SELECT id FROM stages WHERE UPPER(stage_type) = UPPER('${v}'))`;
  }
  // gt_field: column-vs-column comparison, value = other column name (e.g. lost_at > sold_at).
  // Implies both NOT NULL (SQL comparison with NULL is never true).
  if (f.op === 'gt_field') {
    const other = String(f.value);
    if (!/^[a-z_][a-z0-9_]*$/i.test(other) || !/^[a-z_][a-z0-9_]*$/i.test(f.field)) return '';
    return `${a}.${f.field} > ${a}.${other}`;
  }
  // gt_field_or_null: «прямой переход, без промежуточной стадии» (задача 2992).
  // ${field} — колонка ПОЗДНЕЙШЕЙ (по воронке) стадии, чем та, что проверяет базовый
  // gt_field этой же метрики (напр. для reservation_to_lost это confirmed_at/sold_at/
  // delivered_at). Условие: эта более поздняя стадия ЛИБО не достигнута НИКОГДА
  // (${field} IS NULL) — деал ушёл в отказ, не пройдя её, — ЛИБО достигнута ПОСЛЕ
  // ${value} (обычно lost_at) — то есть уже после того, как деал был зафиксирован
  // в отказе (аномалия дат/повторный цикл, не «отказ из X» по прямому пути).
  // Единая точка для ВСЕГО семейства «X → Отказ»: если появится новая метрика
  // X_to_lost, ей нужно лишь добавить нужное число таких фильтров — новый SQL-код
  // не пишется. НЕ путать с gt_field (тот требует обе колонки NOT NULL).
  if (f.op === 'gt_field_or_null') {
    const other = String(f.value);
    if (!/^[a-z_][a-z0-9_]*$/i.test(other) || !/^[a-z_][a-z0-9_]*$/i.test(f.field)) return '';
    return `(${a}.${f.field} IS NULL OR ${a}.${f.field} > ${a}.${other})`;
  }
  // Дальше f.field клеится как колонка `${a}.${f.field}` — только идентификатор.
  sqlIdent(f.field, 'поле фильтра');
  // is_null / is_not_null: special handling for product_rows (also check empty jsonb array)
  if (f.op === 'is_null') {
    if (f.field === 'products') {
      return `(${a}.products IS NULL OR jsonb_array_length(${a}.products) = 0)`;
    }
    return `${a}.${f.field} IS NULL`;
  }
  if (f.op === 'is_not_null') {
    // Зеркально is_null: «товары есть» = jsonb-массив существует И непуст
    // (метрики «Товары только текстом», задача #2548).
    if (f.field === 'products') {
      return `(${a}.products IS NOT NULL AND jsonb_array_length(${a}.products) > 0)`;
    }
    return `${a}.${f.field} IS NOT NULL`;
  }

  const vals = Array.isArray(f.value)
    ? (f.value as unknown[]).map(sqlLit).join(', ')
    : null;

  // eq/neq исторически сравнивали строковым литералом и для чисел ('5') — сохраняем.
  const scalar = (v: unknown) => sqlLit(typeof v === 'number' ? String(v) : v);
  switch (f.op) {
    case 'eq':      return `${a}.${f.field} = ${scalar(f.value)}`;
    case 'neq':     return `${a}.${f.field} != ${scalar(f.value)}`;
    case 'in':      return vals ? `${a}.${f.field} IN (${vals})` : '';
    case 'not_in':  return vals ? `${a}.${f.field} NOT IN (${vals})` : '';
    default: return '';
  }
}

/**
 * Условие «сделка `d` попала в метрику `m`» (дата метрики в периоде $1..$2 + её фильтры
 * из каталога). Отдельно от genDealsExpr — нужно «Карте показателей»
 * (features/metric-map/engine), чтобы считать по ТЕМ ЖЕ определениям, что и отчёты.
 */
export function dealsMetricCond(m: Metric, batch = false): string {
  const when: string[] = [
    // Виртуальная дата: сперва дешёвый хэшированный охват, коррелированный MIN — только
    // для сделок, у которых квал-событие в периоде вообще было.
    batch ? dateFieldBatchCond(m.dateField, 'd') : dateFieldInPeriod(m.dateField!, 'd'),
    ...m.filters.map(f => resolveFilterClause(f, 'd')).filter(Boolean),
  ];
  return when.join(' AND ');
}

export function genDealsExpr(m: Metric, batch = false): string {
  // Режим пачек (ТЗ владельца 28.09, features/reports/engine/dealBatches.ts):
  // население задано СПИСКОМ сделок, а не периодом, поэтому рамки периода у каждой
  // метрики снимаются, остаётся только «событие метрики вообще случилось». Так
  // «Кол-во сделок» = размер пачки, а «Продаж» = сколько из этой пачки продано —
  // ровно то, что нужно для конверсии внутри пачки.
  const cond = dealsMetricCond(m, batch);

  switch (m.aggFn) {
    case 'count_distinct':
      return `COUNT(DISTINCT CASE WHEN ${cond} THEN d.${m.aggField} END) AS ${m.id}`;
    case 'sum':
      return `COALESCE(SUM(CASE WHEN ${cond} THEN d.${m.aggField} ELSE 0 END), 0) AS ${m.id}`;
    case 'avg':
      return `AVG(CASE WHEN ${cond} THEN d.${m.aggField} END) AS ${m.id}`;
    case 'count_all':
      return `COUNT(CASE WHEN ${cond} THEN 1 END) AS ${m.id}`;
    default:
      return `NULL::numeric AS ${m.id}`;
  }
}

function genEventsExpr(m: Metric, batch = false): string {
  const evtWhere: string[] = [
    `de.deal_id = d.deal_id`,
    ...(batch ? [] : [`de.${m.dateField} >= $1`, `de.${m.dateField} < $2`]),
    ...m.filters.map(f => resolveFilterClause(f, 'de')).filter(Boolean),
  ];
  const where = evtWhere.join('\n       AND ');

  switch (m.aggFn) {
    case 'count_distinct':
      return `(SELECT COUNT(DISTINCT de.${m.aggField}) FROM deal_events de WHERE ${where}) AS ${m.id}`;
    case 'count_all':
      return `(SELECT COUNT(*) FROM deal_events de WHERE ${where}) AS ${m.id}`;
    case 'sum':
      return `(SELECT COALESCE(SUM(de.${m.aggField}), 0) FROM deal_events de WHERE ${where}) AS ${m.id}`;
    case 'avg':
      return `(SELECT AVG(de.${m.aggField}) FROM deal_events de WHERE ${where}) AS ${m.id}`;
    default:
      return `(SELECT COUNT(DISTINCT de.${m.aggField}) FROM deal_events de WHERE ${where}) AS ${m.id}`;
  }
}

/**
 * Build the full collected-metrics SQL for a given dimension.
 * Returns empty string if no collected metrics are passed.
 */
export function buildCollectedSQL(
  metrics: Metric[],
  dim: DimensionConfig,
  /** Режим «пачек»: население задаёт dim.notNullWhere (список deal_id), периода нет. */
  batch = false,
  /** Какие метрики СЧИТАТЬ (колонки SELECT). WHERE — по-прежнему по всем `metrics`, чтобы набор
   *  сделок и строк отчёта не зависел от выбранных колонок (задача 08.12: «Базовый минимум» считал
   *  все 61+ метрики каталога ради 17 — 6 с на запрос). Без параметра — все, как раньше. */
  selectIds?: ReadonlySet<string>,
): string {
  const collected = metrics.filter(
    m => m.metricType === 'collected' && m.aggFn && m.aggField && m.dateField,
  );
  if (collected.length === 0) return '';
  for (const m of collected) {
    sqlIdent(m.id, 'id метрики');
    sqlIdent(m.aggField, 'agg_field');
    sqlIdent(m.dateField, 'date_field');
  }

  const dealsM  = collected.filter(m => m.source === 'deals');
  const eventsM = collected.filter(m => m.source === 'deal_events');

  // WHERE: a deal is in scope if any of its date fields fall in the period,
  // OR if it has any event in period (for event-sourced metrics).
  const dateFields = [...new Set(dealsM.map(m => m.dateField!))];
  const dateConds  = batch ? [] : dateFields.map(f => dateFieldScope(f, 'd'));
  // Те же условия как источники кандидатов — каждое по своему индексу (см. FROM ниже).
  // Ветки UNION без повторов: у _taken_at/_taken_called_at и created_at общие ветки (созданные в периоде).
  const candidates = batch ? [] : [...new Set(dateFields.flatMap(f => dateFieldCandidates(f).split(/\n\s*UNION\n\s*/)))];
  if (!batch && eventsM.length > 0) {
    const evtDateField = eventsM[0].dateField!;
    dateConds.push(
      `EXISTS (SELECT 1 FROM deal_events _e WHERE _e.deal_id = d.deal_id AND _e.${evtDateField} >= $1 AND _e.${evtDateField} < $2)`,
    );
    candidates.push(`SELECT _e.deal_id FROM deal_events _e WHERE _e.${evtDateField} >= $1 AND _e.${evtDateField} < $2`);
  }

  const picked = (m: Metric) => !selectIds || selectIds.has(m.id);
  const selectCols: string[] = [
    `${dim.idExpr} AS dimension_id`,
    ...(dim.nameExpr ? [`${dim.nameExpr} AS dimension_name`] : []),
    ...(dim.funnelBreakdown ? [`d.funnel_id`] : []),
    ...dealsM.filter(picked).map(m => genDealsExpr(m, batch)),
    ...eventsM.filter(picked).map(m => genEventsExpr(m, batch)),
  ];

  const whereParts: string[] = [];
  if (dim.notNullWhere) whereParts.push(dim.notNullWhere);
  if (dateConds.length > 0 && candidates.length === 0) {
    whereParts.push(`(\n    ${dateConds.join('\n    OR ')}\n  )`);
  } else if (candidates.length > 0) {
    // Условие периода целиком задают кандидаты (FROM ниже): каждая ветка UNION — ровно одна
    // ветка прежнего OR (то же выражение по той же таблице), JOIN по deal_id оставляет ровно
    // сделки, где верна хоть одна. Дублировать OR в WHERE нельзя: Postgres переоценивает его
    // селективность (140 тыс. строк вместо 1,5 тыс.) и уходит в полный проход deals.
  } else if (!batch) {
    whereParts.push('1=0'); // no metrics → no rows
  }
  // batch: население целиком задано notNullWhere (d.deal_id = ANY(...)), доп. рамок нет

  // FROM от кандидатов (задача 08.12, этап 2): условие периода — OR из 6–7 дат и подзапроса по
  // deal_events, индексами его не возьмёшь, и Postgres шёл полным проходом по индексу менеджера
  // (280 тыс. сделок, 0,4–1,2 с на запрос). Теперь id сделок периода собираются UNION-ом —
  // каждая дата по своему индексу. Набор строк тот же (сверка EXCEPT ALL на проде 0/0).
  const from = candidates.length > 0
    ? `(\n  ${candidates.join('\n  UNION\n  ')}\n) _cand\nJOIN deals d ON d.deal_id = _cand.deal_id`
    : 'deals d';

  return `
SELECT
  ${selectCols.join(',\n  ')}
FROM ${from}
${dim.extraJoins ?? ''}
${whereParts.length > 0 ? `WHERE ${whereParts.join('\n  AND ')}` : '' /* by-product-groups без notNullWhere: период задают кандидаты */}
${dim.groupBy}
  `.trim();
}
