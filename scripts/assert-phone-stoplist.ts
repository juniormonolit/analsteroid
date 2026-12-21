// Стоп-лист номеров (21.12): нормализация, хэш, разбор события Битрикса, совпадение (главная карточка — не нарушение,
// создание vs вписанный номер), текст бота (номер только маской), получатели. Без БД и Битрикса.
// npm run test:phone-stoplist
import assert from 'node:assert/strict';
import {
  CREATED_GRACE_MS, DEFAULT_RECIPIENTS, crmEventFromBody, maskPhone, matchStoplist, normalizePhone10, phoneHash, phonesOf,
  recipientsOf, stoplistBotMessage, type EntitySnapshot, type StopEntry,
} from '../features/phone-stoplist/rules';

// Номер для тестов — выдуманный.
const P = '9001234567';

// ── нормализация ──
for (const v of ['+79001234567', '79001234567', '89001234567', '9001234567', '+7 900 123-45-67', '8 (900) 123-45-67', '+7 900 123 45 67 доб. 12']) {
  assert.equal(normalizePhone10(v), P, v);
}
for (const v of ['', null, '12345', '+44 20 7946 0958', '19001234567']) assert.equal(normalizePhone10(v), null, String(v));
assert.deepEqual(phonesOf([{ VALUE: '+79001234567' }, { VALUE: '89001234567' }, { VALUE: 'x' }]), [P]);
assert.deepEqual(phonesOf(undefined), []);

// ── хэш: совпадает с SQL encode(sha256(convert_to('9001234567','UTF8')),'hex') ──

assert.match(phoneHash(P), /^[0-9a-f]{64}$/);
assert.notEqual(phoneHash(P), phoneHash('9001234568'));
assert.equal(maskPhone('4567'), '***4567');
assert.equal(maskPhone('79001234567'), '***4567');

// ── событие Битрикса ──
assert.deepEqual(crmEventFromBody({ event: 'ONCRMCONTACTADD', 'data[FIELDS][ID]': '42' }), { event: 'ONCRMCONTACTADD', entity: 'contact', id: 42, add: true });
assert.deepEqual(crmEventFromBody({ event: 'onCrmCompanyUpdate', data: { FIELDS: { ID: 7 } } }), { event: 'ONCRMCOMPANYUPDATE', entity: 'company', id: 7, add: false });
assert.equal(crmEventFromBody({ event: 'ONCRMDEALADD', 'data[FIELDS][ID]': '1' }), null);
assert.equal(crmEventFromBody({ event: 'ONCRMCONTACTADD', 'data[FIELDS][ID]': 'abc' }), null);

// ── совпадение ──
const entry: StopEntry = { hash: phoneHash(P), last4: '4567', mainContactId: 100, mainCompanyId: 200 };
const now = new Date('2026-12-21T12:00:00Z');
const snap = (o: Partial<EntitySnapshot>): EntitySnapshot => ({
  entity: 'contact', id: 555, phones: [P], createdAt: new Date('2025-01-01T00:00:00Z'), createdBy: 1866, modifiedBy: 1917, ...o,
});
// ADD → создание, автор = создатель
let h = matchStoplist(snap({}), [entry], { add: true, now });
assert.equal(h.length, 1); assert.equal(h[0].kind, 'created'); assert.equal(h[0].actorId, 1866);
// UPDATE старой карточки → вписали номер, автор = изменивший
h = matchStoplist(snap({}), [entry], { add: false, now });
assert.equal(h[0].kind, 'updated'); assert.equal(h[0].actorId, 1917);
// UPDATE только что созданной (форма шлёт ADD+UPDATE) → всё ещё создание
h = matchStoplist(snap({ createdAt: new Date(now.getTime() - CREATED_GRACE_MS + 1000) }), [entry], { add: false, now });
assert.equal(h[0].kind, 'created');
// опрос: создана в окне опроса → создание
h = matchStoplist(snap({ createdAt: new Date('2026-12-21T11:50:00Z') }), [entry], { add: false, now, createdSince: new Date('2026-12-21T11:45:00Z') });
assert.equal(h[0].kind, 'created');
// главная карточка номера — не нарушение; та же ID у компании — нарушение (другая сущность)
assert.equal(matchStoplist(snap({ id: 100 }), [entry], { add: true, now }).length, 0);
assert.equal(matchStoplist(snap({ entity: 'company', id: 200 }), [entry], { add: true, now }).length, 0);
assert.equal(matchStoplist(snap({ entity: 'company', id: 100 }), [entry], { add: true, now }).length, 1);
// другой номер / без номеров / пустой список
assert.equal(matchStoplist(snap({ phones: ['9001234568'] }), [entry], { add: true, now }).length, 0);
assert.equal(matchStoplist(snap({ phones: [] }), [entry], { add: true, now }).length, 0);
assert.equal(matchStoplist(snap({}), [], { add: true, now }).length, 0);

// ── текст бота: маска, ссылки на новую и главную, номера целиком нет ──
const created = matchStoplist(snap({}), [entry], { add: true, now })[0];
const msg = stoplistBotMessage({ hit: created, entity: 'contact', id: 555, actorName: 'Смирнов Денис', portal: 'https://example.bitrix24.ru/' });
assert.ok(msg.includes('***4567'));
assert.ok(!msg.includes(P) && !msg.includes('123-45-67'));
assert.ok(msg.includes('Создал: Смирнов Денис'));
assert.ok(msg.includes('[URL=https://example.bitrix24.ru/crm/contact/details/555/]контакт 555[/URL]'));
assert.ok(msg.includes('[URL=https://example.bitrix24.ru/crm/contact/details/100/]контакт 100[/URL]'));
assert.ok(msg.includes('[URL=https://example.bitrix24.ru/crm/company/details/200/]компания 200[/URL]'));
const upd = matchStoplist(snap({ entity: 'company', id: 9 }), [{ ...entry, mainContactId: null }], { add: false, now })[0];
const msg2 = stoplistBotMessage({ hit: upd, entity: 'company', id: 9, actorName: null, portal: 'https://p' });
assert.ok(msg2.includes('В карточку компании вписали номер'));
assert.ok(msg2.includes('Изменил: не удалось определить'));
assert.ok(!msg2.includes('контакт 100'));

// ── получатели ──
assert.deepEqual(recipientsOf(undefined), DEFAULT_RECIPIENTS);
assert.deepEqual(recipientsOf({ recipients: [] }), DEFAULT_RECIPIENTS);
assert.deepEqual(recipientsOf({ recipients: ['2098', 'x', 5] }), ['2098', '5']);

console.log('phone-stoplist: ok');

// ── isStoplistedPhone: форматы va.calls / call_events, мусорный префикс АТС ──
{
  const { isStoplistedPhone } = await import('../features/phone-stoplist/rules');
  const hs = new Set([phoneHash(P)]);
  for (const v of ['+79001234567', '89001234567', '9001234567', '+024789001234567']) assert.equal(isStoplistedPhone(v, hs), true, v);
  for (const v of ['+79001234568', '', null, '12345']) assert.equal(isStoplistedPhone(v, hs), false, String(v));
  assert.equal(isStoplistedPhone('+79001234567', new Set()), false);
  console.log('phone-stoplist isStoplistedPhone: ok');
}
