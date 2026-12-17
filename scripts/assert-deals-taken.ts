// Проверка: «Кол-во сделок (повт./все)» = «взято в работу» — создание + возврат повторной сделки в «Новую»
// (жалоба Небоги 17.12, вариант A владельца). npm run test:deals-taken
// SQL здесь не исполняется (нет БД) — проверяем форму генерации; сверка цифр на проде: deals-taken-check.sql.
import assert from 'node:assert/strict';
import type { Metric } from '../lib/metrics/types';
import { buildCollectedSQL, dateBucket, dateFieldBatchCond, dateFieldExpr, dateFieldScope, dealsMetricCond, TAKEN_RETURN_STAGE_IDS } from '../lib/metrics/sqlGen';

const metric = (id: string, dateField: string, filters: Metric['filters'] = []): Metric => ({
  id, nameRu: id, nameShortRu: null, calcOk: false, fillOk: false, metricType: 'collected', dataType: 'int', formula: null,
  dependencies: [], decimalPlaces: 0, aggregationFn: 'sum', category: null, sortOrder: 0, isCore: false, isActive: true,
  isHiddenInUi: false, isTest: false, source: 'deals', aggFn: 'count_distinct', aggField: 'deal_id', dateField, filters,
  tags: [],
} as unknown as Metric);

const REPEAT = [{ op: 'eq', field: 'funnel_type', value: 'repeat' }] as Metric['filters'];
const taken = metric('repeat_created_count', '_taken_at', REPEAT);
const called = metric('repeat_deals_called_count', '_taken_called_at', REPEAT);

assert.deepEqual([...TAKEN_RETURN_STAGE_IDS], ['C2:NEW', 'C3:NEW'], 'возврат = вход в «Новую» повторных воронок B2C/B2B');

// Дата: создание ИЛИ возврат в «Новую» позже часа после создания; первый момент внутри периода.
const e = dateFieldExpr('_taken_at');
for (const part of ['d.created_at AS at', "stage_id IN ('C2:NEW', 'C3:NEW')", "event_at > d.created_at + interval '1 hour'", 'MIN(_m.at)', '_m.at >= $1', '_m.at < $2'])
  assert.ok(e.includes(part), `expr: ${part}`);
// Охват: созданные в периоде ИЛИ вошедшие в «Новую» в периоде (дешёвое надмножество).
const sc = dateFieldScope('_taken_at');
assert.ok(sc.includes('d.created_at >= $1') && sc.includes('_ms.event_at >= $1'), sc);

// Условие метрики: охват + точная дата + фильтр воронки.
const cond = dealsMetricCond(taken);
assert.ok(cond.includes('_ms.event_at') && cond.includes('MIN(_m.at)') && cond.includes('is_repeat = true'), cond);
assert.equal(cond.split('MIN(_m.at)').length - 1, 1, 'подзапрос момента — один раз (IS NOT NULL), а не дважды (>= и <)');
assert.ok(dealsMetricCond(metric('x', 'sold_at')) === 'd.sold_at >= $1 AND d.sold_at < $2', 'обычная дата — строка как раньше');

// Пачки: $1 — список сделок, параметров периода в условии быть не должно.
const bc = dateFieldBatchCond('_taken_at');
assert.ok(!/\$[12]\b/.test(bc), `batch без $1/$2: ${bc}`);
assert.ok(!/\$[12]\b/.test(dealsMetricCond(taken, true)), 'dealsMetricCond(batch) без $1/$2');
assert.equal(dateFieldBatchCond('sold_at'), 'd.sold_at IS NOT NULL', 'обычная дата — как раньше');

// Бакеты: строка на каждый момент окна — возврат в декабре сделки из октября виден в декабре.
const bk = dateBucket('_taken_at');
assert.equal(bk.expr, '_bk.at');
assert.ok(bk.join.startsWith('JOIN LATERAL') && bk.join.includes('_b.at >= $1') && bk.join.includes(') _bk ON true'), bk.join);
assert.deepEqual(dateBucket('created_at'), { expr: 'd.created_at', join: '' }, 'обычная дата — без JOIN');
assert.equal(dateBucket('_repeat_qualified_at').join, '', 'квал. дата — одна на сделку, без JOIN');

// Полный запрос отчёта: кандидаты — UNION созданных и вошедших в «Новую».
const sql = buildCollectedSQL([taken], { idExpr: 'd.current_manager_id::text', groupBy: 'GROUP BY 1', notNullWhere: 'd.current_manager_id IS NOT NULL' });
assert.ok(sql.includes('SELECT _c.deal_id FROM deals _c WHERE _c.created_at >= $1'), 'кандидаты: созданные');
assert.ok(sql.includes("SELECT _ms.deal_id FROM deal_events _ms WHERE _ms.stage_id IN ('C2:NEW', 'C3:NEW')"), 'кандидаты: возвраты');
assert.ok(sql.includes('COUNT(DISTINCT CASE WHEN'), 'одна сделка — один раз');
// Ветки кандидатов без повторов, когда в отчёте и created_at, и _taken_at, и _taken_called_at.
const mix = buildCollectedSQL([metric('primary_deals_count', 'created_at'), taken, called], { idExpr: 'd.current_manager_id::text', groupBy: 'GROUP BY 1' });
assert.equal(mix.split('FROM deals _c WHERE _c.created_at >= $1').length - 1, 1, 'созданные в периоде — одна ветка');
assert.equal(mix.split('FROM deal_events _ms WHERE').length - 1 - (mix.match(/IN \(SELECT _ms\.deal_id FROM deal_events _ms WHERE/g) ?? []).length, 1, 'возвраты — одна ветка кандидатов');
// «По периодам»: JOIN бакетов попадает в запрос.
const per = buildCollectedSQL([taken], { idExpr: `to_char(date_trunc('month', (${bk.expr} AT TIME ZONE 'Europe/Moscow')), 'YYYY-MM-DD')`, extraJoins: bk.join, groupBy: 'GROUP BY 1, d.funnel_id', funnelBreakdown: true });
assert.ok(per.includes(') _bk ON true') && per.includes('_bk.at AT TIME ZONE'), 'бакет по моменту взятия');

// Прозвон: звонок ПОСЛЕ момента взятия, правило va.calls (#10823).
const ce = dateFieldExpr('_taken_called_at');
assert.ok(ce.includes('va.calls _tc') && ce.includes('_tc.failed_at_stage IS NULL') && ce.includes('_tc.called_at >= _ts.at'), ce);
assert.ok(dealsMetricCond(called).includes('_tc.deal_id = d.deal_id'));

console.log('OK: deals taken into work');
