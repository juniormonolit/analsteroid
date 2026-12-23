// Контракт блока «Поставщики и закупки» окна запроса логисту (владелец 10.12). Только типы — модуль импортирует UI.
//
//   GET /api/logist-kanban/v2/task/{id}/suppliers → LogistSuppliersResponse
//
// Отдаётся ТОЛЬКО логисту / руководителю снабжения (viewer.isLogist || viewer.isLogistLead) — проверка на сервере,
// менеджер получает 403 forbidden. Внутри ПДн (контакты поставщиков, ФИО снабженцев) — не логировать.
// Данные — копия Базы поставщиков (миграция 326, импортёр engine/suppliers/importer.ts).

/** Как позиция нашлась в номенклатуре закупок: exact — то же имя (после нормализации), similar — похожие (до 5). */
export type SupMatchKind = 'exact' | 'similar' | 'none';

export interface SupProductRef {
  id: number;
  name: string;
  unit: string | null;
  /** Похожесть 0..1 (только у similar). */
  score?: number;
}

export interface SupContact {
  name: string | null;
  phone: string | null;
  email: string | null;
}

/** Закупки 1С одного товара у одного поставщика в одном регионе (агрегат). */
export interface SupPurchase {
  productId: number;
  supplierId: number;
  supplier: string;
  inn: string | null;
  /** СПб / МСК / КРД / ЕКБ. */
  region: string;
  /** Регион совпадает с регионом запроса (проекта). */
  sameRegion: boolean;
  lastPrice: number | null;
  lastDate: string | null;
  avgPrice: number | null;
  /** Число документов закупки. */
  docs: number;
  qty: number;
  contact: SupContact | null;
}

/** Котировка снабжения: цена поставщика, которую логист собрал по задаче Битрикса. */
export interface SupQuote {
  id: number;
  productId: number;
  supplier: string;
  inn: string | null;
  region: string | null;
  sameRegion: boolean;
  date: string;
  price: number;
  cash: boolean;
  taskId: number | null;
  taskUrl: string | null;
  employee: string | null;
  contact: SupContact | null;
}

export interface SupPosition {
  /** Как в запросе. */
  name: string;
  /** Откуда позиция: таблица описания задачи или товары сделки. */
  source: 'task' | 'deal';
  kind: 'product' | 'service';
  qtyText: string | null;
  /** Цена конкурента за единицу из таблицы запроса — ставит карточка на клиенте (SuppliersSlot), API не отдаёт. */
  competitorPrice?: number | null;
  match: SupMatchKind;
  products: SupProductRef[];
  /** Свой регион первым, дальше — свежие и дешёвые. Не больше 30. */
  purchases: SupPurchase[];
  /** Новые сверху. Не больше 15. */
  quotes: SupQuote[];
  /** Сколько строк закупок не влезло в лимит. */
  morePurchases: number;
}

//   GET/PUT /api/logist-kanban/v2/suppliers/settings → SupplierSettingsResponse
export interface LogistSuppliersResponse {
  /** false — таблицы пусты / миграция 326 не накатана: блок пишет, что база не загружена. */
  available: boolean;
  /** Регион запроса (проекта снабжения), как в данных: «МСК», «СПб»… null — неизвестен. */
  region: string | null;
  /** Когда залита копия Базы поставщиков (ISO) и дата сборки архива («10.12.2026»). */
  loadedAt: string | null;
  builtAt: string | null;
  positions: SupPosition[];
  /** Стоимость заезда к поставщику, ₽ (настройка админа, engine/suppliers/settings.ts) — для вариантов закупки. */
  tripCost: number;
}

/** GET/PUT /api/logist-kanban/v2/suppliers/settings (PUT { tripCost } — только админ). */
export interface SupplierSettingsResponse { tripCost: number; canEdit: boolean }
