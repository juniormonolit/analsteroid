// Подписи и форматирование задач-запросов логистам v2 (общие для доски, карточки, вкладки сделки и ЛК).
import type { BxTaskStatus, LogistColumnKey, LogistDealOutcome, LogistTask } from '../../engine/tasks/contract';

export const BX_STATUS_LABEL: Record<BxTaskStatus, string> = {
  1: 'Новая', 2: 'Ждёт выполнения', 3: 'В работе', 4: 'Ждёт контроля', 5: 'Завершена', 6: 'Отложена', 7: 'Отклонена',
};

export const COL_TONE: Record<LogistColumnKey | LogistDealOutcome, string> = {
  new: 'var(--color-accent)', in_work: 'var(--color-warning)', control: 'var(--color-positive)', done: 'var(--color-text-muted)',
  sold: 'var(--color-positive)', lost: 'var(--color-negative)',
};

export const COL_HINT: Record<LogistColumnKey | LogistDealOutcome, string> = {
  new: 'Задача поставлена, логист ещё не начал',
  in_work: 'Логист ищет цену и срок',
  control: 'Ответ дан — менеджер принимает или возвращает',
  done: 'Принятые и закрытые за выбранный период',
  sold: 'Сделка по запросу продана',
  lost: 'Сделка по запросу забракована',
};

/** Бейдж статуса для списков без колонок (вкладка сделки, ЛК). */
export function statusBadge(t: Pick<LogistTask, 'bxStatus' | 'waitingManager' | 'can'>, forManager = false): { text: string; cls: string } {
  if (t.bxStatus === 4) {
    return { text: forManager && (t.can.accept || t.can.return) ? 'Ответ пришёл — примите или верните' : 'Ждёт контроля менеджера', cls: 'bg-[color-mix(in_srgb,var(--color-positive)_14%,transparent)] text-[var(--color-positive)]' };
  }
  if (t.waitingManager) return { text: forManager ? 'Логист задал вопрос — ответьте в чате' : 'Вопрос менеджеру', cls: 'bg-[color-mix(in_srgb,var(--color-warning)_16%,transparent)] text-[var(--color-warning)]' };
  if (t.bxStatus === 5) return { text: 'Принят, закрыт', cls: 'bg-[var(--color-bg-hover)] text-[var(--color-text-secondary)]' };
  if (t.bxStatus === 7) return { text: 'Отклонён', cls: 'bg-[var(--color-bg-hover)] text-[var(--color-negative)]' };
  if (t.bxStatus === 3) return { text: 'Логист работает', cls: 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]' };
  if (t.bxStatus === 6) return { text: 'Отложен', cls: 'bg-[var(--color-bg-hover)] text-[var(--color-text-secondary)]' };
  return { text: 'Ждёт логиста', cls: 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]' };
}

const MSK = { timeZone: 'Europe/Moscow' } as const;

export function fmtDT(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleString('ru-RU', { ...MSK, day: '2-digit', month: '2-digit', ...(sameYear ? {} : { year: '2-digit' }), hour: '2-digit', minute: '2-digit' });
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('ru-RU', { ...MSK, day: '2-digit', month: '2-digit', year: '2-digit' });
}

/** «Иван Петров» → «Иван П.» (имена из Битрикса — «Имя Фамилия») */
export function shortName(n: string | null | undefined): string {
  if (!n) return '—';
  const [a, b] = n.trim().split(/\s+/);
  return b ? `${a} ${b[0]}.` : a;
}

export const money = (n: number | null | undefined) => (n == null ? '—' : `${Math.round(n).toLocaleString('ru-RU')} ₽`);

/** Заголовок карточки: «Товарная группа · объём»; свободный текст — как есть. */
export function headline(t: Pick<LogistTask, 'title'>): string {
  const x = t.title;
  if (x.free || !x.productGroup) return x.raw || 'Без названия';
  return [x.productGroup, x.volume].filter(Boolean).join(' · ');
}

/** «Ост. 3 ч» / «просрочена на 2 ч» — по сроку задачи. */
export function deadlineText(t: Pick<LogistTask, 'deadlineAt' | 'overdue' | 'bxStatus'>): { text: string; late: boolean } | null {
  if (!t.deadlineAt || t.bxStatus === 5 || t.bxStatus === 7) return null;
  const ms = Date.parse(t.deadlineAt) - Date.now();
  if (Number.isNaN(ms)) return null;
  const h = Math.abs(ms) / 3600_000;
  const span = h < 1 ? `${Math.max(1, Math.round(h * 60))} мин` : h < 48 ? `${Math.round(h)} ч` : `${Math.round(h / 24)} дн`;
  return t.overdue || ms < 0 ? { text: `просрочена на ${span}`, late: true } : { text: `срок через ${span}`, late: false };
}

/** Данные задачи для подстановки в шаблоны ответа (TemplatePicker). */
export function templateContext(t: LogistTask) {
  return {
    // Имена из Битрикса — «Имя Фамилия»: в обращении — имя.
    manager_name: t.manager?.name?.trim().split(/\s+/)[0] || null,
    deal_id: t.deal?.id ?? null,
    deal_url: t.deal?.url ?? null,
    product_group: t.title.productGroup,
    volume: t.title.volume,
    address: t.title.pickup ? null : t.title.address,
    logist_name: t.logist?.name ?? null,
    groupId: t.project.id || null,
  };
}

/** Портал Битрикса (origin) — по ссылке задачи. */
export function portalOf(url: string | null | undefined): string | null {
  try { return url ? new URL(url).origin : null; } catch { return null; }
}
