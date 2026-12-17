'use client';
// Страница канбана — каркас одной схемы для всех разделов (ТЗ 08.12 «единый канбан», этап 2; образец — шапка доски БЧ).
// Сверху вниз: заголовок (+ статус «обновляется», справа — главная кнопка раздела) · вкладки (PageTabs) · тулбар · плашки
// (ошибка, загрузка, пусто) · доска/вид. Page-root — `h-full overflow-y-auto overflow-x-hidden` (правило 13 CLAUDE.md);
// fitBoard — на sm+ страница не скроллится, колонки листаются внутри.
//
// Тулбар (`toolbar`):
//   lead      — свои переключатели слева, видны всегда (Задачник: «По дням / По статусам», неделя ‹ ›);
//   search    — { value, onChange, onClear, placeholder } (значение — из useDebouncedSearch);
//   quick     — быстрые фильтры-счётчики QuickFilter[]: { key, label, icon?, dot?, count (null — не знаем), active, onToggle, title? };
//   filters   — { content (поля), activeCount, onReset? } — кнопка «Фильтры · N» с Popover (правило 4); null — нет;
//   select    — { active, onToggle, title? } — «Выбрать / Готово»; null — нет прав;
//   guideHref — «Как работать?»; reset — «Сбросить всё» (видна, когда что-то включено);
//   extra     — что-то ещё в конце ряда (на телефоне — внутри свёрнутой панели «Фильтры»);
//   below     — отдельный ряд под тулбаром на sm+ (БЧ: менеджер, товарные группы, проекты); на телефоне — внутри свёрнутой
//               панели сразу под быстрыми фильтрами (выше полей filters.content);
//   extraCount — сколько условий включено в extra/below (добавляется к счётчику телефонной кнопки «Фильтры»;
//               ПП: отделы/менеджеры в extra, БЧ: менеджер/группы/проекты в below).
// Телефон (решение владельца 08.12): поиск + ОДНА кнопка «Фильтры · N», под ней раскрываются быстрые фильтры и поля;
// «Выбрать» и «?» — иконками. Первый экран — колонка с карточками, а не фильтры.
//
// <PageTabs items active/> — вкладки раздела лентой (TabStrip, правило 12): items [{ key, label, count?, href?, onSelect?, title? }].
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { CheckSquare, HelpCircle, RefreshCw, RotateCcw, Search, SlidersHorizontal, X } from 'lucide-react';
import { Popover } from '@/components/ui/Popover';
import { TabStrip } from './TabStrip';

const BTN = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border px-3 text-sm transition-colors';
export const BTN_IDLE = `${BTN} border-[var(--color-border)] bg-[var(--color-bg-surface)] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]`;
export const BTN_ACTIVE = `${BTN} border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent)]`;
const tabCls = (on: boolean) => `inline-flex min-h-10 shrink-0 items-center gap-1 rounded-md px-3 text-sm ${on ? 'bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`;

export interface PageTab { key: string; label: string; count?: number | null; href?: string; onSelect?: () => void; title?: string }

export function PageTabs({ items, active, ariaLabel = 'Вид' }: { items: PageTab[]; active: string; ariaLabel?: string }) {
  return (
    <TabStrip activeKey={active} ariaLabel={ariaLabel} className="w-fit rounded-lg border border-[var(--color-border)]" innerClassName="gap-1 p-0.5">
      {items.map(t => {
        const on = t.key === active;
        const body = <>{t.label}{t.count != null && <span className={on ? 'opacity-80' : 'text-[var(--color-text-muted)]'}>· {t.count}</span>}</>;
        return t.onSelect || !t.href ? (
          <button key={t.key} type="button" data-tab-key={t.key} aria-current={on ? 'page' : undefined} title={t.title} onClick={t.onSelect} className={tabCls(on)}>{body}</button>
        ) : (
          <Link key={t.key} href={t.href} data-tab-key={t.key} aria-current={on ? 'page' : undefined} title={t.title} className={tabCls(on)}>{body}</Link>
        );
      })}
    </TabStrip>
  );
}

export interface QuickFilter {
  key: string;
  label: string;
  icon?: ReactNode;
  /** Точка вместо иконки («Новое»). */
  dot?: boolean;
  count: number | null;
  active: boolean;
  onToggle: () => void;
  title?: string;
}

export function QuickFilterButton({ q }: { q: QuickFilter }) {
  return (
    <button type="button" onClick={q.onToggle} aria-pressed={q.active} className={q.active ? BTN_ACTIVE : BTN_IDLE} title={q.title}>
      {q.dot ? <span aria-hidden className="h-2 w-2 rounded-full bg-[var(--color-accent)]" /> : q.icon}
      {q.label}{q.count != null && <span className="tabular-nums opacity-80">{q.count}</span>}
    </button>
  );
}

export interface KanbanToolbar {
  lead?: ReactNode;
  search?: { value: string; onChange: (v: string) => void; onClear: () => void; placeholder: string } | null;
  quick?: QuickFilter[];
  filters?: { content: ReactNode; activeCount: number; onReset?: () => void } | null;
  select?: { active: boolean; onToggle: () => void; title?: string } | null;
  guideHref?: string | null;
  reset?: { visible: boolean; onReset: () => void } | null;
  extra?: ReactNode;
  below?: ReactNode;
  extraCount?: number;
  /** «Недавние и избранное» (features/kanban-marks, 16.12) — видна всегда, и на телефоне рядом с поиском. */
  marks?: ReactNode;
}

function SearchBox({ s }: { s: NonNullable<KanbanToolbar['search']> }) {
  return (
    <label className="relative flex min-w-0 flex-1 basis-40 items-center sm:max-w-72 sm:basis-56">
      <Search size={15} className="pointer-events-none absolute left-3 text-[var(--color-text-muted)]" aria-hidden />
      <input value={s.value} onChange={e => s.onChange(e.target.value)} placeholder={s.placeholder} aria-label={s.placeholder} inputMode="search"
        className="min-h-11 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] pl-9 pr-9 text-base text-[var(--color-text)] outline-none focus:border-[var(--color-border-focus)] sm:text-sm" />
      {s.value && (
        <button type="button" onClick={s.onClear} aria-label="Очистить поиск"
          className="tap-target absolute right-2 rounded p-1 text-[var(--color-text-muted)] hover:text-[var(--color-text)]"><X size={14} /></button>
      )}
    </label>
  );
}

function FiltersPopover({ f }: { f: NonNullable<KanbanToolbar['filters']> }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen} align="start" className="w-[min(440px,calc(100vw-16px))] p-3" trigger={
      <button type="button" aria-expanded={open} className={f.activeCount ? BTN_ACTIVE : BTN_IDLE}>
        <SlidersHorizontal size={16} aria-hidden /> Фильтры{f.activeCount ? <span className="tabular-nums">· {f.activeCount}</span> : null}
      </button>
    }>
      <div className="flex min-w-0 flex-col gap-3">
        {f.content}
        {f.onReset && f.activeCount > 0 && (
          <button type="button" onClick={() => { f.onReset!(); setOpen(false); }}
            className="inline-flex min-h-11 items-center gap-1.5 self-start rounded-lg px-3 text-sm text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">
            <RotateCcw size={14} aria-hidden /> Сбросить фильтры
          </button>
        )}
      </div>
    </Popover>
  );
}

function Toolbar({ t }: { t: KanbanToolbar }) {
  const [phoneOpen, setPhoneOpen] = useState(false);
  const quick = t.quick ?? [];
  const phoneCount = quick.filter(q => q.active).length + (t.filters?.activeCount ?? 0) + (t.extraCount ?? 0);
  const selectBtn = t.select && (
    <button type="button" onClick={t.select.onToggle} aria-pressed={t.select.active} title={t.select.title ?? 'Отметить карточки галочками и сделать с ними одно действие'}
      aria-label={t.select.active ? 'Готово' : 'Выбрать'} className={t.select.active ? BTN_ACTIVE : BTN_IDLE}>
      <CheckSquare size={16} aria-hidden /><span className={t.select.active ? '' : 'hidden sm:inline'}>{t.select.active ? 'Готово' : 'Выбрать'}</span>
    </button>
  );
  const guide = t.guideHref && (
    <Link href={t.guideHref} className={`${BTN_IDLE} sm:ml-auto`} title="Инструкция: как работать с доской" aria-label="Как работать?">
      <HelpCircle size={16} aria-hidden /> <span className="hidden min-[900px]:inline">Как работать?</span>
    </Link>
  );
  const reset = t.reset?.visible && (
    <button type="button" onClick={t.reset.onReset} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-sm text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]" title="Сбросить поиск и все фильтры">
      <RotateCcw size={14} aria-hidden /> <span className="hidden sm:inline">Сбросить</span>
    </button>
  );
  return (
    <>
      {t.lead && <div className="flex min-w-0 flex-wrap items-center gap-2">{t.lead}</div>}
      {/* Телефон: поиск — своей строкой на всю ширину (17.12: в одной строке с иконками и счётчиком фильтров поле
          сжималось до ~95px и подсказка резалась до «Най»), под ним одна кнопка «Фильтры» + иконки. */}
      <div className="flex min-w-0 flex-col gap-2 sm:hidden">
        {t.search && <div className="flex min-w-0"><SearchBox s={t.search} /></div>}
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {(quick.length > 0 || t.filters || t.extra || t.below) && (
            <button type="button" onClick={() => setPhoneOpen(o => !o)} aria-expanded={phoneOpen} className={phoneCount ? BTN_ACTIVE : BTN_IDLE}>
              <SlidersHorizontal size={16} aria-hidden />Фильтры{phoneCount ? <span className="tabular-nums">{phoneCount}</span> : null}
            </button>
          )}
          {t.marks}
          {selectBtn}
          {guide}
        </div>
        {phoneOpen && (
          <div className="flex min-w-0 flex-col gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-3">
            {quick.length > 0 && <div className="flex min-w-0 flex-wrap gap-1.5">{quick.map(q => <QuickFilterButton key={q.key} q={q} />)}</div>}
            {t.below}
            {t.filters?.content}
            {t.extra}
            {reset}
          </div>
        )}
      </div>
      {/* sm+: всё в одну строку с переносом. */}
      <div className="hidden min-w-0 flex-wrap items-center gap-1.5 sm:flex">
        {t.search && <SearchBox s={t.search} />}
        {quick.map(q => <QuickFilterButton key={q.key} q={q} />)}
        {t.filters && <FiltersPopover f={t.filters} />}
        {selectBtn}
        {t.extra}
        {reset}
        {guide}
        {t.marks}
      </div>
      {t.below && <div className="hidden min-w-0 sm:block">{t.below}</div>}
    </>
  );
}

export function KanbanPage({ title, status, updating, mock, headerRight, tabs, toolbar, notices, fitBoard = true, children, overlays, side }: {
  title: string;
  /** Подпись рядом с заголовком («обновлено 12:30»). */
  status?: ReactNode;
  updating?: boolean;
  mock?: boolean;
  headerRight?: ReactNode;
  tabs?: ReactNode;
  toolbar?: KanbanToolbar | null;
  notices?: ReactNode;
  /** На sm+ страница не скроллится — колонки листаются внутри (вид «Доска»). */
  fitBoard?: boolean;
  children?: ReactNode;
  /** Окна, панель выделения, тосты — вне потока. */
  overlays?: ReactNode;
  /** Панель справа от доски на компьютере («Недавние и избранное»); null — нет. */
  side?: ReactNode;
}) {
  return (
    <div className={`flex h-full min-w-0 flex-col overflow-y-auto overflow-x-hidden ${fitBoard ? 'sm:overflow-y-hidden' : ''}`}>
      <div className="flex min-w-0 shrink-0 flex-col gap-3 px-4 pt-4 sm:px-6 sm:pt-6">
        <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          <h1 className="text-xl font-semibold text-[var(--color-text)]">{title}</h1>
          {status}
          {updating && (
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--color-bg-surface)] px-2 py-0.5 text-xs text-[var(--color-text-muted)]">
              <RefreshCw size={11} className="animate-spin" aria-hidden />обновляется…
            </span>
          )}
          {mock && <span className="rounded bg-[var(--color-warning)]/15 px-1.5 py-0.5 text-xs text-[var(--color-warning)]">моковые данные (dev)</span>}
          {headerRight && <div className="ml-auto flex shrink-0 items-center gap-2">{headerRight}</div>}
        </header>
        {tabs}
        {toolbar && <Toolbar t={toolbar} />}
        {notices}
      </div>
      {side ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
          {side}
        </div>
      ) : children}
      {overlays}
    </div>
  );
}

/** Плашка над доской: ошибка / загрузка / пусто. */
export function KanbanNotice({ tone = 'muted', children }: { tone?: 'muted' | 'error'; children: ReactNode }) {
  return (
    <div className={`rounded-lg bg-[var(--color-bg-surface)] p-4 text-sm ${tone === 'error' ? 'text-[var(--color-negative)]' : 'text-[var(--color-text-muted)]'}`}>{children}</div>
  );
}
