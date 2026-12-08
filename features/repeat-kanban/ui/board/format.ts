// Общие мелочи доски повторки (вынесены из RepeatKanbanPage.tsx, ТЗ 08.12 «единый канбан», этап 3): форматы, классы
// кнопок окон, POST действий, какие колонки можно выбирать/ставить задачу.
import { WINDOW_DAYS, type ColumnKey } from '../../engine/config';
import type { KanbanCard } from '../../engine/board';

export const PAGE = 40;
// Все кнопки шапки — одного вида (правка владельца 20.10: «кнопочки приведи к одному виду»).
export const BTN = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border px-3 text-sm transition-colors';
/** Визуал карточки (владелец 23.10: «ховеры, чтобы было очевидно, что нажимается, а что нет»).
 *  Единое правило: в Битрикс — акцентный цвет + «↗»; внутри Монолитики — жирный текст, подчёркивание точками;
 *  у всего кликабельного — кольцо фокуса для клавиатуры и отклик на нажатие. */
export const FOCUS = 'rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] focus-visible:ring-offset-1';
export const BX_LINK = `${FOCUS} text-[var(--color-accent)] hover:underline underline-offset-2`;
export const CARD_BTN = `${FOCUS} transition active:scale-[0.98]`;
export const BTN_IDLE = `${BTN} border-[var(--color-border)] bg-[var(--color-bg-surface)] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]`;
export const BTN_ACTIVE = `${BTN} border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-text-inverse)]`;
export const rub = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
export const money = (n: number) => `${rub.format(n)} ₽`;
export const fmtDay = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Moscow' }) : '—');
export const fmtDayYear = (iso: string) => new Date(iso).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit', timeZone: 'Europe/Moscow' });
export const fmtDT = (iso: string | null) => (iso ? new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' }) : '—');
export const daysAgo = (iso: string) => Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
export const fmtSec = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${s} с`);
export const dealUrl = (id: number) => `https://td.monolit-crm.ru/crm/deal/details/${id}/`;
export const cardName = (c: KanbanCard) => c.name ?? `${c.clientType === 'company' ? 'Компания' : 'Контакт'} #${c.clientId}`;
export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }

export async function post(body: Record<string, unknown>) {
  const r = await fetch('/api/repeat-kanban', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
  return j;
}
// Неразрывные пробелы: «127 тыс. ₽» не рвётся по строкам (правка владельца 20.10).
// От миллиарда — «млрд» (владелец 21.10: «5057,1 млн» → «5,1 млрд»).
export const moneyShort = (n: number) => (n >= 1_000_000_000 ? `${(n / 1_000_000_000).toFixed(1).replace('.', ',')}\u00a0млрд\u00a0₽` : n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace('.', ',')}\u00a0млн\u00a0₽` : n >= 1000 ? `${Math.round(n / 1000)}\u00a0тыс.\u00a0₽` : `${rub.format(n)}\u00a0₽`);
export const plural = (n: number, one: string, few: string, many: string) => {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20) ? few : many;
};
export const shortName = (full: string | null) => {
  if (!full) return '—';
  const parts = full.trim().split(/\s+/);
  return parts.length >= 2 ? `${parts[0]} ${parts[1][0]}.` : full;
};

export const fieldCls = 'w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-base text-[var(--color-text)] sm:text-sm';

/** Дата по Москве (YYYY-MM-DD) через n дней от ms. */
export const mskYmd = (ms: number, plusDays = 0) => new Date(ms + 3 * 3600_000 + plusDays * 86_400_000).toISOString().slice(0, 10);
/** Срок «до конца окна» (владелец 21.10): окно открыто — последняя отгрузка + 22 дня (не раньше
 *  чем через 2 дня); закрыто — новое окно с сегодняшнего дня, +22 дня. */
export function windowEnd(c: KanbanCard): string {
  const now = Date.now();
  if (c.lastDeliveredAt) {
    const end = new Date(c.lastDeliveredAt).getTime() + WINDOW_DAYS * 86_400_000;
    if (end >= now + 2 * 86_400_000) return mskYmd(end);
  }
  return mskYmd(now, WINDOW_DAYS);
}
export const fmtYmd = (ymd: string) => ymd.split('-').reverse().join('.');
export const MERGE_SOURCE: Record<string, string> = { auto_contact: 'авто: тот же контакт', auto_company: 'авто: контакт компании', manual: 'вручную' };
export const keyLabel = (k: string) => `${k.startsWith('k') ? 'Компания' : k.startsWith('x') ? 'Контакт (юр.)' : 'Контакт'} #${k.slice(1)}`;


/** Колонки, где у карточки есть кнопка задачи (и куда можно поставить массово). */
// «Продано» — можно (10.11, «Свежие продажи»: задача на повторную продажу в проданную сделку, «на горячую»).
export const canTaskCol = (col: ColumnKey) => col !== 'review' && col !== 'brak' && col !== 'hidden';
/** Выбор галочкой: под задачи — как canTaskCol; «На разборе» — под массовый разбор (собрание 12.11 «разбор скопом»). */
export const canSelectCol = (col: ColumnKey) => canTaskCol(col) || col === 'review';
