// Открытая карточка задачи канбана больших чеков: описание, товары сделки, чат задачи.
// Всё — чтение Битрикса по запросу (открыли карточку), на доску не влияет.
import { bx } from '@/lib/bitrix/notify';
import { read, taskWebhook } from '@/features/repeat-kanban/engine/createDeal';
import { stripBb } from '@/features/repeat-kanban/engine/taskNotes';
import type { BxBigTask } from './actions';
import { isPickupAddress, parseAddressCoords } from '@/lib/bitrix/addressUtils';
import { buildBrief, type BigTaskBrief, type BriefDeal } from './taskBrief';
import { REL_SELECT_PUBLIC, relatedOfDeal, type BxRelRow } from './enrich';
import type { BigRelatedTask } from './types';
import { BIG_DEALS_GROUP_IDS } from './config';

export interface BigChatMessage { id: number; author: string | null; authorId: string; at: string; text: string; system: boolean;
  /** Исходный BB-текст (даты [TIMESTAMP] уже подставлены) — лента рисует ссылки/жирный/упоминания (ui/BbText). */
  bb?: string; /** Вложенные файлы (картинки и т.п.): имя и ссылка на просмотр в Битриксе. */ files?: BigChatFile[];
  /** Сообщение исправлено (params.IS_EDITED Битрикса) — «изменено» в ленте. */ edited?: boolean }
/** Файл из чата задачи. Вебхуку Битрикс не отдаёт ни имя, ни сам файл (disk.file.get — «нет доступа», проверено 23.11
 *  и 30.11): открывается через сервер приложения (engine/files.ts, роут task/{id}/file/{fileId}) — от имени смотрящего,
 *  потом вебхуком, иначе уводит в Битрикс (url — /disk/showFile/{id}/). name — «файл», пока имя неизвестно. */
export interface BigChatFile { name: string; url: string | null; /** id файла Диска (FILE_ID сообщения). */ id?: string }
/** Сделка «как в Битриксе» — то, ради чего заходят в сделку. Свежий crm.deal.get (тот же вызов, что для «Задачи»):
 *  адреса, даты поставки и комментария в sa.deals нет, а стадия/сумма там отстают от Битрикса на синк. */
export interface BigDealCard {
  amount: number | null;
  stageId: string | null;
  contactName: string | null;
  company: string | null;
  /** Первый телефон: контакта, нет — компании. */
  phone: string | null;
  /** Адрес доставки; «Париж» — самовывоз (правило проекта) → pickup. */
  address: string | null;
  pickup: boolean;
  /** Дата поставки (UF_CRM_1744960397885), ISO. */
  deliveryAt: string | null;
  purpose: string | null;
  createdAt: string | null;
  stageAt: string | null;
  lastActivityAt: string | null;
  /** Комментарий сделки (COMMENTS, без BB). */
  comment: string | null;
}
export interface BigDealProduct { name: string; qty: number; price: number; sum: number; unit: string | null }
export interface BigTaskDetails {
  taskId: number;
  status: string;
  taskControl: boolean;
  responsibleId: string | null;
  creatorId: string | null;
  /** Описание без BB-кодов (переносы строк сохранены). */
  description: string;
  /** Разобранные поля описания: «Клиент», «Товары», «Цели», «Есть ли цена дешевле», «Дата поставки…». */
  fields: { label: string; value: string }[];
  /** Строки товаров из описания задачи. */
  taskProducts: string[];
  /** Вопросы менеджеру из описания («1. Когда нужен материал…») — из полей вырезаны, показываются кнопками у чата. */
  questions: string[];
  /** Сделка задачи и первый телефон её контакта/компании (crm.contact.get / crm.company.get). */
  dealId: number | null;
  phone: string | null;
  /** РОП исполнителя по оргструктуре (sa.org_resolved_hierarchy) — кнопка «Отметить РОПа» в чате (роут дописывает). */
  rop?: { id: string; name: string } | null;
  dealProducts: BigDealProduct[] | null;
  /** Ключевые поля сделки на вкладке «Работа» (собрание 30.11: «чтобы из карточки вообще не нужно было выходить»). */
  dealCard?: BigDealCard | null;
  /** Товары сделки не совпадают с товарами из описания (по названиям). */
  productsChanged: boolean;
  chat: BigChatMessage[];
  /** «Задача» целиком: поля описания + сделки + запросов логисту, товары при постановке, цена конкурента (taskBrief.ts). */
  brief?: BigTaskBrief;
  /** Участники задачи из Битрикса (свежие, не из снимка доски). */
  auditors: string[];
  accomplices: string[];
  /** Все задачи сделки вне проектов БЧ — живым запросом, без ограничения по давности (15.12). Окно дополняет ими
   *  список с доски (индекс — только изменённые за 14 дней). Нет сделки / Битрикс не ответил — []. */
  related?: BigRelatedTask[];
  /** Кто смотрит: Bitrix id и может ли управлять ЭТОЙ задачей (роут дописывает). */
  viewer?: { id: string | null; canManage: boolean };
}

export interface BxTaskFull extends BxBigTask { description?: string; chatId?: number | string | null }

const crmWebhook = () => (process.env.BITRIX_WEBHOOK_URL_2 || process.env.BITRIX_WEBHOOK_URL || '').replace(/\/+$/, '');

/** «[b]Клиент: [/b]Максим» → поля; «Товары:» — многострочное до следующего «[b]…:». */
export function parseDescription(raw: string): { fields: { label: string; value: string }[]; taskProducts: string[]; questions: string[] } {
  const fields: { label: string; value: string }[] = [];
  // Вопросы — нумерованные строки «1. …» после полей (сверено 18.11 на 179058/179059: «1. Когда нужен материал / …»,
  // «5. Какие следующие договоренности»). Вырезаем их из значений, чтобы не было двух блоков вопросов (РОП 18.11).
  const questions: string[] = [];
  const QRE = /^\s*\d{1,2}[.)]\s+(.{3,300})$/;
  const dropQuestions = (v: string) => v.split('\n').filter(line => {
    const q = QRE.exec(stripBb(line));
    if (q) { const t = q[1].trim(); if (!questions.includes(t)) questions.push(t); return false; }
    return true;
  }).join('\n');
  const re = /\[b\]\s*([^\[\]:]{2,60}):\s*\[\/b\]([\s\S]*?)(?=\[b\]\s*[^\[\]:]{2,60}:\s*\[\/b\]|$)/gi;
  let m: RegExpExecArray | null;
  // В «Товарах» нумерацию не трогаем — там строки позиций, не вопросы.
  while ((m = re.exec(raw))) fields.push({ label: m[1].trim(), value: (/^товары/i.test(m[1].trim()) ? (x: string) => x : dropQuestions)(stripBb(m[2].replace(/\r/g, ''))).replace(/https?:\/\/\S+\/crm\/deal\/details\/\d+\/?/g, '').trim() });
  const goods = fields.find(f => /^товары/i.test(f.label));
  const taskProducts = (goods?.value ?? '').split('\n').map(s => s.trim()).filter(s => s && !/^общая сумма/i.test(s));
  return { fields, taskProducts, questions };
}

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/g, ' ').trim();

export function productsDiffer(taskProducts: string[], deal: BigDealProduct[] | null): boolean {
  if (!deal || !taskProducts.length) return false;
  const inTask = taskProducts.map(norm);
  const dealNames = deal.map(p => norm(p.name)).filter(Boolean);
  if (dealNames.length !== inTask.length) return true;
  return dealNames.some(n => !inTask.some(t => t.startsWith(n) || t.includes(n)));
}

export async function fetchTaskDetails(t: BxTaskFull, dealId: number | null): Promise<BigTaskDetails> {
  const raw = String(t.description ?? '');
  const { fields, taskProducts, questions } = parseDescription(raw);
  const dealRow = dealId ? await fetchDeal(dealId).catch(() => null) : null;
  const [dealProducts, client, chat, dealTasks] = await Promise.all([
    dealId ? fetchDealProducts(dealId) : Promise.resolve(null),
    dealRow ? fetchClient(dealRow).catch(() => null) : Promise.resolve(null),
    t.chatId ? fetchChat(Number(t.chatId)).catch(e => { console.warn('[big-deals details] чат', e instanceof Error ? e.message : e); return [] as BigChatMessage[]; }) : Promise.resolve([] as BigChatMessage[]),
    dealId ? fetchDealTasks(dealId, Number(t.id)).catch(e => { console.warn('[big-deals details] задачи сделки', e instanceof Error ? e.message : e); return EMPTY_DEAL_TASKS; }) : Promise.resolve(EMPTY_DEAL_TASKS),
  ]);
  const relatedDescriptions = dealTasks.descriptions;
  const brief = buildBrief({
    descFields: fields, taskProductLines: taskProducts, relatedDescriptions,
    deal: dealRow ? {
      ADDRESS: str(dealRow.UF_ADDRESS_COORDS_INPUT), PURPOSE: str(dealRow.UF_CRM_1789046051), DELIVERY: str(dealRow.UF_CRM_1744960397885),
      COMMENTS: str(dealRow.COMMENTS),
    } satisfies BriefDeal : null,
  });
  return {
    taskId: Number(t.id),
    status: String(t.status ?? ''),
    taskControl: String(t.taskControl ?? '').toUpperCase() === 'Y',
    responsibleId: t.responsibleId ? String(t.responsibleId) : null,
    creatorId: t.createdBy ? String(t.createdBy) : null,
    description: stripBb(raw).slice(0, 8000),
    fields,
    taskProducts,
    questions,
    dealId,
    phone: client?.phone ?? null,
    dealProducts,
    dealCard: dealRow ? dealCardOf(dealRow, client) : null,
    productsChanged: productsDiffer(taskProducts, dealProducts),
    chat,
    brief,
    auditors: (t.auditors ?? []).map(String),
    accomplices: (t.accomplices ?? []).map(String),
    related: dealTasks.related,
  };
}

async function fetchDealProducts(dealId: number): Promise<BigDealProduct[] | null> {
  const w = crmWebhook();
  if (!w) return null;
  const res = await bx(w, 'crm.deal.productrows.get', { id: dealId }).catch(() => null) as { result?: { PRODUCT_NAME: string; QUANTITY: number | string; PRICE: number | string; MEASURE_NAME?: string | null }[] } | null;
  if (!res?.result) return null;
  return res.result.map(p => {
    const qty = Number(p.QUANTITY) || 0, price = Number(p.PRICE) || 0;
    return { name: String(p.PRODUCT_NAME ?? ''), qty, price, sum: Math.round(qty * price), unit: p.MEASURE_NAME ?? null };
  });
}

type DealRow = Record<string, unknown> & { CONTACT_ID?: string | null; COMPANY_ID?: string | null };
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);

async function fetchDeal(dealId: number): Promise<DealRow | null> {
  const w = crmWebhook();
  if (!w) return null;
  const r = await bx(w, 'crm.deal.get', { id: dealId }) as { result?: DealRow };
  return r.result ?? null;
}

/** Блок «Сделка» окна задачи без задачи БЧ — окно Задачника (ТЗ 08.12 «единый канбан», этап 2): свежий crm.deal.get +
 *  клиент. null — нет вебхука CRM / сделки. */
export async function fetchDealCard(dealId: number): Promise<{ card: BigDealCard; contactId: number | null; companyId: number | null } | null> {
  const row = await fetchDeal(dealId).catch(() => null);
  if (!row) return null;
  const client = await fetchClient(row).catch(() => null);
  return { card: dealCardOf(row, client), contactId: Number(row.CONTACT_ID) || null, companyId: Number(row.COMPANY_ID) || null };
}

const EMPTY_DEAL_TASKS: { descriptions: string[]; related: BigRelatedTask[] } = { descriptions: [], related: [] };

/** Все задачи сделки одним запросом (~1 с; фильтр UF_CRM_TASK = D_<id>, без ограничения по давности — 50 самых новых
 *  по ID: у сделки столько задач не бывает, а давность и есть то, из-за чего старые задачи пропадали, 15.12):
 *  описания (запросы логисту/снабжению — форма оплаты, комментарий менеджера, цена конкурента) для сводки и
 *  список «задачи по сделке» для вкладок окна (вне проектов БЧ, закрытые тоже). */
async function fetchDealTasks(dealId: number, selfId: number): Promise<{ descriptions: string[]; related: BigRelatedTask[] }> {
  const r = await read<{ tasks?: (BxRelRow & { description?: string })[] }>('tasks.task.list', {
    filter: { UF_CRM_TASK: `D_${dealId}` }, select: [...REL_SELECT_PUBLIC, 'DESCRIPTION'], order: { ID: 'desc' },
  });
  const rows = (r?.tasks ?? []).filter(x => Number(x.id) !== selfId);
  return {
    descriptions: rows.map(x => String(x.description ?? '')).filter(Boolean).slice(0, 10),
    related: relatedOfDeal(dealId, rows),
  };
}

/** Все задачи сделки списком для вкладок окна задачи Задачника (встреча владельца 17.12: «пускай будет всё в одном»):
 *  тот же запрос, что у окна БЧ, но задачи проектов БЧ НЕ отбрасываются — в Задачнике задача БЧ по сделке тоже вкладка.
 *  excludeId — задача Битрикса самого окна (её чат и так справа). */
export async function fetchDealTaskList(dealId: number, excludeId: number | null): Promise<BigRelatedTask[]> {
  const r = await read<{ tasks?: BxRelRow[] }>('tasks.task.list', {
    filter: { UF_CRM_TASK: `D_${dealId}` }, select: [...REL_SELECT_PUBLIC], order: { ID: 'desc' },
  });
  const rows = (r?.tasks ?? []).filter(x => Number(x.id) !== excludeId);
  // Задача из проекта БЧ подписана «Задача БЧ», а не названием проекта («МСК Большие сделки НЦ»).
  const big = new Set(rows.filter(x => BIG_DEALS_GROUP_IDS.includes(Number(x.groupId))).map(x => Number(x.id)));
  return relatedOfDeal(dealId, rows, { keepBig: true }).map(t => (big.has(t.id) ? { ...t, groupName: 'Задача БЧ' } : t));
}

interface ClientInfo { phone: string | null; contactName: string | null; companyName: string | null }

/** Клиент сделки: имя контакта, название компании и первый телефон (контакт, нет — компания). Только чтение CRM. */
async function fetchClient(deal: DealRow): Promise<ClientInfo> {
  const w = crmWebhook();
  const out: ClientInfo = { phone: null, contactName: null, companyName: null };
  if (!w) return out;
  type Ent = { result?: { PHONE?: { VALUE?: string }[]; NAME?: string; LAST_NAME?: string; SECOND_NAME?: string; TITLE?: string } } | null;
  const first = (r: Ent) => (r?.result?.PHONE ?? []).map(p => String(p.VALUE ?? '').trim()).find(Boolean) ?? null;
  const contactId = Number(deal.CONTACT_ID) || 0, companyId = Number(deal.COMPANY_ID) || 0;
  const [c, k] = await Promise.all([
    contactId ? bx(w, 'crm.contact.get', { id: contactId }).catch(() => null) as Promise<Ent> : Promise.resolve(null),
    companyId ? bx(w, 'crm.company.get', { id: companyId }).catch(() => null) as Promise<Ent> : Promise.resolve(null),
  ]);
  out.contactName = c?.result ? [c.result.NAME, c.result.SECOND_NAME, c.result.LAST_NAME].map(x => String(x ?? '').trim()).filter(Boolean).join(' ') || null : null;
  out.companyName = str(k?.result?.TITLE);
  out.phone = first(c) ?? first(k);
  return out;
}

const iso = (v: unknown) => { const x = str(v); return x && Number.isFinite(Date.parse(x)) ? new Date(x).toISOString() : null; };

export function dealCardOf(d: DealRow, client: ClientInfo | null): BigDealCard {
  const addr = parseAddressCoords(str(d.UF_ADDRESS_COORDS_INPUT) ?? str(d.UF_ADDRESS_COORDS)).address;
  const comment = str(d.COMMENTS) ? stripBb(String(d.COMMENTS)).trim().slice(0, 3000) || null : null;
  return {
    amount: d.OPPORTUNITY != null && d.OPPORTUNITY !== '' ? Number(d.OPPORTUNITY) || 0 : null,
    stageId: str(d.STAGE_ID),
    contactName: client?.contactName ?? null,
    company: client?.companyName ?? null,
    phone: client?.phone ?? null,
    address: addr,
    pickup: isPickupAddress(addr),
    deliveryAt: iso(d.UF_CRM_1744960397885),
    purpose: str(d.UF_CRM_1789046051),
    createdAt: iso(d.DATE_CREATE),
    stageAt: iso(d.MOVED_TIME),
    lastActivityAt: iso(d.LAST_ACTIVITY_TIME),
    comment,
  };
}

interface ImMessage { id: number; author_id: number; date: string; text: string; params?: { FILE_ID?: (number | string)[]; IS_EDITED?: string } | null }
interface ImUser { id: number; name: string }
interface ImFile { id: number | string; name?: string }

/** Просмотр файла Диска в Битриксе (портал — из вебхука задач). Нет портала — без ссылки. */
function fileUrl(id: number | string): string | null {
  if (!/^\d{1,12}$/.test(String(id))) return null;
  try { return `${new URL(taskWebhook()).origin}/disk/showFile/${id}/?&ncc=1`; } catch { return null; }
}

/** [TIMESTAMP=1795531800 FORMAT=LONG_DATE_FORMAT], [TIMESTAMP=… FORMAT=SHORT_TIME_FORMAT] → «25.11.2026, 17:50» (МСК).
 *  Раньше stripBb вырезал их в пустоту: «установил крайний срок задачи на , » (Fable 25.11, аудит п.5). */
export function fillTimestamps(raw: string): string {
  return raw.replace(/\[TIMESTAMP=(\d{9,11})(?:\s+FORMAT=([A-Z_]+))?\]/g, (_m, ts: string, fmt?: string) => {
    const d = new Date(Number(ts) * 1000);
    if (fmt && /TIME/.test(fmt) && !/DATE/.test(fmt)) return d.toLocaleTimeString('ru-RU', { timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit' });
    if (fmt && /DATE/.test(fmt) && !/TIME/.test(fmt)) return d.toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' });
    return d.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  });
}

export async function fetchChat(chatId: number): Promise<BigChatMessage[]> {
  const r = await read<{ messages?: ImMessage[]; users?: ImUser[]; files?: ImFile[] | Record<string, ImFile> }>('im.dialog.messages.get', { DIALOG_ID: `chat${chatId}`, LIMIT: 50 });
  const users = new Map((r?.users ?? []).map(u => [Number(u.id), u.name]));
  // files — массив или объект по id (PHP); вебхуку без доступа к файлам Битрикс отдаёт пусто — тогда «файл».
  const fileList = Array.isArray(r?.files) ? r.files : Object.values(r?.files ?? {});
  const fileNames = new Map(fileList.map(f => [Number(f.id), f.name ?? 'файл']));
  // Сообщение с одной картинкой — пустой текст + params.FILE_ID. Раньше такие отбрасывались, и фото в ленте
  // Монолитики не было вовсе (18.11, РОП Осипов: «фотка не отправилась»).
  return (r?.messages ?? [])
    .map(m => ({ m, bb: fillTimestamps(m.text ?? ''), files: (m.params?.FILE_ID ?? []).map(id => ({ id: String(id), name: fileNames.get(Number(id)) ?? 'файл', url: fileUrl(id) })) }))
    .map(x => ({ ...x, text: stripBb(x.bb) }))
    .filter(x => x.text.length > 0 || x.files.length > 0)
    .sort((a, b) => a.m.date.localeCompare(b.m.date))
    .map(({ m, text, bb, files }) => ({
      id: m.id, author: users.get(m.author_id) ?? null, authorId: String(m.author_id),
      at: new Date(m.date).toISOString(), text: text.slice(0, 3000), bb: bb.slice(0, 4000), system: m.author_id === 0,
      ...(files.length ? { files } : {}),
      ...(m.params?.IS_EDITED === 'Y' ? { edited: true } : {}),
    }));
}
