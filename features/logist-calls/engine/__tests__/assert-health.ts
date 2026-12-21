/**
 * Assert-скрипт: итоговая метка «кого чинить» (../model.ts healthStatus). Запуск: npm run test:logist-calls
 */
import assert from 'node:assert/strict';
import { healthStatus, type SourceAgg } from '../model';

const z: SourceAgg = { lastAt: null, n7: 0, n14: 0, talk14: 0, rec14: 0, tr14: 0, total: 0 };
const a = (p: Partial<SourceAgg>): SourceAgg => ({ ...z, ...p });

assert.equal(healthStatus(z, z, false).status, 'never');
assert.equal(healthStatus(a({ total: 5, lastAt: '2026-11-01T10:00:00Z' }), z, false).status, 'no_calls');
assert.match(healthStatus(a({ total: 5, lastAt: '2026-11-01T10:00:00Z' }), z, false).label, /последний 01\.11/);
// Степанов 21.12: 3 звонка, ни одного разговора.
assert.equal(healthStatus(a({ n14: 3, total: 3 }), z, false).status, 'no_talk');
assert.equal(healthStatus(a({ n14: 3, talk14: 2, total: 3 }), z, false).status, 'no_records');
assert.equal(healthStatus(a({ n14: 3, talk14: 2, rec14: 2, total: 3 }), z, false).status, 'no_transcripts');
assert.equal(healthStatus(a({ n14: 10, talk14: 10, rec14: 10, tr14: 3, total: 10 }), z, false).status, 'partial');
// Бибиков 21.12: 117 / 97 записей / 75 расшифровок — ок.
assert.equal(healthStatus(a({ n14: 117, talk14: 100, rec14: 97, tr14: 75, total: 900 }), z, false).status, 'ok');
// Стоящий источник «все звонки» не спасает метку: его звонки не считаются.
assert.equal(healthStatus(a({ total: 1, lastAt: '2026-10-01T10:00:00Z' }), a({ n14: 9, talk14: 9, rec14: 9, tr14: 9, total: 9 }), false).status, 'no_calls');
assert.equal(healthStatus(z, a({ n14: 9, talk14: 9, rec14: 9, tr14: 9, total: 9 }), true).status, 'ok');
console.log('logist-calls health: ok');
