// Карточка повторки видна по исполнителю задачи (features/repeat-kanban/engine/taskOwnersShared.ts, 22.12).
import assert from 'node:assert/strict';
import { clientKeyOfDeal, pickTaskOwnerRows } from '../features/repeat-kanban/engine/taskOwnersShared';

const d = (o: object) => ({ dealId: 1, funnelId: 3, contactId: null, companyId: null, ...o });
assert.equal(clientKeyOfDeal(d({ funnelId: 2, contactId: 135875 })), 'c135875');
assert.equal(clientKeyOfDeal(d({ funnelId: 2, contactId: 5, companyId: 7 })), 'c5', 'физ — по контакту');
assert.equal(clientKeyOfDeal(d({ contactId: 5, companyId: 7 })), 'k7');
assert.equal(clientKeyOfDeal(d({ contactId: 5 })), 'x5', 'юр без компании');
assert.equal(clientKeyOfDeal(d({})), null);
assert.equal(clientKeyOfDeal(d({}), { contactId: null, companyId: 627 }), 'k627', 'клиента потерял синк — из Битрикса');
assert.equal(clientKeyOfDeal(d({ contactId: 5 }), { contactId: 9, companyId: 9 }), 'x5', 'свой клиент есть — поправка не нужна');

const row = (clientKey: string, memberKeys = [clientKey]) => ({ clientKey, memberKeys });
const snap = new Map([[2037, [row('c1'), row('c2')]], [1859, [row('k3')]], [1939, [row('k4', ['k4', 'x5'])]]]);
const got = pickTaskOwnerRows(snap, new Set(['c1', 'k3', 'x5']), new Set(['k3']));
assert.deepEqual(got.map(x => [x.ownerId, x.row.clientKey]), [[2037, 'c1'], [1939, 'k4']], 'чужой менеджер и склейка — да; уже на доске и без задачи — нет');
assert.deepEqual(pickTaskOwnerRows(snap, new Set(), new Set()), []);
console.log('repeat task owners: ok');
