// Тексты ошибки отчёта (#14617): пустого «Ошибка:» не бывает.
// Запуск: node --experimental-strip-types scripts/assert-report-error.ts
import assert from 'node:assert/strict';
import { reportFailureText, reportResponseError } from '../lib/reports/reportError.ts';

assert.match(reportFailureText(new Error('timeout exceeded when trying to connect')), /не успела/);
assert.match(reportFailureText(new Error('canceling statement due to statement timeout')), /не успела/);
assert.match(reportFailureText(new Error('relation "x" does not exist')), /сбоя на сервере/);
assert.ok(!reportFailureText(new Error('SELECT secret_column')).includes('secret_column'), 'текст базы наружу не идёт');

assert.equal(reportResponseError(403, '{"error":"Этот менеджер вам недоступен"}'), 'Этот менеджер вам недоступен');
assert.match(reportResponseError(500, ''), /код 500/);
assert.match(reportResponseError(502, '<html>Bad gateway</html>'), /не ответил вовремя/);
assert.match(reportResponseError(401, '{}'), /Сессия/);
console.log('ok');
