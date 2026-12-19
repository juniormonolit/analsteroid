'use client';
// Строки формы «Ответить на запрос» (AnswerForm.tsx): модель строки, поля и два вида одной и той же правки —
// таблица на широком экране (xl+) и карточки на телефоне/планшете/узком ноутбуке (аудит UX 19.12, п. 3.2: таблица
// 1180 px на 375 показывала полторы колонки, номенклатура и цена менеджера разъезжались при прокрутке).
// Оба вида рисуют одни и те же поля (fieldsFor) — разница только в раскладке; CSS прячет лишний вид (без гидрации).
// Поля помечены data-af="<key строки>:<поле>" — по ним форма прокручивает и фокусирует первое незаполненное.
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Database, Search, Trash2 } from 'lucide-react';
import { Popover } from '@/components/ui/Popover';
import { SearchSelect } from '@/components/ui/SearchSelect';
import type { AnswerNomenclature, AnswerProduction, PayForm } from '../../engine/answer/contract';
import type { Level, multipliersFor } from '../../engine/answer/managerPrice';
import { rub } from '../../engine/answer/text';
import type { LogistSuppliersResponse } from '../../engine/suppliers/contract';
import { LogistV2Error, V2, v2Fetch } from './api';

/** Видимый фокус с клавиатуры (аудит P3): одной сменой цвета рамки фокус почти не виден. */
export const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/50';
export const INPUT = `min-h-11 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-2.5 text-base text-[var(--color-text)] focus:border-[var(--color-border-focus)] sm:min-h-9 sm:text-sm ${FOCUS}`;
/** Незаполненное/неверное поле строки, которая уйдёт в ответ (правка владельца 17.12: подсветка прямо в строке). */
export const BAD = '!border-[var(--color-negative)] ring-1 ring-[var(--color-negative)]';
const LEVEL_LABEL: Record<Level, string> = { production: 'по поставщику', category: 'по категории', priceList: 'по прайсу', region: 'по региону', fallback: 'резервная матрица — маржа не загрузилась' };

// Свой ключ, не под 'logist-v2': общий refresh после действий не должен перечитывать (и сбрасывать) открытую форму.
export const answerKey = (taskId: number, kind: string) => ['logist-answer', taskId, kind] as const;

export interface Row {
  key: number;
  sourceName: string | null;
  sourceQty: string | null;
  competitor: number | null;
  name: string;
  bitrixId: string | null;
  category: string | null;
  calculator: string | null;
  production: string;
  unit: string;
  qty: string;
  purchase: string;
  purchaseType: PayForm;
  /** Цена менеджера руками; null — считается. */
  manual: string | null;
  characteristic: string;
  skipCalc: boolean;
  /** Точной номенклатуры в справочнике нет — похожие варианты под пустым полем; логист выбирает сам (задача 188861). */
  check: AnswerNomenclature[] | null;
  /** Открыть поиск поставщика с этой строкой (не нашёлся однозначно в справочнике). */
  supplierSearch: { query: string; key: number } | null;
  /** «Из базы»: поставщик не нашёлся в справочнике однозначно — подсказка под полем поставщика ЭТОЙ строки (п. 3.9). */
  supplierHint: string | null;
}

let seq = 1;
export const emptyRow = (o: Partial<Row> = {}): Row => ({
  key: seq++, sourceName: null, sourceQty: null, competitor: null, name: '', bitrixId: null, category: null, calculator: null, production: '', unit: '',
  qty: '', purchase: '', purchaseType: 'Безнал', manual: null, characteristic: '', skipCalc: false, check: null, supplierSearch: null, supplierHint: null, ...o,
});
export const num = (s: string): number | null => {
  const t = s.replace(/\s| /g, '').replace(',', '.');
  if (!t || !/^\d*\.?\d+$/.test(t)) return null;
  return Number(t);
};
/** Число в поле ввода — с запятой, как везде у пользователя (650,88), без разделителя тысяч. */
export const numInput = (n: number) => String(n).replace('.', ',');
const normName = (s: string) => s.trim().toLowerCase().replace(/ё/g, 'е').replace(/["«»]/g, '').replace(/\s+/g, ' ');

export type Field = 'name' | 'production' | 'unit' | 'qty' | 'purchase' | 'manual';
export interface RowIssue { field: Field; text: string }
export type Calc = (r: Row) => { mult: ReturnType<typeof multipliersFor>; auto: number; price: number; manual: boolean; pending: boolean };

export interface RowsProps {
  taskId: number; rows: Row[]; calc: Calc; set: (key: number, p: Partial<Row>) => void; payForm: PayForm;
  productions: AnswerProduction[]; units: string[]; dictLoading: { productions: boolean; units: boolean };
  suppliers: LogistSuppliersResponse | null;
  onPick: (key: number, n: AnswerNomenclature) => void; onBase: (key: number, supplier: string, inn: string | null, price: number | null, cash: boolean | null) => void;
  onRemove: (key: number) => void;
  /** Ошибки строк, которые уйдут в ответ: подсветка поля + текст под количеством/ценой менеджера. */
  issues: Map<number, RowIssue[]>;
}

export function Toggle({ value, onChange, label, soft = false }: { value: PayForm; onChange: (p: PayForm) => void; label: string; soft?: boolean }) {
  const opts = ['Нал', 'Безнал'] as const;
  return (
    <span role="radiogroup" aria-label={label} className="inline-flex shrink-0 overflow-hidden rounded-lg border border-[var(--color-border)]"
      onKeyDown={e => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        const next = value === 'Нал' ? 'Безнал' : 'Нал';
        onChange(next);
        (e.currentTarget.querySelector(`[data-v="${next}"]`) as HTMLElement | null)?.focus();
      }}>
      {opts.map(p => {
        const on = value === p;
        const look = on
          ? (soft ? 'bg-[var(--color-accent-soft)] font-semibold text-[var(--color-accent)]' : 'bg-[var(--color-accent)] font-semibold text-[var(--color-text-inverse)]')
          : 'hover:bg-[var(--color-bg-hover)]';
        return (
          <button key={p} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} data-v={p} onClick={() => onChange(p)}
            className={`min-h-11 px-2.5 text-[12.5px] sm:min-h-8 ${look} ${FOCUS} focus-visible:ring-inset`}>{p}</button>
        );
      })}
    </span>
  );
}

/** Одинаковые для таблицы и карточки поля строки. */
function useRowFields(p: RowsProps) {
  const prodOptions = useMemo(() => p.productions.map(x => ({ value: x.production, label: x.production, hint: x.inn || null })), [p.productions]);
  const unitOptions = useMemo(() => p.units.map(u => ({ value: u, label: u })), [p.units]);
  return (r: Row) => {
    const c = p.calc(r);
    const lvl = p.payForm === 'Нал' ? c.mult.from.nal : c.mult.from.unnal;
    const pos = p.suppliers?.positions.find(x => r.sourceName && normName(x.name) === normName(r.sourceName));
    const iss = p.issues.get(r.key) ?? [];
    const issue = (f: Field) => iss.find(i => i.field === f) ?? null;
    const bad = (f: Field) => (issue(f) ? BAD : '');
    const af = (f: Field) => `${r.key}:${f}`;
    const errText = (f: Field) => { const i = issue(f); return i ? <p className="mt-0.5 text-[11.5px] text-[var(--color-negative)]">{i.text}</p> : null; };
    const qtyIssue = issue('qty'), manualIssue = issue('manual');

    return {
      source: r.sourceName ? (
        <div className="text-[11.5px] text-[var(--color-text-muted)]">в запросе: <span className="text-[var(--color-text)]">{r.sourceName}</span>{r.sourceQty ? ` · ${r.sourceQty}` : ''}{r.competitor ? <> · конкурент <b className="font-medium text-[var(--color-text)]">{rub(r.competitor)} ₽</b></> : null}</div>
      ) : null,
      nomenclature: (
        <div className="flex min-w-0 flex-col">
          <div data-af={af('name')}>
            <NomenclaturePicker taskId={p.taskId} value={r.name} initial={r.sourceName ?? ''} onPick={n => p.onPick(r.key, n)} invalid={!!issue('name')} />
          </div>
          {r.bitrixId && <div className="mt-0.5 text-[11px] text-[var(--color-text-muted)]">ID {r.bitrixId}{r.category ? ` · ${r.category}` : ''}</div>}
          {r.check && !r.name && (
            <div className="mt-1 flex min-w-0 flex-col gap-0.5 rounded border border-[var(--color-negative)] px-1.5 py-1 text-[11.5px]">
              <span className="text-[var(--color-negative)]">Точной позиции в справочнике нет — выберите сами{r.check.length ? ' (похожие ниже: проверьте размеры и марку)' : ' через поиск'}.</span>
              {r.check.slice(0, 5).map((a, i) => (
                <button key={i} type="button" onClick={() => p.onPick(r.key, a)} className={`min-h-11 rounded text-left text-[var(--color-accent)] hover:underline sm:min-h-6 ${FOCUS}`}>{a.name}</button>
              ))}
            </div>
          )}
        </div>
      ),
      supplier: (
        <div className="flex min-w-0 flex-col">
          <div data-af={af('production')}>
            <SearchSelect ariaLabel="Поставщик" searchable value={r.production} onChange={v => p.set(r.key, { production: v, supplierSearch: null, supplierHint: null })}
              placeholder={p.dictLoading.productions ? 'загружаю список…' : 'поставщик'}
              searchPlaceholder="Поиск поставщика" options={prodOptions} openWith={r.supplierSearch}
              className={`min-h-11 w-full min-w-0 sm:min-h-9 ${FOCUS} ${bad('production')}`} panelClassName="w-80 max-w-[calc(100vw-16px)]" />
          </div>
          {r.supplierHint && (
            <p className="mt-1 flex min-w-0 items-start gap-1 text-[11.5px] text-[var(--color-warning)]">
              <AlertTriangle size={12} className="mt-px shrink-0" aria-hidden /><span className="min-w-0 break-words">{r.supplierHint}</span>
            </p>
          )}
          {pos && (pos.purchases.length > 0 || pos.quotes.length > 0) && <FromBase pos={pos} onPick={(s, inn, pr, cash) => p.onBase(r.key, s, inn, pr, cash)} />}
        </div>
      ),
      unit: (
        <div data-af={af('unit')}>
          <SearchSelect ariaLabel="Единица" value={r.unit} onChange={v => p.set(r.key, { unit: v })} placeholder={p.dictLoading.units ? 'загружаю…' : 'ед.'} searchable
            options={unitOptions} className={`min-h-11 w-full min-w-0 sm:min-h-9 ${FOCUS} ${bad('unit')}`} />
        </div>
      ),
      qty: (
        <div className="flex min-w-0 flex-col">
          <input data-af={af('qty')} aria-label="Количество" aria-invalid={!!qtyIssue || undefined} inputMode="decimal" value={r.qty}
            onChange={e => p.set(r.key, { qty: e.target.value })} className={`${INPUT} ${bad('qty')}`} />
          {qtyIssue && r.qty.trim() !== '' && errText('qty')}
        </div>
      ),
      purchase: (
        <input data-af={af('purchase')} aria-label="Закупочная цена" inputMode="decimal" value={r.purchase} onChange={e => p.set(r.key, { purchase: e.target.value })}
          className={`${INPUT} ${bad('purchase')}`} placeholder="0" />
      ),
      purchaseType: <Toggle value={r.purchaseType} onChange={pt => p.set(r.key, { purchaseType: pt })} label="Платим поставщику" soft />,
      manager: (
        <div className="flex min-w-0 flex-col">
          <input data-af={af('manual')} aria-label="Цена менеджера" aria-invalid={!!manualIssue || undefined} inputMode="decimal"
            value={r.manual ?? (c.auto ? numInput(c.auto) : '')} placeholder={c.pending ? 'жду маржу…' : ''}
            onChange={e => p.set(r.key, { manual: e.target.value })}
            className={`${INPUT} ${c.manual && !manualIssue ? 'border-[var(--color-warning)]' : ''} ${manualIssue && !c.pending ? BAD : ''}`} />
          {manualIssue && !c.pending && r.manual != null && errText('manual')}
          <div className="text-[11px] text-[var(--color-text-muted)]">
            {r.manual != null
              ? <button type="button" className={`tap-target min-h-6 rounded text-[var(--color-accent)] hover:underline ${FOCUS}`} onClick={() => p.set(r.key, { manual: null })}>вернуть расчёт{c.auto ? ` ${rub(c.auto)}` : ''}</button>
              : c.pending ? <span>загружаю справочник маржи…</span>
                : <span title="Наценка к закупочной цене и откуда она взята (справочник маржи сервиса ответов)">×{rub(Math.round((p.payForm === 'Нал' ? c.mult.nal : c.mult.unnal) * 10000) / 10000)} {lvl ? LEVEL_LABEL[lvl] : 'маржа не задана'}</span>}
          </div>
        </div>
      ),
      characteristic: <input aria-label="Характеристика" value={r.characteristic} onChange={e => p.set(r.key, { characteristic: e.target.value })} className={INPUT} />,
      skip: (inTable: boolean) => (
        <label className={`inline-flex min-h-11 cursor-pointer items-center gap-2 ${inTable ? 'justify-center' : ''}`} title="Цена этой позиции не попадёт в калькулятор">
          <input type="checkbox" checked={r.skipCalc} onChange={e => p.set(r.key, { skipCalc: e.target.checked })}
            aria-label={inTable ? 'Не в калькулятор' : undefined} className={`h-4 w-4 accent-[var(--color-accent)] ${FOCUS}`} />
          {!inTable && <span className="text-[12.5px]">Не в калькулятор</span>}
        </label>
      ),
      remove: (
        <button type="button" aria-label="Убрать строку" title="Убрать строку из ответа" onClick={() => p.onRemove(r.key)}
          className={`tap-target rounded p-1 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-negative)] ${FOCUS}`}><Trash2 size={14} /></button>
      ),
    };
  };
}

/** Таблица (xl+) и карточки (уже xl) — оба вида одних и тех же строк; лишний прячет CSS. */
export function RowsEditor(p: RowsProps) {
  const fields = useRowFields(p);
  const th = 'px-1.5 py-1 text-left align-bottom text-[11.5px] font-medium leading-tight text-[var(--color-text-muted)]';
  const built = p.rows.map((r, i) => ({ r, n: i + 1, f: fields(r) }));
  const lbl = 'mb-0.5 block text-[11.5px] text-[var(--color-text-muted)]';
  return (
    <>
      <div className="hidden xl:block">
        <div className="scroll-x -mx-1 px-1">
          <table className="w-full min-w-[1180px] border-collapse text-[12.5px]">
            <thead>
              <tr className="border-b border-[var(--color-border)]">
                <th scope="col" className={th}>Номенклатура</th><th scope="col" className={th}>Поставщик</th><th scope="col" className={th}>Ед.</th>
                <th scope="col" className={th}>Кол-во</th><th scope="col" className={th}>Закупка, ₽</th><th scope="col" className={th}>Платим поставщику</th>
                <th scope="col" className={th}>Цена менеджера (клиенту: {p.payForm})</th><th scope="col" className={th}>Характеристика</th>
                <th scope="col" className={th}>Не в калькулятор</th><th scope="col" className={th}><span className="sr-only">Убрать строку</span></th>
              </tr>
            </thead>
            <tbody>
              {built.map(({ r, n, f }) => (
                <tr key={r.key} className="border-b border-[var(--color-border)] align-top last:border-0">
                  <td className="w-[24%] px-1.5 py-1.5">
                    <div className="mb-1 flex min-w-0 gap-1.5"><span className="shrink-0 text-[11.5px] font-medium text-[var(--color-text-muted)]">{n}.</span>{f.source}</div>
                    {f.nomenclature}
                  </td>
                  <td className="w-[16%] px-1.5 py-1.5">{f.supplier}</td>
                  <td className="w-[7%] px-1.5 py-1.5">{f.unit}</td>
                  <td className="w-[8%] min-w-[88px] px-1.5 py-1.5">{f.qty}</td>
                  <td className="w-[9%] px-1.5 py-1.5">{f.purchase}</td>
                  <td className="px-1.5 py-1.5">{f.purchaseType}</td>
                  <td className="w-[11%] px-1.5 py-1.5">{f.manager}</td>
                  <td className="w-[11%] px-1.5 py-1.5">{f.characteristic}</td>
                  <td className="px-1.5 py-0.5 text-center">{f.skip(true)}</td>
                  <td className="px-1 py-1.5">{f.remove}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <ol className="flex min-w-0 flex-col gap-2 xl:hidden">
        {built.map(({ r, n, f }) => (
          <li key={r.key} className="flex min-w-0 flex-col gap-2 rounded-lg border border-[var(--color-border)] p-2.5">
            <div className="flex min-w-0 items-start gap-2">
              <span className="mt-0.5 shrink-0 text-[12.5px] font-semibold">Позиция {n}</span>
              <div className="min-w-0 flex-1">{f.source}</div>
              {f.remove}
            </div>
            <div className="min-w-0"><span className={lbl}>Номенклатура</span>{f.nomenclature}</div>
            <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="min-w-0"><span className={lbl}>Поставщик</span>{f.supplier}</div>
              <div className="min-w-0"><span className={lbl}>Единица</span>{f.unit}</div>
              <div className="min-w-0"><span className={lbl}>Количество</span>{f.qty}</div>
              <div className="min-w-0"><span className={lbl}>Закупочная цена, ₽</span>{f.purchase}</div>
              <div className="min-w-0"><span className={lbl}>Платим поставщику</span>{f.purchaseType}</div>
              <div className="min-w-0"><span className={lbl}>Цена менеджера, ₽ (клиенту: {p.payForm})</span>{f.manager}</div>
            </div>
            <div className="min-w-0"><span className={lbl}>Характеристика</span>{f.characteristic}</div>
            {f.skip(false)}
          </li>
        ))}
      </ol>
    </>
  );
}

/** Поиск номенклатуры по справочнику сервиса ответов (через наш сервер). */
function NomenclaturePicker({ taskId, value, initial, onPick, invalid = false }: { taskId: number; value: string; initial: string; onPick: (n: AnswerNomenclature) => void; invalid?: boolean }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  useEffect(() => { const h = setTimeout(() => setDq(q.trim()), 300); return () => clearTimeout(h); }, [q]);
  const res = useQuery<{ items: AnswerNomenclature[] }, LogistV2Error>({
    queryKey: answerKey(taskId, `search:${dq}`), enabled: open && dq.length >= 2, staleTime: 60_000,
    queryFn: () => v2Fetch(`${V2}/task/${taskId}/answer/dict?${new URLSearchParams({ kind: 'search', query: dq })}`),
  });
  return (
    <Popover open={open} onOpenChange={o => { setOpen(o); if (o && !q) { setQ(initial); setDq(initial.trim()); } }} className="w-[420px] max-w-[calc(100vw-16px)] p-2"
      trigger={(
        <button type="button" aria-label={value ? `Номенклатура: ${value}` : 'Подобрать номенклатуру'} aria-invalid={invalid || undefined}
          className={`${INPUT} flex items-center gap-1.5 text-left ${value ? '' : 'text-[var(--color-text-muted)]'} ${invalid ? BAD : ''}`}>
          <Search size={13} className="shrink-0" aria-hidden /><span className="min-w-0 flex-1 truncate">{value || 'подобрать из справочника'}</span>
        </button>
      )}>
      <div className="flex min-w-0 flex-col gap-1.5">
        <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Название, марка, размер…" className={INPUT} aria-label="Поиск номенклатуры" />
        <div className="max-h-72 min-w-0 overflow-y-auto">
          {dq.length < 2 && <p className="px-1 py-2 text-[12px] text-[var(--color-text-muted)]">Введите хотя бы 2 символа</p>}
          {res.isFetching && <p className="px-1 py-2 text-[12px] text-[var(--color-text-muted)]">Ищу…</p>}
          {res.error && <p className="px-1 py-2 text-[12px] text-[var(--color-negative)]">{res.error.message}</p>}
          {res.data && !res.data.items.length && !res.isFetching && <p className="px-1 py-2 text-[12px] text-[var(--color-text-muted)]">Ничего не нашлось — попробуйте короче</p>}
          {res.data?.items.map((n, i) => (
            <button key={`${n.bitrix_id}:${i}`} type="button" onClick={() => { onPick(n); setOpen(false); }}
              className={`flex min-h-11 w-full min-w-0 flex-col items-start rounded px-2 py-1 text-left hover:bg-[var(--color-bg-hover)] sm:min-h-9 ${FOCUS}`}>
              <span className="min-w-0 break-words text-[13px]">{n.name}</span>
              <span className="text-[11px] text-[var(--color-text-muted)]">{[n.category, n.measure, n.bitrix_id ? `ID ${n.bitrix_id}` : 'без ID'].filter(Boolean).join(' · ')}</span>
            </button>
          ))}
        </div>
      </div>
    </Popover>
  );
}

/** «Из базы»: поставщик и прошлая цена из «Поставщики и закупки» одним нажатием. */
function FromBase({ pos, onPick }: { pos: LogistSuppliersResponse['positions'][number]; onPick: (supplier: string, inn: string | null, price: number | null, cash: boolean | null) => void }) {
  const [open, setOpen] = useState(false);
  const items = [
    ...pos.quotes.slice(0, 6).map(q => ({ k: `q${q.id}`, supplier: q.supplier, inn: q.inn, price: q.price, cash: q.cash as boolean | null, note: `котировка ${q.date.slice(0, 10)}${q.cash ? ' · нал' : ''}`, same: q.sameRegion })),
    ...pos.purchases.slice(0, 8).map(p => ({ k: `p${p.productId}:${p.supplierId}:${p.region}`, supplier: p.supplier, inn: p.inn, price: p.lastPrice, cash: null, note: `закупка 1С ${p.lastDate ?? ''} · ${p.region}`, same: p.sameRegion })),
  ];
  return (
    <Popover open={open} onOpenChange={setOpen} className="w-[360px] max-w-[calc(100vw-16px)] p-1"
      trigger={<button type="button" className={`mt-1 inline-flex min-h-11 items-center gap-1 self-start rounded px-1 text-[12px] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)] sm:min-h-7 ${FOCUS}`}><Database size={12} aria-hidden /> Из базы ({items.length})</button>}>
      <div className="flex max-h-80 min-w-0 flex-col overflow-y-auto">
        {items.map(x => (
          <button key={x.k} type="button" onClick={() => { onPick(x.supplier, x.inn, x.price, x.cash); setOpen(false); }}
            className={`flex min-h-11 w-full min-w-0 items-center gap-2 rounded px-2 py-1 text-left hover:bg-[var(--color-bg-hover)] ${FOCUS}`}>
            <span className="min-w-0 flex-1">
              <span className="block break-words text-[13px]">{x.supplier}</span>
              <span className={`block text-[11px] ${x.same ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-muted)]'}`}>{x.note}</span>
            </span>
            <span className="shrink-0 tabular-nums text-[13px] font-medium">{x.price != null ? `${rub(x.price)} ₽` : '—'}</span>
          </button>
        ))}
      </div>
    </Popover>
  );
}
