'use client';
// Блок «Поставщики и закупки» в левой колонке окна задачи-запроса логисту (владелец 10.12): по каждой позиции запроса —
// у кого мы её покупали (закупки 1С), когда и почём, и котировки снабжения со ссылкой на задачу Битрикса.
// Только логисту / руководителю снабжения: менеджеру слот ничего не рисует и НЕ ходит в API (а API ему отдаёт 403 —
// проверка на сервере, app/api/logist-kanban/v2/task/[id]/suppliers). Данные — копия Базы поставщиков (миграция 326).
//
// Адаптивность (аудит 19.12, п. 2.3/2.7): закупки на телефоне (< sm) — карточками «поставщик · регион / последняя цена ·
// дата · средняя / телефон кнопкой», с sm — таблица без колонки «Контакт» (контакт под именем поставщика), чтобы влезать
// в левую колонку окна без горизонтального скролла; таблица всё равно в scroll-x (страницу не раздвигает). Телефоны и
// почта — тап-зона 44px на таче. Позиции — <details> со сводкой min-h-11; «покупали» раскрыты, «не нашли» свёрнуты.
// Регион запроса — первым и подсвечен.
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Mail, Phone } from 'lucide-react';
import { Section } from '@/components/task-window/Section';
import type { LogistTask, LogistViewer } from '../../engine/tasks/contract';
import type { LogistSuppliersResponse, SupContact, SupPosition, SupPurchase, SupQuote } from '../../engine/suppliers/contract';
import { LogistV2Error, V2, qk, v2Fetch } from './api';
import { fmtDT, plural } from './format';

/** Цена: до 100 ₽ — с копейками (штуцер за 45,50 ₽), дальше — целыми. */
const price = (n: number | null | undefined) =>
  n == null ? '—' : `${n.toLocaleString('ru-RU', { maximumFractionDigits: Math.abs(n) < 100 ? 2 : 0 })} ₽`;
/** 'YYYY-MM-DD' → «05.11.26». */
const day = (s: string | null | undefined) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(2, 4)}` : '—');
const qty = (n: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

export function SuppliersSlot({ task, viewer }: { task: LogistTask; viewer: LogistViewer | null }) {
  const allowed = !!viewer && (viewer.isLogist || viewer.isLogistLead);
  const q = useQuery<LogistSuppliersResponse, LogistV2Error>({
    queryKey: qk.suppliers(task.id),
    queryFn: () => v2Fetch<LogistSuppliersResponse>(`${V2}/task/${task.id}/suppliers`),
    enabled: allowed,
    staleTime: 5 * 60_000,
    retry: (n, e) => n < 1 && !(e instanceof LogistV2Error && [403, 404].includes(e.status)),
  });
  if (!allowed) return null;
  if (q.error?.status === 403) return null;
  const d = q.data;
  const found = d?.positions.filter(p => p.purchases.length || p.quotes.length).length ?? 0;

  return (
    <Section title="Поставщики и закупки"
      extra={d?.available && d.builtAt ? <span className="text-[11px] font-normal normal-case tracking-normal" title={d.loadedAt ? `Копия Базы поставщиков, залита ${fmtDT(d.loadedAt)}` : undefined}>база от {d.builtAt}</span> : undefined}>
      {q.isLoading && <p className="text-[var(--color-text-muted)]">Ищу закупки по позициям…</p>}
      {q.error && <p className="text-[var(--color-negative)]">{q.error.message}</p>}
      {d && !d.available && <p className="text-[var(--color-text-muted)]">База поставщиков ещё не загружена — блок появится после ночной заливки.</p>}
      {d?.available && !d.positions.length && (
        <p className="text-[var(--color-text-muted)]">В запросе нет таблицы товаров и у сделки нет товаров — искать нечего.</p>
      )}
      {d?.available && d.positions.length > 0 && (
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-[11.5px] text-[var(--color-text-muted)]">
            Нашлось по {found} из {d.positions.length} {d.positions.length === 1 ? 'позиции' : 'позиций'}.
            {d.region ? <> Регион запроса — <b className="font-medium text-[var(--color-text-primary)]">{d.region}</b>, он первым.</> : null}
          </p>
          {d.positions.map((p, i) => (
            <PositionBlock key={`${p.source}:${p.name}:${i}`} p={p}
              open={p.match === 'exact' || (p.match === 'similar' && d.positions.length <= 3)} />
          ))}
        </div>
      )}
    </Section>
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
