// Контракт формы «Ответить на запрос» в окне запроса логисту — наш аналог кнопки коллег в задаче Битрикса
// (инструкция MONOLITIKA_BUTTON.md; страницу коллег встроить нельзя — она на BX24). Только типы: модуль импортирует UI.
//
//   GET  /api/logist-kanban/v2/task/{id}/answer/status → AnswerStatusResponse  (дёшево, без Битрикса: какой режим кнопки)
//   GET  /api/logist-kanban/v2/task/{id}/answer        → AnswerOpenResponse    (открытие: задача, сделка, товары, регион)
//   GET  /api/logist-kanban/v2/task/{id}/answer/dict?kind=search&query=… | productions | units | margins
//   POST /api/logist-kanban/v2/task/{id}/answer/dict   { items: [{ name, bitrixId }] } → категории
//   POST /api/logist-kanban/v2/task/{id}/answer        AnswerSendBody → AnswerSendResponse
//
// Всё — только логисту / руководителю снабжения (403 остальным, проверка на сервере). Справочники идут через наш сервер:
// у методов сервиса ответов нет авторизации, их адрес (env LOGIST_ANSWER_API_URL) в браузер не попадает.

export type PayForm = 'Нал' | 'Безнал';

export interface AnswerStatusResponse {
  /** Форма включена (LOGIST_ANSWER_FORM) — иначе кнопка открывает задачу в Битриксе, где стоит кнопка коллег. */
  formEnabled: boolean;
}

/** Позиция из запроса: таблица описания задачи или товары сделки (если таблицы нет). */
export interface AnswerSourceItem {
  name: string;
  qty: number | null;
  unit: string | null;
  /** «Наша цена» из таблицы / PRICE строки сделки — для справки, закупочную не подставляем. */
  price: number | null;
  /** ID товара Битрикса (только у товаров сделки). */
  productId: number | null;
  /** «Цена конкурента» из таблицы описания (у задач БП она по позициям, а не отдельным полем дела). */
  competitorPrice?: number | null;
  /** Подобранная номенклатура (open.ts → match.ts). null — ничего похожего: логист выбирает сам. */
  suggestion?: AnswerSuggestion | null;
  /** Точного совпадения нет — похожие номенклатуры: поле пустое, логист выбирает сам из этого списка или поиском. */
  candidates?: AnswerNomenclature[];
  /** Единица, приведённая к справочнику (из позиции, иначе из номенклатуры). */
  unitSuggested?: string | null;
}

export interface AnswerSuggestion {
  nomenclature: AnswerNomenclature;
  category: string | null;
  calculator: string | null;
  /** Как нашли (только точное совпадение): по ID товара сделки или по полному названию. */
  by: 'product_id' | 'name';
}

/** Строка товаров сделки, как сейчас в Битриксе (для «было/станет»). */
export interface AnswerDealRow {
  productId: number | null;
  name: string;
  quantity: number;
  measure: string | null;
  price: number;
}

export interface AnswerOpenResponse {
  taskId: number;
  dealId: number;
  dealUrl: string;
  taskStatus: string;
  taskCreatedAt: string | null;
  /** Ответственный задачи (логист) и постановщик. */
  responsible: { id: string; name: string } | null;
  creator: { id: string; name: string } | null;
  /** Кто отвечает — его ФИО из Битрикса пойдёт в текст и в базу ответов. source: bitrix — вошедший, привязан к Битриксу;
   *  responsible — у вошедшего нет привязки к Битриксу (админ-учётка), подписываем ответственным логистом задачи;
   *  none — подписать некем, отправка заблокирована. */
  sender: { id: string | null; name: string; source: 'bitrix' | 'responsible' | 'none'; note: string | null };
  /** Регион по ответственному (сервис ответов /api/user-department): СПБ / МСК / КРД. null — не определился. */
  region: string | null;
  regionSource: 'service' | 'project' | null;
  /** Форма оплаты из дела задачи: «Нал» / «Безнал» (не указана — «Нал»). */
  paymentForm: PayForm;
  competitorPrice: string | null;
  comment: string | null;
  items: AnswerSourceItem[];
  itemsSource: 'description' | 'deal' | 'none';
  /** Товары сделки сейчас (null — не прочитались: отправка их не тронет, пока чтение не пройдёт). */
  dealRows: AnswerDealRow[] | null;
  /** Есть токен логиста — комментарии пойдут от его имени. false — вебхуком с подписью в тексте. */
  asUser: boolean;
  /** Отправить можно (флаг, белые списки, адрес сервиса). false — форма в режиме просмотра с причиной. */
  sendEnabled: boolean;
  sendBlockedReason: string | null;
  /** Режим проверки: Битрикс и сервис ответов не пишутся, ответ показывает, что ушло бы. */
  dryRun: boolean;
  /** Последний ответ из Монолитики по задаче (ISO) — защита от повтора. */
  lastAnsweredAt: string | null;
  repeatWindowSec: number;
}

// ── справочники (тела — как отдаёт сервис ответов) ─────────────────────────

export interface AnswerNomenclature {
  id?: number;
  bitrix_id: string | null;
  name: string;
  category: string | null;
  measure: string | null;
}
export interface AnswerProduction { production: string; inn: string | null; kpp: string | null }
export interface AnswerCategory { name: string; category: string | null; calculator: string | null }

type Coef = string | number | null;
export interface AnswerMargins {
  region: { payment_type: string; region: string; nal: Coef; unnal: Coef }[];
  priceList: { payment_type: string; price_list?: string; peice_list_bd: string; region?: string; nal?: Coef; unnal?: Coef; effective_nal: Coef; effective_unnal: Coef }[];
  category: { payment_type: string; price_list_bd: string; category: string; nal: Coef; unnal: Coef }[];
  production: { payment_type: string; production: string; production_id?: number; nal: Coef; unnal: Coef }[];
  priceListIndex: Record<string, string>;
}

// ── отправка ────────────────────────────────────────────────────────────────

export interface AnswerRowInput {
  /** Название позиции в запросе (как у менеджера) — для сопоставления названий (allNamesMappings). */
  sourceName: string | null;
  name: string;
  bitrixId: string | null;
  production: string;
  unit: string;
  qty: number | null;
  purchasePrice: number;
  purchaseType: PayForm;
  managerPrice: number;
  /** Множители обеих форм продажи (п. 4) — в marginMultipliers. null — справочник маржи не загрузился, цена по резервной
   *  матрице (как у коллег: сервер ответов тогда считает справочник по ней же). */
  multipliers: { nal: number; unnal: number } | null;
  characteristic: string;
  skipCalculator: boolean;
}

export interface AnswerSendBody {
  rows: AnswerRowInput[];
  paymentForm: PayForm;
  /** Комментарий логиста («Доп. информация»). */
  comment: string;
  /** Текст ответа, если логист правил предпросмотр; нет — собирается сервером. */
  text?: string | null;
  region: string;
  /** «Отправить ещё»: ответ по задаче уже был недавно — логист подтвердил повтор. */
  force?: boolean;
  /** Логист отметил «понимаю, заменить»: строка сделки заменяется позицией с ДРУГИМ названием. Без отметки такая
   *  отправка отклоняется до первой записи (правка 17.12, задача 188861). */
  confirmReplace?: boolean;
}

/** Изменение товаров сделки при ответе (предпросмотр в форме и проверка на сервере считаются одной функцией). */
export interface AnswerDealChange {
  kind: 'replace' | 'add' | 'keep';
  /** Строка сделки до ответа (replace/keep). */
  before: { productId: number | null; name: string } | null;
  /** Строка ответа (replace/add). */
  after: { name: string; bitrixId: string | null } | null;
  /** replace, а название другое (не точное совпадение) — красное предупреждение, нужна отметка «понимаю, заменить». */
  renamed: boolean;
}

export type AnswerStepKey = 'task_comment' | 'deal_comment' | 'deal_rows' | 'activity' | 'logisti';
export const ANSWER_STEP_LABEL: Record<AnswerStepKey, string> = {
  task_comment: 'Комментарий в задачу',
  deal_comment: 'Комментарий в сделку',
  deal_rows: 'Товары сделки',
  activity: 'Дело менеджеру',
  logisti: 'База ответов',
};

export interface AnswerStep {
  key: AnswerStepKey;
  /** ok — сделано; error — упало (дальше не шли); unsure — Битрикс/сервис не ответил вовремя, могло пройти;
   *  skipped — шаг не нужен (нет контакта/компании для дела); not_run — не дошли. */
  status: 'ok' | 'error' | 'unsure' | 'skipped' | 'not_run';
  detail: string | null;
}

export interface AnswerSendResponse {
  ok: boolean;
  steps: AnswerStep[];
  /** Комментарии ушли вебхуком (токена логиста нет) — с подписью в тексте. */
  viaWebhook: boolean;
  dryRun: boolean;
  /** В режиме проверки — какие вызовы ушли бы (метод + тело без текстов? — с текстами: смотрит логист/оркестратор). */
  calls?: { target: 'bitrix' | 'answers' | 'db'; method: string; params: unknown }[];
  text: string;
}
