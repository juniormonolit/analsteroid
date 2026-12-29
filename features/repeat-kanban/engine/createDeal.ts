// Кнопка «Задача» канбана повторных продаж — по ТЗ старого канбана Битрикса
// (/crm/mltclients/, проект «Повторные продажи», группа 118; ТЗ владельца 20.10, логика
// ОДИНАКОВАЯ со старым канбаном — он остаётся жить параллельно).
//
// Сначала ищем ОТКРЫТУЮ повторную сделку заказчика (воронки 2/3) — среди всех, не только
// последней (21.10, живой случай 272639: открытая 215670 «Бронь» с 30.06 была старше
// отгруженной 267699 — канбан создал вторую сделку). Для компании — и сделки её контактов
// (контакты, встречавшиеся в сделках компании: свежие сделки часто заведены на контакт без
// компании, случай компании 20460). Открытой нет — смотрим ПОСЛЕДНЮЮ:
//   * в отказе            → возвращаем в первую стадию её воронки + «ПОСМОТРИ ЗАДАЧУ» в начало названия;
//   * отгружена / нет её  → новая сделка + «ПОСМОТРИ ЗАДАЧУ» в начале названия;
//   * в работе            → задача в эту сделку + «ПОСМОТРИ ЗАДАЧУ» в начало названия;
//   * «Продано»           → задачу не ставим: заказ в работе, ждём отгрузки (решение 20.10);
//   * «НЕ ТРОГАТЬ»        → эту сделку не трогаем, задача — в новую сделку (12.11; раньше — отказ).
// «ПОСМОТРИ ЗАДАЧУ» ставится один раз (не «ПОСМОТРИ ЗАДАЧУ ПОСМОТРИ ЗАДАЧУ»).
//
// Новая сделка — НЕ копией прошлой, как делает старый канбан («… (1)»): копия тащит
// старые отметки времени (BACKLOG 20.10). Создаём так, как менеджер создаёт из контакта
// (разбор 100 сделок 20.10: ответственный, источник, компания, реквизиты нашей компании),
// а название — «ПОСМОТРИ ЗАДАЧУ» + название прошлой сделки, как у старого канбана.
//
// Задача (как у живых задач проекта 118): группа 118, исполнитель — ответственный сделки,
// постановщик — руководитель менеджера, контроль постановщика (менеджер переводит только в
// «ждёт контроля»), срок +5 дней 19:00 без права переноса, привязка к сделке, текст по
// шаблону: отгрузки со ссылками и суммами, комментарий РОПа, анкета последней отгрузки.
import { traceBx } from './bxTrace';
import { bx } from '@/lib/bitrix/notify';
import { REPEAT_BRAK_STAGE } from '@/features/dismissal/types';
import { cached } from '@/lib/cache/redis';
import { callAsUser } from '@/lib/bitrix/userTokens';
import { analyticsDb } from '@/lib/db/clients';
import { memberKeysOf } from '@/features/customers/engine/merge';
import { DO_NOT_TOUCH_REASON, DO_NOT_TOUCH_STAGES, NEW_DEAL_STAGE, REPEAT_PROJECT_GROUP_ID, taskUrl } from './config';
import { logRecommendations } from './recommendations';
import { ROP_TOKEN, type TaskParticipants } from './participants';
import { freshMemoForClientKey, markMemoInserted } from '@/features/ai-analysis/engine/memoStore';
import { blockBb, memoLinesBb, splitComment } from '@/features/ai-analysis/engine/memo';

export class DealCreateError extends Error {}

const PREFIX = 'ПОСМОТРИ ЗАДАЧУ';
/** «Продано» повторных воронок: такую сделку не закрываем в отказ (брак канбана, Увольнятор v3). */
export const SOLD_STAGES = new Set(['C2:FINAL_INVOICE', 'C3:1']);
const DEADLINE_DAYS = 5;

/** Анкета последней отгруженной сделки — порядок и подписи как в шаблоне ТЗ. */
const QUESTIONS: { field: string; label: string; short: string }[] = [
  { field: 'UF_CRM_1789046051', label: 'Для каких целей / Что строит?', short: 'строит' },
  { field: 'UF_CRM_1765277142894', label: 'Материал приобретался на этап:', short: 'этап' },
  { field: 'UF_CRM_1765277177195', label: 'Следующий этап строительства:', short: 'следующий этап' },
  { field: 'UF_CRM_1765277542864', label: 'Следующим будет закупать:', short: 'дальше закупает' },
  { field: 'UF_CRM_1765277651257', label: 'Строитель или прораб:', short: 'кто' },
];

function crmWebhook(): string {
  // Запись сделок — вебхук BITRIX_WEBHOOK_URL_2 (scope crm на запись, как у «Разгрузки»).
  const w = process.env.BITRIX_WEBHOOK_URL_2 || process.env.BITRIX_WEBHOOK_URL || '';
  if (!w) throw new DealCreateError('Не задан вебхук Битрикса');
  return w.replace(/\/+$/, '');
}
export function taskWebhook(): string {
  // Задачи — основной вебхук: у него scope task/tasks (у _2 только crm).
  const w = process.env.BITRIX_WEBHOOK_URL || '';
  if (!w) throw new DealCreateError('Не задан BITRIX_WEBHOOK_URL');
  return w.replace(/\/+$/, '');
}

export async function read<T>(method: string, params: Record<string, unknown>): Promise<T> {
  const body = await bx(taskWebhook(), method, params).catch(e => { traceBx(method, false); throw e; }) as { result: T };
  traceBx(method, true);
  return body.result;
}

/** Запись без автоповтора: повтор после таймаута мог бы задвоить сделку/задачу. */
export async function writeOnce<T>(base: string, method: string, params: Record<string, unknown>): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${base}/${method}.json`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params), signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    traceBx(method, false);
    throw new DealCreateError(`Битрикс ${method}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const body = await res.json().catch(() => null) as { result?: T; error?: string; error_description?: string } | null;
  traceBx(method, !(!res.ok || !body || body.error || body.result === undefined || body.result === null || (body.result as unknown) === false));
  if (!res.ok || !body || body.error || body.result === undefined || body.result === null || (body.result as unknown) === false) {
    throw new DealCreateError(`Битрикс ${method}: ${body?.error ?? `HTTP ${res.status}`} ${body?.error_description ?? ''}`.trim());
  }
  return body.result;
}

interface BxEntity { ID: string; ASSIGNED_BY_ID?: string; SOURCE_ID?: string | null; SOURCE_DESCRIPTION?: string | null; COMPANY_ID?: string | null }
interface BxDeal {
  ID: string; TITLE?: string; CATEGORY_ID?: string; STAGE_ID?: string; STAGE_SEMANTIC_ID?: string;
  ASSIGNED_BY_ID?: string; MYCOMPANY_ID?: string | null; [k: string]: unknown;
}

/** Ключ заказчика → сущность. 'c' — физлицо (B2C, воронка 2); 'k' — компания и
 *  'x' (юр-сделка без карточки компании, физически контакт) — B2B, воронка 3. */
export function dealTargetOf(clientKey: string): { funnel: 2 | 3; entity: 'contact' | 'company'; id: number } {
  const id = Number(clientKey.slice(1));
  if (clientKey.startsWith('k')) return { funnel: 3, entity: 'company', id };
  return { funnel: clientKey.startsWith('x') ? 3 : 2, entity: 'contact', id };
}

const withPrefix = (title: string) => {
  const t = title.trim();
  return t.toUpperCase().includes(PREFIX) ? t : `${PREFIX} ${t}`.trim();
};

/** Тексты вариантов списочных полей сделки (анкета хранит id варианта). */
async function dealEnumTexts(): Promise<Record<string, Record<string, string>>> {
  return cached('repeat-kanban:deal-enums:v1', 24 * 3600, async () => {
    const fields = await read<Record<string, { type?: string; items?: { ID: string; VALUE: string }[] }>>('crm.deal.fields', {});
    const out: Record<string, Record<string, string>> = {};
    for (const q of QUESTIONS) {
      const f = fields?.[q.field];
      if (f?.items?.length) out[q.field] = Object.fromEntries(f.items.map(i => [String(i.ID), i.VALUE]));
    }
    return out;
  });
}

const rubFmt = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const plural = (n: number, one: string, few: string, many: string) => {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};

/** Отгрузок в описании задачи: больше — скролл на телефоне до сути; остальное — итоговой строкой. */
const SHIPPED_IN_TASK = 5;
const ddmmyyyy = (d: Date) => new Date(new Date(d).getTime() + 3 * 3600_000).toISOString().slice(0, 10).split('-').reverse().join('.');

/**
 * Текст задачи (BB-код Битрикса). Владелец 23.10 («делай всё целиком»), по разбору Fable:
 * сначала то, что нужно для звонка, потом контекст —
 *   памятка ИИ (если есть свежий анализ) → «От РОПа» (обычным текстом под заголовком; «>>» в описании не рисуется — 09.11)
 *   → последние 5 отгрузок с датами + итог → анкета последней сделки одной строкой.
 * BB-коды — только рабочие (проверено 23.10): [LIST]/[QUOTE]/[TABLE] Битрикс не рисует → «•». «>>» работает в чате, но не в описании.
 * Жирный — только в памятке и заголовках блоков; суммы обычным шрифтом.
 */
export async function buildDescription(clientKey: string, comment: string, memoBb: string | null): Promise<string> {
  const members = await memberKeysOf(clientKey); // склейка: отгрузки всех карточек человека
  // Все отгрузки людей и компаний заказчика — не только сделки, которые ключ заказчика (CLIENT_KEY_SQL) приписал
  // ему же (12.11, живой случай контакта 232342: две ранние отгрузки оформлены на компанию 34952 → ключ k34952,
  // свежие — без компании; в задачу попадали 2 из 4, карточка клиента показывала 4; новый менеджер другого отдела
  // и его РОП прошлые сделки не видят — описание задачи у них единственный источник). id контактов и компаний —
  // разные пространства, сверяем каждое со своим полем.
  const contactIds = members.filter(k => !k.startsWith('k')).map(k => Number(k.slice(1)));
  const companyIds = members.filter(k => k.startsWith('k')).map(k => Number(k.slice(1)));
  const shipped = await analyticsDb().query<{ deal_id: number; head_group_name: string | null; deal_name: string | null; amount: string | null; delivered_at: Date; n: number; total: string; first_at: Date }>(
    `SELECT deal_id, head_group_name, deal_name, amount, delivered_at,
            count(*) OVER ()::int AS n, sum(amount) OVER ()::text AS total, min(delivered_at) OVER () AS first_at
       FROM sa.deals d
      WHERE d.funnel_id IN (0,1,2,3) AND d.delivered_at IS NOT NULL
        AND (d.contact_id = ANY($1::bigint[]) OR d.company_id = ANY($2::bigint[]))
      ORDER BY delivered_at DESC, deal_id DESC LIMIT 30`,
    [contactIds, companyIds],
  );
  const lines: string[] = [];
  // Первой строкой — сколько заказчик взял у нас за всё время (идея Смекалова 18.11: «клиент брал на 8 млн,
  // а последняя сделка — доборные планки на 3 тыщи»: без LTV менеджер судит о клиенте по последней мелочи).
  const ltvRow = shipped.rows[0];
  if (ltvRow) {
    const total = rubFmt.format(Math.round(Number(ltvRow.total ?? 0)));
    lines.push(`[B]Заказчик взял у нас на ${total} ₽[/B] — ${ltvRow.n} ${plural(ltvRow.n, 'отгрузка', 'отгрузки', 'отгрузок')} с ${ddmmyyyy(ltvRow.first_at)}`, '');
  }
  if (memoBb) lines.push(memoBb, '');
  // Обычными строками (владелец 09.11: «эти скобочки убрать» — цитата «>>» в ОПИСАНИИ задачи Битрикс не рисует, видно «>>»).
  if (comment.trim()) lines.push('[B]От РОПа:[/B]', ...comment.trim().split('\n'), '');

  const rows = shipped.rows;
  if (rows.length) {
    const n = rows[0].n;
    lines.push(`[B]Отгружали[/B]${n > SHIPPED_IN_TASK ? ` [COLOR=#999999](последние ${SHIPPED_IN_TASK} из ${n})[/COLOR]` : ''}`);
    for (const r of rows.slice(0, SHIPPED_IN_TASK)) {
      const label = r.head_group_name || r.deal_name || `Сделка #${r.deal_id}`;
      lines.push(`• ${ddmmyyyy(r.delivered_at)} — [url=/crm/deal/details/${r.deal_id}/]${label}[/url] — ${rubFmt.format(Math.round(Number(r.amount ?? 0)))} ₽`);
    }
    // Итог («всего N на X ₽») — теперь первой строкой описания (LTV, 18.11).
  }

  const last = rows[0];
  if (last) {
    try {
      const [deal, enums] = await Promise.all([read<BxDeal>('crm.deal.get', { id: last.deal_id }), dealEnumTexts()]);
      const answers: string[] = [];
      for (const q of QUESTIONS) {
        const raw = deal?.[q.field];
        const vals = (Array.isArray(raw) ? raw : [raw]).filter(v => v !== null && v !== undefined && v !== '' && v !== false);
        const text = vals.map(v => enums[q.field]?.[String(v)] ?? String(v)).join(', ').trim();
        if (text) answers.push(`${q.short}: ${text}`);
      }
      if (answers.length) lines.push('', `[B]Анкета по последней сделке:[/B] ${answers.join(' · ')}`);
    } catch (e) {
      console.warn('[repeat-kanban] анкета последней отгрузки не прочиталась:', e instanceof Error ? e.message : e);
    }
  }
  return lines.join('\n').trim() || '—';
}

/** Срок по умолчанию: +5 дней, 19:00 МСК — как у задач старого канбана (если РОП не выбрал
 *  дату; канбан предлагает «до конца окна», владелец 21.10). */
export function deadlineIso(now = Date.now()): string {
  const msk = new Date(now + 3 * 3600_000 + DEADLINE_DAYS * 86_400_000);
  return `${msk.toISOString().slice(0, 10)}T19:00:00+03:00`;
}

export type RepeatDealMode = 'existing' | 'reopened' | 'created';

export interface RepeatTaskResult {
  dealId: number; dealMode: RepeatDealMode; taskId: number; responsibleId: string; createdById: string; chatPosted: boolean;
  /** Запущен бизнес-процесс «Сменить ответственного» (id процесса). */
  reassignWorkflowId?: string | null;
  /** Кого добавили соисполнителями и наблюдателями (Битрикс-id, после разворота «РОП менеджера»). */
  accomplices?: number[]; auditors?: number[];
  /** Дело на сегодня в сделке создано (11.11 — чтобы сделка попала менеджеру во 2-й цикл). */
  todoAdded?: boolean;
}

/** Шаблон бизнес-процесса Битрикса «Сменить ответственного» (сделка). Менять ответственного —
 *  ТОЛЬКО им (владелец 21.10): он перепривязывает сделку, контакт, почту и т.д. Параметр шаблона —
 *  new_responsible_id (тип «пользователь», значение user_<id>). */
export const REASSIGN_TEMPLATE_ID = 171;

/** Контакты, встречавшиеся в сделках компании (обе стороны заполнены) — по копии sa. */
export async function companyContacts(companyId: number): Promise<number[]> {
  const r = await analyticsDb().query<{ contact_id: string }>(
    `SELECT DISTINCT contact_id::text AS contact_id FROM sa.deals
      WHERE company_id = $1 AND coalesce(contact_id, 0) <> 0 AND funnel_id IN (0, 1, 2, 3) LIMIT 20`, [companyId],
  ).catch(() => ({ rows: [] as { contact_id: string }[] }));
  return r.rows.map(x => Number(x.contact_id)).filter(n => n > 0);
}

export async function startReassign(dealId: number, newResponsibleId: string): Promise<string> {
  const res = await writeOnce<string>(taskWebhook(), 'bizproc.workflow.start', {
    TEMPLATE_ID: REASSIGN_TEMPLATE_ID,
    DOCUMENT_ID: ['crm', 'CCrmDocumentDeal', `DEAL_${dealId}`],
    PARAMETERS: { new_responsible_id: `user_${newResponsibleId}` },
  });
  return String(res);
}

/** Смена менеджера (16.11, Будковский: «в новой сделке на стене товары предыдущие не отображаются»): в ленту новой
 *  сделки — комментарий с последними отгрузками и их товарами (crm.deal.productrows.get). Прошлые сделки НЕ
 *  переназначаются (16–19.11 переназначались БП 171 — отменено владельцем 19.11, история). В фоне; пауза — Битрикс вежливо. */
const PREV_SHIPPED_IN_FEED = 5;
async function postPreviousShipments(clientKey: string, newDealId: number, _newResponsibleId: string): Promise<number> {
  const members = await memberKeysOf(clientKey);
  const companies = members.filter(k => k.startsWith('k')).map(k => Number(k.slice(1)));
  const contacts = members.filter(k => !k.startsWith('k')).map(k => Number(k.slice(1)));
  // 19.11 владелец: «откатываем, исторические данные идут по пизде, старые сделки на нового менеджера не переводим» —
  // БП по прошлым сделкам больше НЕ запускается (было 16–19.11). Остаётся только список товаров прошлых отгрузок
  // в ленте новой сделки, чтобы новый менеджер видел, что заказчик брал.
  const shipped = await analyticsDb().query<{ deal_id: string; delivered_at: Date; amount: string | null; deal_name: string | null }>(
    `SELECT deal_id::text, delivered_at, amount::text, deal_name FROM sa.deals
      WHERE funnel_id IN (0,1,2,3) AND delivered_at IS NOT NULL
        AND (company_id = ANY($1::bigint[]) OR contact_id = ANY($2::bigint[]))
      ORDER BY delivered_at DESC LIMIT ${PREV_SHIPPED_IN_FEED}`,
    [companies, contacts],
  );
  const started = 0;
  if (shipped.rows.length) {
    const blocks: string[] = [];
    for (const d of shipped.rows) {
      const rows = await read<{ PRODUCT_NAME?: string; QUANTITY?: number | string; MEASURE_NAME?: string; PRICE?: number | string }[]>('crm.deal.productrows.get', { id: Number(d.deal_id) }).catch(() => null);
      const lines = (rows ?? []).slice(0, 12).map(r => `• ${String(r.PRODUCT_NAME ?? '').trim()} — ${Number(r.QUANTITY ?? 0)} ${r.MEASURE_NAME ?? ''}`.trim());
      const more = (rows?.length ?? 0) > 12 ? `\n… и ещё ${rows!.length - 12}` : '';
      blocks.push(`${ddmmyyyy(d.delivered_at)} — сделка #${d.deal_id}${d.deal_name ? ` «${d.deal_name}»` : ''}, ${rubFmt.format(Math.round(Number(d.amount ?? 0)))} ₽${lines.length ? `\n${lines.join('\n')}${more}` : ''}`);
      await new Promise(res => setTimeout(res, 300));
    }
    await writeOnce(crmWebhook(), 'crm.timeline.comment.add', {
      fields: { ENTITY_ID: newDealId, ENTITY_TYPE: 'deal', COMMENT: `Заказчик передан другому менеджеру (канбан повторных, Монолитика). Что брал раньше — последние отгрузки:\n\n${blocks.join('\n\n')}` },
    }).catch(e => console.warn('[repeat-kanban] товары прошлых отгрузок в ленту сделки:', e instanceof Error ? e.message : e));
  }
  return started;
}

export async function createRepeatTask(input: {
  clientKey: string; fallbackManagerId: string; creatorBitrixId: string; comment: string;
  /** Кто написал комментарий (нажавший, его Битрикс-id) — автор сообщения в чате задачи. */
  commentAuthorId: string | null;
  /** Срок задачи (YYYY-MM-DD) и время (HH:MM, МСК; не задано — 19:00); дата не задана — +5 дней. */
  deadlineDate?: string | null;
  deadlineTime?: string | null;
  /** «И сменить менеджера на …»: Битрикс-id нового ответственного (БП 171), задача — ему. */
  newResponsibleId?: string | null;
  /** Соисполнители и наблюдатели задачи (ROP_TOKEN — РОП ответственного менеджера). */
  participants?: TaskParticipants | null;
  /** Файлы Диска к первому сообщению в чате задачи (attachments.ts) — с именами для подписи в чате. */
  attachments?: { id: number; name: string }[];
  /** Имя нажавшего — подпись к файлам «Файл «имя» от …». */
  commentAuthorName?: string | null;
}): Promise<RepeatTaskResult> {
  const t = dealTargetOf(input.clientKey);
  if (!Number.isInteger(t.id) || t.id <= 0) throw new DealCreateError('Некорректный заказчик');
  // Склейка (merge.ts): у человека с юр-сделками (x) новая сделка — в юр-воронку; открытую ищем по всем его контактам.
  const members = await memberKeysOf(input.clientKey);
  if (t.entity === 'contact' && members.some(k => k.startsWith('x'))) t.funnel = 3;
  const memberContacts = [...new Set(members.filter(k => !k.startsWith('k')).map(k => Number(k.slice(1))))].filter(id => !(t.entity === 'contact' && id === t.id));
  const owner = t.entity === 'contact' ? 'CONTACT_ID' : 'COMPANY_ID';
  const crm = crmWebhook();

  const select = ['ID', 'TITLE', 'CATEGORY_ID', 'STAGE_ID', 'STAGE_SEMANTIC_ID', 'ASSIGNED_BY_ID'];
  const lists = [read<BxDeal[]>('crm.deal.list', { filter: { [owner]: t.id, '@CATEGORY_ID': [2, 3] }, select, order: { ID: 'DESC' } })];
  if (t.entity === 'company') {
    for (const c of (await companyContacts(t.id)).slice(0, 10)) {
      lists.push(read<BxDeal[]>('crm.deal.list', { filter: { CONTACT_ID: c, '@CATEGORY_ID': [2, 3] }, select, order: { ID: 'DESC' } }));
    }
  }
  for (const c of memberContacts.slice(0, 10)) {
    lists.push(read<BxDeal[]>('crm.deal.list', { filter: { CONTACT_ID: c, '@CATEGORY_ID': [2, 3] }, select, order: { ID: 'DESC' } }));
  }
  const seen = new Set<string>();
  const all = (await Promise.all(lists)).flat().filter(d => d && !seen.has(d.ID) && seen.add(d.ID))
    .sort((a, b) => Number(b.ID) - Number(a.ID));
  // Открытая (в работе, в т.ч. «Продано») важнее последней по номеру.
  const open = all.find(d => d.STAGE_SEMANTIC_ID === 'P');
  const last = open ?? all[0];

  // «НЕ ТРОГАТЬ — ЗАПРЕЩЕНО» — запрет на САМУ сделку, не на заказчика (владелец 12.11: «не надо запрещать создавать
  // задачи»; раньше постановка отказывала). Эту сделку не меняем — ни стадию, ни название; задача — в новую сделку.
  const untouchable = !!(last?.STAGE_ID && DO_NOT_TOUCH_STAGES.has(last.STAGE_ID));
  let dealId: number;
  let dealMode: RepeatDealMode;
  let title: string;
  let responsibleId: string;

  // «Свежие продажи» (владелец 10.11: «ставить задачи на повторную продажу на горячую»): сделка продана и ждёт
  // отгрузки — задача в неё же, название сделки НЕ меняем (раньше — отказ «поставим после отгрузки»).
  if (last?.STAGE_ID && SOLD_STAGES.has(last.STAGE_ID)) {
    dealId = Number(last.ID);
    title = last.TITLE ?? `Сделка #${last.ID}`;
    responsibleId = String(last.ASSIGNED_BY_ID ?? input.fallbackManagerId);
    dealMode = 'existing';
  } else if (last && !untouchable && (last.STAGE_SEMANTIC_ID === 'F' || last.STAGE_SEMANTIC_ID === 'P')) {
    dealId = Number(last.ID);
    title = withPrefix(last.TITLE ?? `Сделка #${last.ID}`);
    responsibleId = String(last.ASSIGNED_BY_ID ?? input.fallbackManagerId);
    const fields: Record<string, unknown> = { TITLE: title };
    if (last.STAGE_SEMANTIC_ID === 'F') {
      const cat = Number(last.CATEGORY_ID) === 3 ? 3 : 2;
      fields.STAGE_ID = NEW_DEAL_STAGE[cat];
      dealMode = 'reopened';
    } else {
      dealMode = 'existing';
    }
    await writeOnce(crm, 'crm.deal.update', { id: dealId, fields, params: { REGISTER_SONET_EVENT: 'Y' } });
  } else {
    // Отгружена последняя повторная, она «НЕ ТРОГАТЬ» или повторных не было — новая сделка «как из контакта».
    const entity = await read<BxEntity>(t.entity === 'contact' ? 'crm.contact.get' : 'crm.company.get', { id: t.id });
    if (!entity?.ID) throw new DealCreateError(`${t.entity === 'contact' ? 'Контакт' : 'Компания'} #${t.id} не найден(а) в Битриксе`);
    const prev = await read<BxDeal[]>('crm.deal.list', { filter: { [owner]: t.id }, select: ['ID', 'MYCOMPANY_ID'], order: { ID: 'DESC' } });
    const funnel: 2 | 3 = last ? (Number(last.CATEGORY_ID) === 3 ? 3 : 2) : t.funnel;
    responsibleId = String(entity.ASSIGNED_BY_ID ?? input.fallbackManagerId);
    // Название — от прошлой сделки, но без чужого номера: «Сделка #274590» / «ЗАДАЧАСделка #274590» (ручная правка
    // в Битриксе) в новой сделке вводит в заблуждение (12.11) — тогда просто «ПОСМОТРИ ЗАДАЧУ».
    const base = (last?.TITLE ?? '').replace(/(\s*\(\d+\))+\s*$/, '').replace(/^\s*ЗАДАЧА\s*(?=Сделка)/i, '').trim();
    title = base && !/^Сделка\s*#\d+$/i.test(base) ? withPrefix(base) : PREFIX;
    const fields: Record<string, unknown> = {
      TITLE: title, CATEGORY_ID: funnel, STAGE_ID: NEW_DEAL_STAGE[funnel], [owner]: t.id,
      ASSIGNED_BY_ID: Number(responsibleId), OPENED: 'Y', TYPE_ID: 'SALE', CURRENCY_ID: 'RUB',
    };
    if (entity.SOURCE_ID) fields.SOURCE_ID = entity.SOURCE_ID;
    if (entity.SOURCE_DESCRIPTION) fields.SOURCE_DESCRIPTION = entity.SOURCE_DESCRIPTION;
    if (t.entity === 'contact' && entity.COMPANY_ID && Number(entity.COMPANY_ID) > 0) fields.COMPANY_ID = Number(entity.COMPANY_ID);
    const myCompany = prev?.find(d => d.MYCOMPANY_ID && Number(d.MYCOMPANY_ID) > 0)?.MYCOMPANY_ID;
    if (myCompany) fields.MYCOMPANY_ID = Number(myCompany);
    dealId = Number(await writeOnce<number>(crm, 'crm.deal.add', { fields, params: { REGISTER_SONET_EVENT: 'Y' } }));
    dealMode = 'created';
  }

  // Смена менеджера — бизнес-процессом Битрикса (не прямой записью ASSIGNED_BY_ID), задача — новому.
  let reassignWorkflowId: string | null = null;
  if (input.newResponsibleId && /^\d{1,10}$/.test(input.newResponsibleId) && input.newResponsibleId !== responsibleId) {
    try {
      reassignWorkflowId = await startReassign(dealId, input.newResponsibleId);
    } catch (e) {
      throw new DealCreateError(`Сделка #${dealId} готова, но смена менеджера не запустилась: ${e instanceof Error ? e.message : e}. Задачу не ставили.`);
    }
    responsibleId = input.newResponsibleId;
    // Товары прошлых отгрузок — в ленту новой сделки (прошлые сделки НЕ переназначаем: 19.11 владелец). В фоне.
    void postPreviousShipments(input.clientKey, dealId, input.newResponsibleId)
      .catch(e => console.warn(`[repeat-kanban] смена ответственного в прошлых сделках ${input.clientKey}:`, e instanceof Error ? e.message : e));
  }

  // Памятка «Перед звонком» (владелец 23.10): приходит внутри сообщения по шаблону (settings.renderTemplate
  // дописывает её обычным текстом, РОП может править или стереть). Здесь вынимаем её из текста и оформляем
  // BB-блоком — в описании первым, в чате задачи тоже. Стёрли — памятки нет: сами не добавляем.
  const parts = splitComment(input.comment);
  // Блоки разбора в порядке владельца: «Перед звонком» → «Предложить» → «Выяснить» (дальше «От РОПа», отгрузки).
  const memoBb = [
    parts.memo ? memoLinesBb(parts.memo.date, parts.memo.lines) : null,
    blockBb('Предложить', parts.propose), blockBb('Выяснить', parts.clarify),
  ].filter(Boolean).join('\n\n') || null;
  const memo = memoBb ? await freshMemoForClientKey(input.clientKey) : null; // только чтобы отметить, что памятка ушла
  const description = await buildDescription(input.clientKey, parts.rop, memoBb);
  // Участники (владелец 23.10): «РОП менеджера» — по оргструктуре ответственного; сам ответственный — не участник.
  const resolve = async (ids: string[]) => {
    const out = new Set<string>();
    for (const x of ids) {
      const id = x === ROP_TOKEN ? await ropOfManager(String(responsibleId)).catch(() => null) : x;
      if (id && id !== String(responsibleId)) out.add(id);
    }
    return [...out].map(Number);
  };
  const accomplices = input.participants ? await resolve(input.participants.accomplices) : [];
  const auditors = input.participants ? (await resolve(input.participants.auditors)).filter(id => !accomplices.includes(id)) : [];
  // От имени постановщика, если есть его токен (09.11, lib/bitrix/userTokens.ts), иначе — вебхуком, как раньше.
  const taskDeadline = input.deadlineDate && /^\d{4}-\d{2}-\d{2}$/.test(input.deadlineDate)
    ? `${input.deadlineDate}T${input.deadlineTime && /^\d{2}:\d{2}$/.test(input.deadlineTime) ? input.deadlineTime : '19:00'}:00+03:00` : deadlineIso();
  const taskParams = {
    fields: {
      TITLE: title,
      DESCRIPTION: description,
      GROUP_ID: REPEAT_PROJECT_GROUP_ID,
      RESPONSIBLE_ID: Number(responsibleId),
      CREATED_BY: Number(input.creatorBitrixId),
      TASK_CONTROL: 'Y',
      ALLOW_CHANGE_DEADLINE: 'N',
      DEADLINE: taskDeadline,
      UF_CRM_TASK: [`D_${dealId}`],
      ...(accomplices.length ? { ACCOMPLICES: accomplices } : {}),
      ...(auditors.length ? { AUDITORS: auditors } : {}),
    },
  };
  const asUser = await callAsUser<{ task?: { id?: string | number } }>(input.creatorBitrixId, 'tasks.task.add', taskParams)
    .then(r => { if (r !== undefined) traceBx('tasks.task.add', true, true); return r; })
    .catch(e => { traceBx('tasks.task.add', false, true); throw new DealCreateError(`${e instanceof Error ? e.message : e} — проверьте задачу в Битриксе, прежде чем ставить ещё раз`); });
  const task = asUser ?? await writeOnce<{ task?: { id?: string | number } }>(taskWebhook(), 'tasks.task.add', taskParams);
  const taskId = Number(task?.task?.id ?? 0);
  if (!taskId) throw new DealCreateError(`Сделка #${dealId} подготовлена, но задача в Битриксе не создалась`);
  if (memo) await markMemoInserted(memo.analysisId, taskId);
  // Дело в сделке на срок задачи (11.11, Коваленко: задачи канбана попадали менеджерам в 3-й цикл «Необработанные
  // повторные», куда плохо добираются; нужен 2-й — «Выйти на повторную продажу»; владелец выбрал «дело на сегодня»).
  // Колонки канбана менеджера в Битриксе смотрят на дела по сделке. Не роняет постановку: задача уже есть.
  const todoAdded = await addTaskTodo(dealId, Number(responsibleId), taskId, taskDeadline).catch(e => {
    console.warn(`[repeat-kanban] дело на сегодня в сделке ${dealId} не создалось:`, e instanceof Error ? e.message : e);
    return false;
  });
  // Комментарий РОПа — ещё и первым сообщением в чате задачи (владелец 20.10). Не роняет
  // постановку: задача уже есть, комментарий в любом случае лежит в её описании.
  // Файлы — прямо в IM-чат задачи (taskChatMessage.ts): commentitem в задачах с чатом доносил только слово «Файлы» (17.12).
  let chatPosted = false;
  const chatText = [memoBb, parts.rop].filter(Boolean).join('\n\n');
  if (chatText.trim() || input.attachments?.length) {
    const { postTaskMessage } = await import('./taskChatMessage'); // динамически: taskChatMessage сам импортирует этот модуль
    const r = await postTaskMessage({ taskId, authorId: input.commentAuthorId ?? input.creatorBitrixId, authorLabel: input.commentAuthorName || 'РОП',
      text: chatText, files: input.attachments ?? [] }).catch(e => {
      console.warn(`[repeat-kanban] комментарий в чат задачи ${taskId} не ушёл:`, e instanceof Error ? e.message : e);
      return null;
    });
    chatPosted = !!r && r.text !== 'failed' && r.files !== 'failed';
    if (r && (r.text === 'failed' || r.files === 'failed')) console.warn(`[repeat-kanban] чат задачи ${taskId}: текст ${r.text}, файлы ${r.files}`);
  }
  // Журнал рекомендаций (миграция 250, самообучение): что советовали предложить и есть ли это в тексте задачи. Фоном.
  void logRecommendations({ clientKey: input.clientKey, managerId: input.fallbackManagerId, taskId, dealId, text: input.comment, createdBy: input.commentAuthorId ?? input.creatorBitrixId });
  return { dealId, dealMode, taskId, responsibleId, createdById: input.creatorBitrixId, chatPosted, reassignWorkflowId, accomplices, auditors, todoAdded };
}

/** Дело «Позвонить по задаче» в сделке (crm.activity.todo.add) — на срок задачи (11.11, Коваленко: «чтобы вместе
 *  с задачей он дело ставил на то число, на какое стоит задача»; раньше — всегда сегодня 19:00). Срок задачи уже
 *  прошёл или ближе получаса — через час. Ответственный — менеджер задачи. */
async function addTaskTodo(dealId: number, responsibleId: number, taskId: number, taskDeadline: string): Promise<boolean> {
  const now = Date.now();
  let at = new Date(taskDeadline).getTime();
  if (!Number.isFinite(at) || at < now + 30 * 60_000) at = now + 60 * 60_000;
  const deadline = new Date(at).toISOString().replace(/\.\d{3}Z$/, '+00:00');
  const id = await writeOnce<number | { id?: number }>(crmWebhook(), 'crm.activity.todo.add', {
    ownerTypeId: 2, ownerId: dealId, deadline, responsibleId,
    title: 'Позвонить по задаче РОПа', description: `Задача из канбана повторных: ${taskUrl(taskId)}`,
  });
  return !!id;
}

/** Постановщик по структуре: РОП менеджера (sa.org_resolved_hierarchy, ближайший предок с
 *  UF_HEAD — тот же резолвер, что у оргсинка). */
export async function ropOfManager(managerBitrixId: string): Promise<string | null> {
  const r = await analyticsDb().query<{ rop: string | null }>(
    `SELECT rop_bitrix_user_id AS rop FROM sa.org_resolved_hierarchy WHERE manager_bitrix_user_id = $1 ORDER BY is_active DESC NULLS LAST LIMIT 1`, [managerBitrixId],
  );
  return r.rows[0]?.rop ?? null;
}

/**
 * Первое сообщение в чате задачи — КОММЕНТАРИЙ К ЗАДАЧЕ (task.commentitem.add) с автором =
 * тем, кто его написал. Проверено 20.10 на задаче 169274: в задачах с новой карточкой такой
 * комментарий сам появляется в чате задачи от имени автора. Первая версия писала ботом
 * «Аналитик» — Битрикс отказал: «Вы не можете отправлять сообщения в указанный чат» (бот не
 * участник задачи); от вебхука нельзя — автором был бы его владелец (Сергей Афанасьев).
 */
export async function postToTaskChat(taskId: number, authorId: string, comment: string, files: number[] = []): Promise<boolean> {
  // files — id файлов Диска (attachments.ts), прикрепляются к сообщению. В задачах с чатом Битрикс их отбрасывает —
  // файлы с текстом или без шлите через taskChatMessage.ts postTaskMessage. Пустой текст не шлём: раньше уходило
  // «Файлы» без самого файла (17.12, Коваленко).
  if (!comment.trim()) throw new DealCreateError('Пустое сообщение в чат задачи');
  const res = await bx(taskWebhook(), 'task.commentitem.add', {
    TASKID: taskId, FIELDS: { AUTHOR_ID: Number(authorId), POST_MESSAGE: comment, ...(files.length ? { UF_FORUM_MESSAGE_DOC: files.map(id => `n${id}`) } : {}) },
  }) as { result?: number };
  return Number(res?.result) > 0;
}

// ── Брак → сделка закрывается в Битриксе (владелец 22.10: «да» на «брак сам закрывает сделку в
// отказ с той же причиной»). Причины брака = отказные стадии повторных воронок; у B2C нет «Объектов
// больше нет», у B2B — «Больше ничего не нужно»: берём ближайшую по смыслу стадию той же воронки.
// Один источник с «Увольнятором» (закрытие оставшейся повторки уволенного): таблица живёт в
// features/dismissal/types.ts (клиентский модуль без зависимостей — его читает и UI).
const LOST_STAGE_BY_REASON: Record<2 | 3, Record<string, string>> = REPEAT_BRAK_STAGE;

export type CloseResult = 'closed' | 'already_closed' | 'not_repeat' | 'sold' | 'not_client';

/** Закрыть открытую повторную сделку заказчика в отказную стадию по причине брака + комментарий
 *  РОПа в ленту сделки. Сделка проверяется по Битриксу: повторная воронка, открыта, не «Продано»,
 *  клиент — этот заказчик (контакт, компания или контакт этой компании). */
export async function closeDealAsLost(input: { dealId: number; clientKey: string; reason: string; comment: string | null; authorId: string | null; label?: string }): Promise<CloseResult> {
  // «НЕ ТРОГАТЬ» — сделка уже закрыта в запретную стадию, стадию не меняем ни при каких условиях.
  if (input.reason === DO_NOT_TOUCH_REASON.value) return 'already_closed';
  const deal = await read<BxDeal & { CONTACT_ID?: string | null; COMPANY_ID?: string | null }>('crm.deal.get', { id: input.dealId });
  const cat = Number(deal?.CATEGORY_ID);
  if (cat !== 2 && cat !== 3) return 'not_repeat';
  if (deal.STAGE_SEMANTIC_ID !== 'P') return 'already_closed';
  if (deal.STAGE_ID && SOLD_STAGES.has(deal.STAGE_ID)) return 'sold';
  const contactId = Number(deal.CONTACT_ID) || 0, companyId = Number(deal.COMPANY_ID) || 0;
  let mine = false;
  for (const k of await memberKeysOf(input.clientKey)) { // склейка: сделка любой карточки человека
    const id = Number(k.slice(1));
    if (k.startsWith('k') ? companyId === id || (contactId > 0 && (await companyContacts(id)).includes(contactId)) : contactId === id) { mine = true; break; }
  }
  if (!mine) return 'not_client';
  const stage = LOST_STAGE_BY_REASON[cat][input.reason] ?? (cat === 2 ? 'C2:APOLOGY' : 'C3:2');
  await writeOnce(crmWebhook(), 'crm.deal.update', { id: input.dealId, fields: { STAGE_ID: stage }, params: { REGISTER_SONET_EVENT: 'Y' } });
  const text = `${input.label ?? 'Брак из канбана повторных (Монолитика)'}${input.comment?.trim() ? `: ${input.comment.trim()}` : ''}`;
  await writeOnce(crmWebhook(), 'crm.timeline.comment.add', {
    fields: { ENTITY_ID: input.dealId, ENTITY_TYPE: 'deal', COMMENT: text, ...(input.authorId ? { AUTHOR_ID: Number(input.authorId) } : {}) },
  }).catch(e => console.warn('[repeat-kanban] комментарий к сделке при браке:', e instanceof Error ? e.message : e));
  return 'closed';
}
