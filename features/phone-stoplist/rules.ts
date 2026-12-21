// Стоп-лист номеров для карточек заказчиков (задача владельца 21.12, дубли по одному номеру).
// Чистые функции — без БД и Битрикса, покрыты scripts/assert-phone-stoplist.ts.
//
// Номер в нашей БД хранится только хэшем (sha256 от 10 последних цифр) + последние 4 цифры для маски «***1234»:
// таблица стоп-листа не должна быть списком телефонов клиентов в открытом виде (ПДн).
import { createHash } from 'node:crypto';

export type CrmEntityType = 'contact' | 'company';
export type CrmEventName = 'ONCRMCONTACTADD' | 'ONCRMCONTACTUPDATE' | 'ONCRMCOMPANYADD' | 'ONCRMCOMPANYUPDATE';

/** Российский номер → 10 цифр без кода страны (9XXXXXXXXX). Не номер (короткий, иностранный, добавочный хвост) — null. */
export function normalizePhone10(raw: unknown): string | null {
  const d = String(raw ?? '').replace(/\D/g, '');
  if (d.length === 10) return d;
  if (d.length === 11 && (d[0] === '7' || d[0] === '8')) return d.slice(1);
  // «+7 931 … доб. 12» — добавочный хвост: первые 11 цифр, если похожи на номер РФ.
  if (d.length > 11 && (d[0] === '7' || d[0] === '8')) return d.slice(1, 11);
  return null;
}

export function phoneHash(phone10: string): string {
  return createHash('sha256').update(phone10, 'utf8').digest('hex');
}

/** Маска для текстов бота, журнала и логов: «***7550». */
export function maskPhone(last4: string): string {
  return `***${String(last4).replace(/\D/g, '').slice(-4)}`;
}

/** Мультиполе PHONE Битрикса ([{VALUE:'…'}]) → уникальные нормализованные номера. */
export function phonesOf(field: unknown): string[] {
  if (!Array.isArray(field)) return [];
  const out = new Set<string>();
  for (const p of field) {
    const v = normalizePhone10((p as { VALUE?: unknown })?.VALUE);
    if (v) out.add(v);
  }
  return [...out];
}

const EVENTS: Record<string, { entity: CrmEntityType; add: boolean }> = {
  ONCRMCONTACTADD: { entity: 'contact', add: true },
  ONCRMCONTACTUPDATE: { entity: 'contact', add: false },
  ONCRMCOMPANYADD: { entity: 'company', add: true },
  ONCRMCOMPANYUPDATE: { entity: 'company', add: false },
};

/** Тело исходящего вебхука Битрикса (форма `data[FIELDS][ID]` или JSON) → что проверять. Чужое событие — null. */
export function crmEventFromBody(data: Record<string, unknown>): { event: CrmEventName; entity: CrmEntityType; id: number; add: boolean } | null {
  const event = String(data.event ?? '').toUpperCase();
  const meta = EVENTS[event];
  if (!meta) return null;
  const d = (data.data && typeof data.data === 'object' ? data.data : {}) as Record<string, unknown>;
  const fields = (d.FIELDS && typeof d.FIELDS === 'object' ? d.FIELDS : {}) as Record<string, unknown>;
  const id = Number(fields.ID ?? data['data[FIELDS][ID]']);
  if (!Number.isInteger(id) || id <= 0) return null;
  return { event: event as CrmEventName, entity: meta.entity, id, add: meta.add };
}

export interface StopEntry { hash: string; last4: string; mainContactId: number | null; mainCompanyId: number | null }

export interface EntitySnapshot {
  entity: CrmEntityType;
  id: number;
  phones: string[];          // нормализованные
  createdAt: Date | null;
  createdBy: number | null;
  modifiedBy: number | null;
}

export interface StopHit { entry: StopEntry; kind: 'created' | 'updated'; actorId: number | null }

/** Сколько после создания карточки событие UPDATE ещё считаем «созданием» (форма создания часто шлёт ADD+UPDATE). */
export const CREATED_GRACE_MS = 15 * 60_000;

/**
 * Совпадения карточки со стоп-листом. Главная карточка номера (куда склеили) — не нарушение.
 * `created` — событие ADD или карточка создана не раньше createdSince (опрос: начало окна; событие — CREATED_GRACE_MS назад);
 * иначе номер вписали в старую карточку.
 */
export function matchStoplist(
  e: EntitySnapshot, list: StopEntry[], opts: { add: boolean; now: Date; createdSince?: Date },
): StopHit[] {
  if (e.phones.length === 0 || list.length === 0) return [];
  const hashes = new Set(e.phones.map(phoneHash));
  const since = opts.createdSince ?? new Date(opts.now.getTime() - CREATED_GRACE_MS);
  const created = opts.add || (e.createdAt !== null && e.createdAt.getTime() >= since.getTime());
  const out: StopHit[] = [];
  for (const entry of list) {
    if (!hashes.has(entry.hash)) continue;
    const mainId = e.entity === 'contact' ? entry.mainContactId : entry.mainCompanyId;
    if (mainId !== null && mainId === e.id) continue;
    out.push({ entry, kind: created ? 'created' : 'updated', actorId: created ? e.createdBy : (e.modifiedBy ?? e.createdBy) });
  }
  return out;
}

const ENTITY_WORD: Record<CrmEntityType, string> = { contact: 'контакта', company: 'компании' };

export function crmUrl(portal: string, entity: CrmEntityType, id: number): string {
  return `${portal.replace(/\/+$/, '')}/crm/${entity}/details/${id}/`;
}

/** Текст бота «Монолитика». Номер — только маской. BB-коды Битрикса: B, URL. */
export function stoplistBotMessage(p: {
  hit: StopHit; entity: CrmEntityType; id: number; actorName: string | null; portal: string;
}): string {
  const { hit, entity, id, portal } = p;
  const mask = maskPhone(hit.entry.last4);
  const head = hit.kind === 'created'
    ? `[B]Новая карточка ${ENTITY_WORD[entity]} с номером из стоп-листа ${mask}[/B]`
    : `[B]В карточку ${ENTITY_WORD[entity]} вписали номер из стоп-листа ${mask}[/B]`;
  const lines = [head];
  lines.push(`${hit.kind === 'created' ? 'Создал' : 'Изменил'}: ${p.actorName ?? 'не удалось определить'}`);
  lines.push(`Новая карточка: [URL=${crmUrl(portal, entity, id)}]${entity === 'contact' ? 'контакт' : 'компания'} ${id}[/URL]`);
  const main: string[] = [];
  if (hit.entry.mainContactId) main.push(`[URL=${crmUrl(portal, 'contact', hit.entry.mainContactId)}]контакт ${hit.entry.mainContactId}[/URL]`);
  if (hit.entry.mainCompanyId) main.push(`[URL=${crmUrl(portal, 'company', hit.entry.mainCompanyId)}]компания ${hit.entry.mainCompanyId}[/URL]`);
  lines.push(`Главная карточка: ${main.length ? main.join(' · ') : 'не задана'}`);
  lines.push('С этим номером новые карточки не заводим — работаем в главной. Карточку никто не удалял: решите, склеить ли её с главной.');
  return lines.join('\n');
}

/** Получатели: config.recipients функции бота, иначе Осипов (1860) и Коваленко (1923) — решение владельца 21.12. */
export const DEFAULT_RECIPIENTS = ['1860', '1923'];
export function recipientsOf(config: { recipients?: unknown } | null | undefined): string[] {
  const r = Array.isArray(config?.recipients) ? config!.recipients.map(String).filter(s => /^\d+$/.test(s)) : [];
  return r.length ? r : DEFAULT_RECIPIENTS;
}

/** Номер из стоп-листа? Любой формат (+7…, 8…, 10 цифр, мусорный префикс АТС — normalizePhone10 берёт как есть). */
export function isStoplistedPhone(raw: unknown, hashes: ReadonlySet<string>): boolean {
  if (hashes.size === 0) return false;
  const d = String(raw ?? '').replace(/\D/g, '');
  // АТС дописывает префиксы линий — реальный номер в хвосте (как normalizePhone в callControl): пробуем и хвост 10 цифр.
  const p = normalizePhone10(d) ?? (d.length > 11 ? d.slice(-10) : null);
  return p !== null && hashes.has(phoneHash(p));
}
