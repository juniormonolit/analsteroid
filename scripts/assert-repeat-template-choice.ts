// Повторка: какой шаблон уходит заказчику, когда его не выбрали руками (24.12: юрлицу — скрипт для юрлиц).
// Запуск: npm run test:repeat-template-choice
import assert from 'node:assert/strict';
import { stub } from './test-stubs/state.ts';
import { defaultHint, defaultTemplateFor, isLegalClientKey } from '../features/repeat-kanban/engine/templateChoice.ts';

const chl = { id: 4, isDefault: true, isDefaultUl: false }, ul = { id: 3, isDefault: false, isDefaultUl: true }, other = { id: 1, isDefault: false };
assert.deepEqual(['c1', 'k1', 'x1'].map(isLegalClientKey), [false, true, true]);
assert.equal(defaultTemplateFor([other, chl, ul], 'c1')!.id, 4);
assert.equal(defaultTemplateFor([other, chl, ul], 'k1')!.id, 3);
assert.equal(defaultTemplateFor([other, chl, ul], 'x1')!.id, 3);
assert.equal(defaultTemplateFor([other, chl, ul])!.id, 4, 'заказчик неизвестен — общий');
assert.equal(defaultTemplateFor([other, chl], 'k1')!.id, 4, 'для юрлиц не отмечен — общий, как раньше');
assert.equal(defaultTemplateFor([other], 'k1')!.id, 1);
assert.equal(defaultTemplateFor([], 'k1'), null);
assert.equal(defaultHint(ul), 'для юрлиц');
assert.equal(defaultHint(other), null);

// Настоящий getTemplate / setDefaultUl (БД — заглушка)
const { getTemplate, setDefaultUl } = await import('../features/repeat-kanban/engine/settings.ts');
stub().query = (sql: string) => /FROM repeat_kanban_templates/.test(sql) ? { rows: [
  { id: '4', name: 'ЧЛ', body: 'ч', is_default: true, is_default_ul: false },
  { id: '3', name: 'ЮЛ', body: 'ю', is_default: false, is_default_ul: true },
  { id: '1', name: 'Др', body: 'д', is_default: false, is_default_ul: null },
] } : { rows: [] };
assert.equal((await getTemplate(null, 'k27062'))!.id, 3);
assert.equal((await getTemplate(null, 'c5'))!.id, 4);
assert.equal((await getTemplate(1, 'k27062'))!.id, 1, 'выбран явно — уходит он');
assert.equal(await getTemplate(99, 'k27062'), null);
const n = stub().queries.length;
await setDefaultUl(3, true, 't'); await setDefaultUl(3, false, 't');
const [on, off] = stub().queries.slice(n);
assert.ok(/INSERT INTO repeat_kanban_settings/.test(on.sql) && on.params[1] === 3);
assert.ok(/DELETE FROM repeat_kanban_settings WHERE key = \$1 AND value/.test(off.sql), 'снимает только свою отметку');
console.log('repeat-template-choice: ok');
