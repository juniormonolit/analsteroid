'use client';
// Блок «Поставщики и закупки» в левой колонке окна задачи-запроса логисту (владелец 10.12; переделка 21.12 — «отстойная
// простынь → группировать по поставщику и табами разбивать на варианты»). Сверху — вкладки-варианты закупки
// (engine/suppliers/basket.ts: «Лучший» открыт по умолчанию, «Всё у одного», «Сборка из N», «Другой поставщик»), в каждой —
// сводка (итого с заездами, поставщиков, экономия) и карточки ПО ПОСТАВЩИКУ: что у него брать, почём, заезд, итог.
// Последняя вкладка «Все закупки» — прежний подробный список по позициям (свёрнутый), чтобы ничего не потерялось.
// Стоимость заезда — настройка админа (SettingsPanel → /api/logist-kanban/v2/suppliers/settings), приходит в ответе.
// Только логисту / руководителю снабжения: менеджеру слот ничего не рисует и НЕ ходит в API (а API ему отдаёт 403 —
// проверка на сервере, app/api/logist-kanban/v2/task/[id]/suppliers). Данные — копия Базы поставщиков (миграция 326).
//
// Адаптивность: вкладки — flex-wrap (без горизонтальной ленты, правило 12 CLAUDE.md), min-h-11; карточки поставщиков —
// без таблиц, строки позиций переносятся (375px без горизонтального скролла); телефон поставщика — кнопкой 44px.
// В «Всех закупках» на телефоне (< sm) — карточки, с sm — таблица в scroll-x (аудит 19.12, п. 2.3/2.7).
import { useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ChevronRight, Mail, Phone } from 'lucide-react';
import { Section } from '@/components/task-window/Section';
import type { LogistTask, LogistViewer } from '../../engine/tasks/contract';
import type { DescProductRow } from '../../engine/tasks/description';
import type { LogistSuppliersResponse, SupContact, SupPosition, SupPurchase, SupQuote } from '../../engine/suppliers/contract';
import { buildBasket, type BasketResult, type BasketSupplier, type BasketVariant } from '../../engine/suppliers/basket';
import { LogistV2Error, V2, qk, v2Fetch } from './api';
import { fmtDT, plural } from './format';

/** Цена: до 100 ₽ — с копейками (штуцер за 45,50 ₽), дальше — целыми. */
const price = (n: number | null | undefined) =>
  n == null ? '—' : `${n.toLocaleString('ru-RU', { maximumFractionDigits: Math.abs(n) < 100 ? 2 : 0 })} ₽`;
/** Сумма — всегда целыми рублями. */
const rub = (n: number) => `${Math.round(n).toLocaleString('ru-RU')} ₽`;
/** 'YYYY-MM-DD' → «05.11.26». */
const day = (s: string | null | undefined) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(2, 4)}` : '—');
const qty = (n: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: 2 });
const MUTED = 'text-[11.5px] text-[var(--color-text-muted)]';
const ALL_TAB = 'all';

export function SuppliersSlot({ task, viewer, products }: {
  task: LogistTask; viewer: LogistViewer | null;
  /** Строки товаров из описания — ради «Цены конкурента»: сравнить с ней закупку. */
  products?: DescProductRow[];
}) {
  const allowed = !!viewer && (viewer.isLogist || viewer.isLogistLead);
  const q = useQuery<LogistSuppliersResponse, LogistV2Error>({
    queryKey: qk.suppliers(task.id),
    queryFn: () => v2Fetch<LogistSuppliersResponse>(`${V2}/task/${task.id}/suppliers`),
    enabled: allowed,
    staleTime: 5 * 60_000,
    retry: (n, e) => n < 1 && !(e instanceof LogistV2Error && [403, 404].includes(e.status)),
  });
  const raw = q.data;
  const d = useMemo(() => {
    const rivals = new Map((products ?? []).filter(p => (p.competitorPrice ?? 0) > 0).map(p => [p.name, p.competitorPrice]));
    return raw && rivals.size ? { ...raw, positions: raw.positions.map(p => ({ ...p, competitorPrice: rivals.get(p.name) ?? null })) } : raw;
  }, [raw, products]);
  if (!allowed) return null;
  if (q.error?.status === 403) return null;

  return (
    <Section title="Поставщики и закупки"
      extra={d?.available && d.builtAt ? <span className="text-[11px] font-normal normal-case tracking-normal" title={d.loadedAt ? `Копия Базы поставщиков, залита ${fmtDT(d.loadedAt)}` : undefined}>база от {d.builtAt}</span> : undefined}>
      {q.isLoading && <p className="text-[var(--color-text-muted)]">Ищу закупки по позициям…</p>}
      {q.error && <p className="text-[var(--color-negative)]">{q.error.message}</p>}
      {d && !d.available && <p className="text-[var(--color-text-muted)]">База поставщиков ещё не загружена — блок появится после ночной заливки.</p>}
      {d?.available && !d.positions.length && (
        <p className="text-[var(--color-text-muted)]">В запросе нет таблицы товаров и у сделки нет товаров — искать нечего.</p>
      )}
      {d?.available && d.positions.length > 0 && <Variants d={d} />}
    </Section>
  );
}

/** Вкладки-варианты + «Все закупки». Переключатель региона пересчитывает варианты (на клиенте, без запроса). */
function Variants({ d }: { d: LogistSuppliersResponse }) {
  const [allRegions, setAllRegions] = useState(false);
  const today = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const own = useMemo(() => buildBasket(d.positions, { tripCost: d.tripCost, region: d.region, today }), [d, today]);
  const wide = useMemo(() => (d.region ? buildBasket(d.positions, { tripCost: d.tripCost, region: d.region, allRegions: true, today }) : own), [d, today, own]);
  const r = allRegions ? wide : own;
  const [tab, setTab] = useState<string | null>(null);
  // Выбранная вкладка живёт, пока такой вариант есть; иначе — первая («Лучший») или «Все закупки», если вариантов нет.
  const active = tab === ALL_TAB || r.variants.some(v => v.key === tab) ? tab! : (r.variants[0]?.key ?? ALL_TAB);
  const v = r.variants.find(x => x.key === active) ?? null;
  // Другие регионы закрывают больше или дешевле — подсказка рядом с переключателем.
  const widerHelps = !allRegions && !!d.region && wide.variants[0] && (!own.variants[0]
    || wide.variants[0].covered > own.variants[0].covered
    || (wide.variants[0].covered === own.variants[0].covered && wide.variants[0].total < own.variants[0].total - 0.5));
  const found = d.positions.filter(p => p.purchases.length || p.quotes.length).length;

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <p className={`min-w-0 flex-1 basis-56 ${MUTED}`}>
          Нашлось по {found} из {d.positions.length} {d.positions.length === 1 ? 'позиции' : 'позиций'}, в расчёте вариантов — {r.coverable}
          {' '}(только «покупали»). Заезд к поставщику — <b className="whitespace-nowrap font-medium text-[var(--color-text-primary)]">+{rub(r.tripCost)}</b>.
        </p>
        {d.region && (
          <div role="group" aria-label="Регион поставщиков" className="inline-flex shrink-0 overflow-hidden rounded-lg border border-[var(--color-border)] text-[12.5px]">
            {[false, true].map(all => (
              <button key={String(all)} type="button" aria-pressed={allRegions === all} onClick={() => setAllRegions(all)}
                className={`min-h-11 px-3 ${allRegions === all ? 'bg-[var(--color-accent)] font-medium text-[var(--color-text-inverse)]' : 'hover:bg-[var(--color-bg-hover)]'}`}>
                {all ? 'Все регионы' : `Только ${d.region}`}
              </button>
            ))}
          </div>
        )}
      </div>
      {widerHelps && (
        <p className={MUTED}>В других регионах {wide.variants[0].covered > (own.variants[0]?.covered ?? 0) ? 'закрывается больше позиций' : 'выходит дешевле'} — нажмите «Все регионы».</p>
      )}

      {/* Вкладок ≤ 5 — сеткой 2 в ряд на телефоне и переносом строки с sm, а не лентой со скроллом (правило 12 CLAUDE.md). */}
      <div role="tablist" aria-label="Варианты закупки" className="grid min-w-0 grid-cols-2 gap-1.5 sm:flex sm:flex-wrap">
        {r.variants.map(x => (
          <TabButton key={x.key} active={x.key === active} onClick={() => setTab(x.key)}>
            <span className="font-medium">{x.label}</span>
            <span className="tabular-nums opacity-80">{rub(x.total)}</span>
          </TabButton>
        ))}
        <TabButton active={active === ALL_TAB} onClick={() => setTab(ALL_TAB)}><span className="font-medium">Все закупки</span></TabButton>
      </div>

      {active !== ALL_TAB && v && <VariantPanel v={v} r={r} positions={d.positions} />}
      {active === ALL_TAB && (
        <div role="tabpanel" className="flex min-w-0 flex-col gap-1.5">
          {!r.variants.length && <EmptyVariants r={r} positions={d.positions} region={d.region} allRegions={allRegions} />}
          <p className={MUTED}>По каждой позиции — все закупки 1С и котировки снабжения{d.region ? <>, регион <b className="font-medium text-[var(--color-text-primary)]">{d.region}</b> первым</> : null}.</p>
          {d.positions.map((p, i) => (
            <PositionBlock key={`${p.source}:${p.name}:${i}`} p={p} open={d.positions.length === 1} />
          ))}
        </div>
      )}
    </div>
  );
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" role="tab" aria-selected={active} onClick={onClick}
      className={`inline-flex min-h-11 min-w-0 flex-col items-start justify-center rounded-lg border px-3 py-1 text-left text-[12.5px] leading-tight sm:flex-row sm:items-center sm:gap-1.5 ${active
        ? 'border-[var(--color-accent)] bg-[var(--color-accent-soft)] text-[var(--color-accent)]'
        : 'border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]'}`}>
      {children}
    </button>
  );
}

const names = (positions: SupPosition[], idx: number[]) => idx.map(i => positions[i]?.name).filter(Boolean).join(' · ');

function EmptyVariants({ r, positions, region, allRegions }: { r: BasketResult; positions: SupPosition[]; region: string | null; allRegions: boolean }) {
  return (
    <div className="rounded-md border border-dashed border-[var(--color-border)] px-2 py-2 text-[12.5px] text-[var(--color-text-muted)]">
      Вариантов закупки нет: ни у одной позиции нет точной закупки или котировки с ценой
      {region && !allRegions ? ` в регионе ${region}` : ''}.
      {r.similar.length > 0 && <> Похожие товары — ниже, по позициям: {names(positions, r.similar)}.</>}
    </div>
  );
}

function VariantPanel({ v, r, positions }: { v: BasketVariant; r: BasketResult; positions: SupPosition[] }) {
  const n = v.suppliers.length;
  const assumed = v.suppliers.some(s => s.lines.some(l => l.qtyAssumed));
  const hint = v.alsoSingle ? 'всё у одного поставщика' : v.kind === 'best' ? `сборка из ${n}` : null;
  const uncoveredSimilar = v.uncovered.filter(i => positions[i]?.match === 'similar');
  const uncoveredOther = v.uncovered.filter(i => positions[i]?.match !== 'similar');
  const best = r.variants[0];
  return (
    <div role="tabpanel" className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 rounded-md bg-[var(--color-bg-hover)] px-2 py-1.5">
        <span className="text-[15px] font-semibold tabular-nums">{rub(v.total)}</span>
        <span className={MUTED}>
          {plural(n, 'поставщик', 'поставщика', 'поставщиков')} · товары {rub(v.goods)} + {n === 1 ? 'заезд' : 'заезды'} {rub(v.trips)}
          {hint ? ` · ${hint}` : ''}
        </span>
        {v.savingVsSingle != null && Math.abs(v.savingVsSingle) >= 1 && (
          <span className={`text-[12px] font-medium ${v.savingVsSingle > 0 ? 'text-[var(--color-positive)]' : 'text-[var(--color-text-muted)]'}`}>
            {v.savingVsSingle > 0 ? `экономия ${rub(v.savingVsSingle)}` : `дороже на ${rub(-v.savingVsSingle)}`} к «всё у одного»
          </span>
        )}
        {best && best !== v && (
          <span className={MUTED}>
            {v.goods < best.goods - 0.5 ? `товары дешевле «Лучшего» на ${rub(best.goods - v.goods)}, но с заездами ` : ''}
            {v.total > best.total + 0.5 ? `дороже «Лучшего» на ${rub(v.total - best.total)}` : v.goods < best.goods - 0.5 ? 'столько же' : ''}
          </span>
        )}
      </div>
      {v.uncovered.length > 0 && (
        <p className="flex min-w-0 items-start gap-1.5 text-[12px] text-[var(--color-warning)]">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">
            Не закрыто {v.uncovered.length} из {r.positions}
            {uncoveredOther.length > 0 && <>: {names(positions, uncoveredOther)}</>}
            {uncoveredSimilar.length > 0 && <>{uncoveredOther.length ? '; ' : ': '}похожие, не в расчёте — {names(positions, uncoveredSimilar)} (см. «Все закупки»)</>}.
          </span>
        </p>
      )}
      {(v.anyStale || assumed) && (
        <p className={MUTED}>
          {v.anyStale && <>Цены с пометкой «старая» — старше 90 дней, уточните у поставщика. </>}
          {assumed && <>Где в запросе нет количества — посчитано за 1.</>}
        </p>
      )}
      <ul className="flex min-w-0 flex-col gap-2">
        {v.suppliers.map(s => <SupplierCard key={s.key} s={s} positions={positions} />)}
      </ul>
    </div>
  );
}

function SupplierCard({ s, positions }: { s: BasketSupplier; positions: SupPosition[] }) {
  return (
    <li className="flex min-w-0 flex-col gap-1 rounded-md border border-[var(--color-border)] px-2 py-1.5">
      <div className="flex min-w-0 items-start gap-2">
        <span className="min-w-0 flex-1 break-words font-medium">{s.supplier}</span>
        <RegionChip region={s.region} same={s.sameRegion} />
      </div>
      {(s.inn || s.contact) && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3">
          {s.inn && <span className={MUTED}>ИНН {s.inn}</span>}
          <ContactLines c={s.contact ? { ...s.contact, phone: null } : null} />
        </div>
      )}
      {s.contact?.phone && (
        <a href={tel(s.contact.phone)} className="inline-flex min-h-11 items-center justify-center gap-1.5 self-start rounded-lg border border-[var(--color-accent)] px-3 text-[13px] font-medium text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)]">
          <Phone size={14} aria-hidden />{s.contact.phone}
        </a>
      )}
      <ul className="flex min-w-0 flex-col divide-y divide-[var(--color-border)] text-[12.5px]">
        {s.lines.map(l => {
          const rival = positions[l.pos]?.competitorPrice ?? null;
          const qtyText = l.qtyAssumed ? '1 (кол-во не указано)' : (positions[l.pos]?.qtyText ?? qty(l.qty));
          return (
            <li key={l.pos} className="flex min-w-0 flex-wrap items-baseline gap-x-2 py-1">
              {/* Телефон: имя — строкой целиком, расчёт «кол-во × цена = сумма» — под ним справа; с sm — в одну строку. */}
              <span className="min-w-0 flex-1 basis-full break-words sm:basis-40">{l.name}</span>
              <span className="ml-auto whitespace-nowrap tabular-nums">
                <span className="text-[var(--color-text-muted)]">{qtyText} × {price(l.price)}</span>
                <span className="font-medium"> = {rub(l.sum)}</span>
              </span>
              <span className="flex w-full flex-wrap items-center gap-x-2 text-[11px] text-[var(--color-text-muted)]">
                <span className={l.stale ? 'text-[var(--color-warning)]' : ''}>{l.source === 'quote' ? 'котировка' : 'закупка'} {day(l.date)}{l.stale ? ' · старая' : ''}</span>
                {l.cash && <span>нал</span>}
                {rival != null && (
                  <span className={`font-medium ${l.price < rival ? 'text-[var(--color-positive)]' : 'text-[var(--color-negative)]'}`} title={`Цена конкурента — ${price(rival)} за единицу`}>
                    {l.price < rival ? `ниже цены конкурента на ${price(rival - l.price)}` : l.price > rival ? `выше цены конкурента на ${price(l.price - rival)}` : 'как у конкурента'}
                  </span>
                )}
                {l.taskUrl && (
                  <a href={l.taskUrl} target="_blank" rel="noreferrer" className={`${LINK} whitespace-nowrap`} title="Задача Битрикса, по которой собрана котировка">
                    задача № {l.taskId}<span aria-hidden>↗</span>
                  </a>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2 border-t border-[var(--color-border)] pt-1 text-[12.5px]">
        <span className="text-[var(--color-text-muted)]">Заезд <span className="tabular-nums">+{rub(s.trip)}</span></span>
        <span className="tabular-nums">Итого у поставщика <b className="font-semibold">{rub(s.total)}</b></span>
      </div>
    </li>
  );
}

// Один вид у всех трёх: мягкая заливка цвета + текст того же цвета (раньше «покупали» — сплошная заливка, остальные — мягкие).
const MATCH_BADGE: Record<SupPosition['match'], { text: string; cls: string; hint: string }> = {
  exact: { text: 'покупали', cls: 'bg-[color-mix(in_srgb,var(--color-positive)_14%,transparent)] text-[var(--color-positive)]', hint: 'Это имя есть в закупках 1С' },
  similar: { text: 'похожие', cls: 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]', hint: 'Точно такого имени в закупках нет — показаны похожие товары' },
  none: { text: 'не нашли', cls: 'bg-[var(--color-bg-hover)] text-[var(--color-text-muted)]', hint: 'Ни закупок, ни похожих товаров' },
};

function PositionBlock({ p, open }: { p: SupPosition; open: boolean }) {
  const b = MATCH_BADGE[p.match];
  const sup = new Set(p.purchases.map(x => x.supplierId)).size;
  const multi = p.products.length > 1;
  const counts = [
    sup ? plural(sup, 'поставщик', 'поставщика', 'поставщиков') : '',
    p.quotes.length ? plural(p.quotes.length, 'котировка', 'котировки', 'котировок') : '',
  ].filter(Boolean).join(' · ');
  const nameOf = (id: number) => p.products.find(x => x.id === id)?.name ?? '';
  return (
    <details open={open} className="group min-w-0 rounded-md border border-[var(--color-border)]">
      <summary className="flex min-h-11 min-w-0 cursor-pointer list-none items-center gap-2 px-2 py-1.5 hover:bg-[var(--color-bg-hover)] [&::-webkit-details-marker]:hidden">
        <ChevronRight size={14} className="shrink-0 text-[var(--color-text-muted)] transition-transform group-open:rotate-90" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="break-words font-medium">{p.name}</span>
          {p.qtyText && <span className="ml-1.5 whitespace-nowrap text-[11.5px] text-[var(--color-text-muted)]">{p.qtyText}</span>}
          {p.source === 'deal' && <span className="ml-1.5 whitespace-nowrap text-[11.5px] text-[var(--color-text-muted)]">· из сделки</span>}
          {counts && <span className="block text-[11.5px] text-[var(--color-text-muted)] sm:hidden">{counts}</span>}
        </span>
        {counts && <span className="hidden shrink-0 text-right text-[11.5px] text-[var(--color-text-muted)] sm:inline">{counts}</span>}
        <span title={b.hint} className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${b.cls}`}>{b.text}</span>
      </summary>
      <div className="flex min-w-0 flex-col gap-2 border-t border-[var(--color-border)] px-2 py-2">
        {p.match === 'similar' && (
          <p className="text-[11.5px] text-[var(--color-text-muted)]">
            Точного совпадения в закупках 1С нет, похожие: {p.products.map(x => x.name).join(' · ')}
          </p>
        )}
        {p.match === 'none' && <p className="text-[11.5px] text-[var(--color-text-muted)]">В закупках 1С и котировках ничего похожего не нашлось.</p>}
        {p.purchases.length > 0 && <PurchasesTable rows={p.purchases} productName={multi ? nameOf : null} />}
        {p.morePurchases > 0 && <p className="text-[11.5px] text-[var(--color-text-muted)]">И ещё {p.morePurchases} — старше или в других регионах.</p>}
        {p.purchases.length === 0 && p.match !== 'none' && <p className="text-[11.5px] text-[var(--color-text-muted)]">Закупок в 1С нет — только котировки.</p>}
        {p.quotes.length > 0 && <QuotesList rows={p.quotes} productName={multi ? nameOf : null} />}
      </div>
    </details>
  );
}

function RegionChip({ region, same }: { region: string | null; same: boolean }) {
  if (!region) return <span className="text-[var(--color-text-muted)]">—</span>;
  return (
    <span className={`inline-block whitespace-nowrap rounded px-1.5 text-[11.5px] ${same ? 'bg-[var(--color-accent)] font-semibold text-[var(--color-text-inverse)]' : 'bg-[var(--color-bg-hover)] text-[var(--color-text-secondary)]'}`}>
      {region}
    </span>
  );
}

/** Телефон/почта: на таче — 44px по высоте (звонок поставщику — главное действие с телефона), мышью — компактно. */
const LINK = 'inline-flex min-h-11 items-center gap-1 text-[var(--color-accent)] hover:underline pointer-fine:min-h-6';
const tel = (phone: string) => `tel:${phone.replace(/[^\d+]/g, '')}`;

/** Контакт поставщика — строкой под именем (в таблице и в карточке). */
function ContactLines({ c }: { c: SupContact | null }) {
  if (!c || (!c.name && !c.phone && !c.email)) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3">
      {c.name && <span className="min-w-0 break-words text-[11.5px] text-[var(--color-text-muted)]">{c.name}</span>}
      {c.phone && <a href={tel(c.phone)} className={`${LINK} whitespace-nowrap`}><Phone size={11} aria-hidden />{c.phone}</a>}
      {c.email && (
        <a href={`mailto:${c.email}`} className={`${LINK} min-w-0`} title={c.email}>
          <Mail size={11} className="shrink-0" aria-hidden /><span className="truncate">{c.email}</span>
        </a>
      )}
    </div>
  );
}

const docsText = (n: number) => `${n} док.`;

function PurchasesTable({ rows, productName }: { rows: SupPurchase[]; productName: ((id: number) => string) | null }) {
  const key = (r: SupPurchase) => `${r.productId}:${r.supplierId}:${r.region}`;
  return (
    <>
      {/* Телефон: карточки — цена и телефон видны без горизонтальной прокрутки. */}
      <ul className="flex min-w-0 flex-col gap-1.5 sm:hidden">
        {rows.map(r => (
          <li key={key(r)} className={`flex min-w-0 flex-col gap-0.5 rounded-md border border-[var(--color-border)] px-2 py-1.5 ${r.sameRegion ? 'bg-[var(--color-accent-soft)]' : ''}`}>
            <div className="flex min-w-0 items-start gap-2">
              <span className="min-w-0 flex-1 break-words font-medium">{r.supplier}</span>
              <RegionChip region={r.region} same={r.sameRegion} />
            </div>
            {productName && <div className="break-words text-[11px] text-[var(--color-text-muted)]">{productName(r.productId)}</div>}
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 tabular-nums">
              <span className="font-semibold">{price(r.lastPrice)}</span>
              <span className="text-[11.5px] text-[var(--color-text-muted)]">{day(r.lastDate)}</span>
              <span className="text-[11.5px] text-[var(--color-text-muted)]">· средняя {price(r.avgPrice)}</span>
              <span className="text-[11.5px] text-[var(--color-text-muted)]">· {docsText(r.docs)}, объём {qty(r.qty)}</span>
            </div>
            {r.contact?.phone && (
              <a href={tel(r.contact.phone)} className="inline-flex min-h-11 items-center justify-center gap-1.5 self-start rounded-lg border border-[var(--color-accent)] px-3 text-[13px] font-medium text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)]">
                <Phone size={14} aria-hidden />{r.contact.phone}
              </a>
            )}
            <ContactLines c={r.contact ? { ...r.contact, phone: null } : null} />
          </li>
        ))}
      </ul>
      {/* С sm — таблица; «Контакт» — под именем поставщика, отдельной колонки нет: влезает в левую колонку окна. */}
      <div className="scroll-x -mx-1 hidden px-1 sm:block">
        <table className="w-full min-w-[440px] border-collapse text-[12.5px]">
          <thead>
            <tr className="border-b border-[var(--color-border)] text-left text-[11.5px] text-[var(--color-text-muted)]">
              <th scope="col" className="py-1 pr-2 font-medium">Поставщик · контакт</th>
              <th scope="col" className="py-1 pr-2 font-medium">Регион</th>
              <th scope="col" className="whitespace-nowrap py-1 pr-2 text-right font-medium">Последняя</th>
              <th scope="col" className="whitespace-nowrap py-1 pr-2 text-right font-medium">Средняя</th>
              <th scope="col" className="whitespace-nowrap py-1 text-right font-medium" title="Документов закупки · объём">Закупки</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={key(r)}
                className={`border-b border-[var(--color-border)] align-top last:border-0 ${r.sameRegion ? 'bg-[var(--color-accent-soft)]' : ''}`}>
                <td className="min-w-[10rem] py-1.5 pr-2">
                  <div className="break-words font-medium">{r.supplier}</div>
                  {r.inn && <div className="text-[11px] text-[var(--color-text-muted)]">ИНН {r.inn}</div>}
                  {productName && <div className="break-words text-[11px] text-[var(--color-text-muted)]">{productName(r.productId)}</div>}
                  <ContactLines c={r.contact} />
                </td>
                <td className="py-1.5 pr-2"><RegionChip region={r.region} same={r.sameRegion} /></td>
                <td className="whitespace-nowrap py-1.5 pr-2 text-right tabular-nums">
                  <div className="font-medium">{price(r.lastPrice)}</div>
                  <div className="text-[11px] text-[var(--color-text-muted)]">{day(r.lastDate)}</div>
                </td>
                <td className="whitespace-nowrap py-1.5 pr-2 text-right tabular-nums">{price(r.avgPrice)}</td>
                <td className="whitespace-nowrap py-1.5 text-right tabular-nums">
                  {docsText(r.docs)}<div className="text-[11px] text-[var(--color-text-muted)]">объём {qty(r.qty)}</div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function QuotesList({ rows, productName }: { rows: SupQuote[]; productName: ((id: number) => string) | null }) {
  return (
    <div className="min-w-0">
      <div className="mb-1 text-[11.5px] font-medium text-[var(--color-text-muted)]">Котировки снабжения</div>
      <ul className="flex min-w-0 flex-col divide-y divide-[var(--color-border)]">
        {rows.map(r => (
          <li key={r.id} className={`flex min-w-0 flex-col gap-0.5 py-1 ${r.sameRegion ? 'bg-[var(--color-accent-soft)]' : ''}`}>
            {/* Две строки всегда: левая колонка окна узкая и на десктопе — в одну строку имя сжималось в столбик. */}
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="w-14 shrink-0 tabular-nums text-[11.5px] text-[var(--color-text-muted)]">{day(r.date)}</span>
              <span className="min-w-0 flex-1 break-words">
                <span className="font-medium">{r.supplier}</span>
                {productName && <span className="text-[11px] text-[var(--color-text-muted)]"> · {productName(r.productId)}</span>}
                {r.employee && <span className="text-[11px] text-[var(--color-text-muted)]"> · {r.employee}</span>}
              </span>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 pl-16">
              <span className="whitespace-nowrap font-medium tabular-nums">{price(r.price)}{r.cash ? <span className="ml-1 text-[11px] font-normal text-[var(--color-text-muted)]">нал</span> : null}</span>
              <RegionChip region={r.region} same={r.sameRegion} />
              {/* Своя ссылка, а не общий BxLink (min-h-8): на таче нужна тап-зона 44px. */}
              {r.taskUrl && (
                <a href={r.taskUrl} target="_blank" rel="noreferrer" title="Задача Битрикса, по которой собрана котировка" className={`${LINK} whitespace-nowrap text-[11.5px]`}>
                  задача № {r.taskId}<span aria-hidden>↗</span>
                </a>
              )}
              {r.contact?.phone && (
                <a href={tel(r.contact.phone)} className={`${LINK} whitespace-nowrap text-[12px]`}>
                  <Phone size={11} aria-hidden />{r.contact.phone}
                </a>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
