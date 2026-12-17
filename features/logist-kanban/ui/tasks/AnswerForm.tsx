'use client';
// Форма «Ответить на запрос» в окне запроса логисту — наш аналог кнопки коллег в задаче Битрикса (инструкция
// MONOLITIKA_BUTTON.md; их страницу встроить нельзя — она на BX24). Сервер — engine/answer/*, роуты /v2/task/{id}/answer*.
//
// Логист по каждой позиции запроса выбирает номенклатуру (поиск по справочнику сервиса ответов), поставщика, единицу,
// вводит закупочную цену — цена менеджера считается сама (engine/answer/managerPrice.ts, правится руками). «Из базы» —
// поставщик и прошлая цена из блока «Поставщики и закупки» одним нажатием. Ниже — «как станет» товаров сделки и
// предпросмотр текста ответа (правится). «Отправить» — пять шагов по порядку, итог по каждому.
//
// Повтор: кнопка блокируется на время отправки; сервер держит замок по задаче и не даёт второй ответ в окне
// LOGIST_ANSWER_REPEAT_SEC без явного «Отправить ещё раз». Автоповторов нет.
// Адаптивность: Modal (на телефоне bottom-sheet), таблица строк — в scroll-x, поля ≥16px на телефоне, без нативных select.
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, CircleDashed, Database, Info, Plus, Search, Trash2, XCircle } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Popover } from '@/components/ui/Popover';
import { SearchSelect } from '@/components/ui/SearchSelect';
import { primaryBtn, secondaryBtn } from '@/components/task-window/ActionBar';
import {
  ANSWER_STEP_LABEL, type AnswerCategory, type AnswerDealChange, type AnswerMargins, type AnswerNomenclature, type AnswerOpenResponse,
  type AnswerProduction, type AnswerRowInput, type AnswerSendBody, type AnswerSendResponse, type AnswerStep, type PayForm,
} from '../../engine/answer/contract';
import { managerPrice, multipliersFor, type Level } from '../../engine/answer/managerPrice';
import { answerText, rub } from '../../engine/answer/text';
import { matchProduction, normalizeUnit } from '../../engine/answer/match';
import { dealChanges } from '../../engine/answer/build';
import type { LogistSuppliersResponse } from '../../engine/suppliers/contract';
import { LogistV2Error, V2, qk, useRefreshLogist, v2Fetch } from './api';
import { fmtDT } from './format';

const INPUT = 'min-h-11 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-2.5 text-base text-[var(--color-text)] outline-none focus:border-[var(--color-border-focus)] sm:min-h-9 sm:text-sm';
/** Незаполненное обязательное поле строки, которая уйдёт в ответ (правка владельца 17.12: подсветка прямо в строке). */
const BAD = '!border-[var(--color-negative)] ring-1 ring-[var(--color-negative)]';
const LEVEL_LABEL: Record<Level, string> = { production: 'по поставщику', category: 'по категории', priceList: 'по прайсу', region: 'по региону', fallback: 'резервная матрица — маржа не загрузилась' };

interface Row {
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
}

let seq = 1;
const emptyRow = (o: Partial<Row> = {}): Row => ({
  key: seq++, sourceName: null, sourceQty: null, competitor: null, name: '', bitrixId: null, category: null, calculator: null, production: '', unit: '',
  qty: '', purchase: '', purchaseType: 'Безнал', manual: null, characteristic: '', skipCalc: false, check: null, supplierSearch: null, ...o,
});
const num = (s: string): number | null => {
  const t = s.replace(/\s| /g, '').replace(',', '.');
  if (!t || !/^\d*\.?\d+$/.test(t)) return null;
  return Number(t);
};
const normName = (s: string) => s.trim().toLowerCase().replace(/ё/g, 'е').replace(/["«»]/g, '').replace(/\s+/g, ' ');

// Свой ключ, не под 'logist-v2': общий refresh после действий не должен перечитывать (и сбрасывать) открытую форму.
export const answerKey = (taskId: number, kind: string) => ['logist-answer', taskId, kind] as const;
const dictKey = answerKey;

export function AnswerForm({ taskId, open, onClose }: { taskId: number; open: boolean; onClose: () => void }) {
  const refresh = useRefreshLogist();
  const base = `${V2}/task/${taskId}/answer`;
  const opened = useQuery<AnswerOpenResponse, LogistV2Error>({
    queryKey: dictKey(taskId, 'open'), queryFn: () => v2Fetch(base), enabled: open, staleTime: 0, gcTime: 0, retry: false,
    refetchOnWindowFocus: false,
  });
  const dict = <T,>(kind: string) => ({ queryKey: dictKey(taskId, kind), queryFn: () => v2Fetch<T>(`${base}/dict?kind=${kind}`), enabled: open, staleTime: 5 * 60_000, retry: 1 });
  const productions = useQuery<{ items: AnswerProduction[] }, LogistV2Error>(dict('productions'));
  const units = useQuery<{ items: string[] }, LogistV2Error>(dict('units'));
  const margins = useQuery<{ margins: AnswerMargins }, LogistV2Error>(dict('margins'));
  const suppliers = useQuery<LogistSuppliersResponse, LogistV2Error>({
    queryKey: qk.suppliers(taskId), queryFn: () => v2Fetch(`${V2}/task/${taskId}/suppliers`), enabled: open, staleTime: 5 * 60_000, retry: false,
  });

  const d = opened.data;
  const [rows, setRows] = useState<Row[]>([]);
  const [payForm, setPayForm] = useState<PayForm>('Нал');
  const [region, setRegion] = useState('');
  const [comment, setComment] = useState('');
  const [textEdit, setTextEdit] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<AnswerSendResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [recentAt, setRecentAt] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);

  // Новое открытие — свежая форма из ответа сервера.
  useEffect(() => {
    if (!d) return;
    setRows(d.items.length
      ? d.items.map(i => {
        const s = i.suggestion;
        return emptyRow({
          sourceName: i.name, competitor: i.competitorPrice ?? null, sourceQty: i.qty != null ? `${rub(i.qty)}${i.unit ? ` ${i.unit}` : ''}` : null,
          qty: i.qty != null ? String(i.qty) : '', unit: i.unitSuggested ?? '',
          ...(s ? { name: s.nomenclature.name, bitrixId: s.nomenclature.bitrix_id, category: s.category, calculator: s.calculator }
            : { check: i.candidates?.length ? i.candidates : [] }),
        });
      })
      : [emptyRow()]);
    setPayForm(d.paymentForm); setRegion(d.region ?? ''); setComment(''); setTextEdit(null); setResult(null); setError(null); setRecentAt(null);
  }, [d]);

  const m = margins.data?.margins ?? null;
  const calc = (r: Row) => {
    const mult = multipliersFor(m, { production: r.production || null, category: r.category, calculator: r.calculator, region: region || null, purchaseType: r.purchaseType });
    const p = num(r.purchase) ?? 0;
    const auto = managerPrice(p, mult, payForm);
    const manual = r.manual != null ? num(r.manual) : null;
    return { mult, auto, price: manual ?? auto, manual: manual != null };
  };
  const set = (key: number, patch: Partial<Row>) => setRows(rs => rs.map(r => (r.key === key ? { ...r, ...patch } : r)));

  // Категория и калькулятор товара — для уровней маржи (getCategories).
  const pickNomenclature = async (key: number, n: AnswerNomenclature) => {
    const unit = normalizeUnit(n.measure, units.data?.items ?? []);
    setRows(rs => rs.map(r => (r.key === key ? { ...r, name: n.name, bitrixId: n.bitrix_id, category: n.category, calculator: null, check: null, ...(unit && !r.unit ? { unit } : {}) } : r)));
    try {
      const j = await v2Fetch<{ items: (AnswerCategory | null)[] }>(`${base}/dict`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: [{ name: n.name, bitrixId: n.bitrix_id }] }),
      });
      const c = j.items[0];
      if (c) set(key, { category: c.category ?? n.category, calculator: c.calculator });
    } catch { /* без категории — маржа по региону */ }
  };

  const fromBase = (key: number, supplier: string, inn: string | null, price: number | null, cash: boolean | null) => {
    const m = matchProduction(supplier, inn, productions.data?.items ?? []);
    set(key, {
      ...(m.production ? { production: m.production, supplierSearch: null } : { production: '', supplierSearch: { query: m.query, key: Date.now() } }),
      ...(price != null ? { purchase: String(price) } : {}), ...(cash != null ? { purchaseType: cash ? 'Нал' : 'Безнал' } : {}), manual: null,
    });
    setHint(m.production ? null : `«${supplier}» в справочнике производств однозначно не нашёлся — цена подставлена, выберите поставщика в открывшемся поиске.`);
  };

  // Позиция запроса без выбранной номенклатуры НЕ пропускается молча: выберите её или уберите строку корзиной.
  const filled = rows.filter(r => r.sourceName || r.name || r.production || r.purchase);
  const problems: string[] = [];
  filled.forEach((r, i) => {
    const n = `Строка ${i + 1}`;
    if (!r.name) problems.push(r.sourceName ? `${n}: выберите номенклатуру сами (точной «${r.sourceName}» в справочнике нет) или уберите строку` : `${n}: выберите номенклатуру`);
    if (!r.production) problems.push(`${n}: выберите поставщика`);
    if (!r.unit) problems.push(`${n}: выберите единицу`);
    if (!((num(r.purchase) ?? 0) > 0)) problems.push(`${n}: закупочная цена больше 0`);
    else if (!(calc(r).price > 0)) problems.push(`${n}: нет цены менеджера`);
  });
  if (!filled.length) problems.push('Заполните хотя бы одну строку');
  if (!/^(СПБ|МСК|КРД)$/.test(region)) problems.push('Выберите регион');

  const sendRows: AnswerRowInput[] = filled.map(r => {
    const c = calc(r);
    return {
      sourceName: r.sourceName, name: r.name, bitrixId: r.bitrixId, production: r.production, unit: r.unit, qty: num(r.qty),
      purchasePrice: num(r.purchase) ?? 0, purchaseType: r.purchaseType, managerPrice: c.price, multipliers: c.mult.fallback ? null : { nal: c.mult.nal, unnal: c.mult.unnal },
      characteristic: r.characteristic.trim(), skipCalculator: r.skipCalc,
    };
  });
  // Что станет с товарами сделки — той же функцией, что проверяет сервер перед записью.
  const changes = d?.dealRows ? dealChanges(d.dealRows, sendRows.filter(r => r.name)) : [];
  const renamed = changes.filter(c => c.kind === 'replace' && c.renamed);
  const renamedKey = renamed.map(c => `${c.before?.name}→${c.after?.name}`).join('|');
  const [confirmReplace, setConfirmReplace] = useState(false);
  useEffect(() => { setConfirmReplace(false); }, [renamedKey]);
  if (renamed.length && !confirmReplace) problems.push('подтвердите замену строк сделки другими позициями («понимаю, заменить»)');

  const autoText = answerText({
    rows: sendRows.map(r => ({ name: r.name || '—', qty: r.qty, unit: r.unit, managerPrice: r.managerPrice, production: r.production || '—' })),
    logist: d?.sender.name ?? '', paymentForm: payForm, comment,
  });
  const text = textEdit ?? autoText;

  const send = async (force = false) => {
    if (sending || !d) return;
    setSending(true); setError(null); setRecentAt(null);
    const body: AnswerSendBody = { rows: sendRows, paymentForm: payForm, comment, text: textEdit != null ? textEdit : null, region, force, confirmReplace };
    try {
      const r = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
      if (!r) throw new Error('Нет связи с сервером. Не повторяйте вслепую: сначала проверьте задачу — ответ мог уйти.');
      const j = await r.json().catch(() => ({})) as AnswerSendResponse & { error?: string; recentAt?: string };
      if (!r.ok) {
        if (r.status === 409 && j.recentAt) { setRecentAt(j.recentAt); return; }
        throw new Error(j.error || `Ошибка ${r.status}`);
      }
      setResult(j);
      if (!j.dryRun) refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };

  const close = () => { if (!sending) onClose(); };
  const canSend = !!d?.sendEnabled && !problems.length && !sending && !result;

  return (
    <Modal open={open} onOpenChange={o => { if (!o) close(); }} title="Ответить на запрос" desktopWidth="sm:max-w-[min(1240px,96vw)]">
      <div className="flex min-w-0 flex-col gap-3 text-[13px]">
        {opened.isLoading && <p className="text-[var(--color-text-muted)]">Читаю задачу, сделку и товары из Битрикса…</p>}
        {opened.error && <p role="alert" className="text-[var(--color-negative)]">{opened.error.message}</p>}
        {d && (
          <>
            <Head d={d} payForm={payForm} setPayForm={setPayForm} region={region} setRegion={setRegion} />
            {result ? <Result r={result} /> : (
              <>
                <RowsTable taskId={taskId} rows={rows} calc={calc} set={set} payForm={payForm}
                  productions={productions.data?.items ?? []} units={units.data?.items ?? []}
                  dictError={productions.error?.message ?? units.error?.message ?? margins.error?.message ?? null}
                  suppliers={suppliers.data ?? null} onPick={pickNomenclature} onBase={fromBase} filledKeys={new Set(filled.map(r => r.key))}
                  onRemove={key => setRows(rs => rs.filter(r => r.key !== key))} />
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <button type="button" className={secondaryBtn} onClick={() => setRows(rs => [...rs, emptyRow()])}><Plus size={15} aria-hidden /> Строка</button>
                  {hint && <span className="min-w-0 flex-1 text-[12px] text-[var(--color-warning)]">{hint}</span>}
                </div>
                <label className="flex min-w-0 flex-col gap-1">
                  <span className="text-[12px] text-[var(--color-text-muted)]">Доп. информация (в текст ответа; пусто — «Нет»)</span>
                  <textarea value={comment} onChange={e => setComment(e.target.value)} rows={2} className={`${INPUT} min-h-16 py-2`} placeholder="Срок поставки, условия, наличие…" />
                </label>
                <DealRowsPreview d={d} rows={sendRows} changes={changes} confirm={confirmReplace} setConfirm={setConfirmReplace} />
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <span className="text-[12px] text-[var(--color-text-muted)]">Текст ответа — уйдёт в задачу, в сделку и в дело менеджеру{textEdit != null ? ' (правлен вручную)' : ''}</span>
                    {textEdit != null && <button type="button" onClick={() => setTextEdit(null)} className="min-h-11 rounded px-2 text-[12.5px] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)] sm:min-h-8">Собрать заново</button>}
                  </div>
                  <textarea value={text} onChange={e => setTextEdit(e.target.value)} rows={8} aria-label="Текст ответа" className={`${INPUT} min-h-40 py-2 font-mono text-[13px] sm:text-[12.5px]`} />
                  {textEdit != null && <p className="text-[11.5px] text-[var(--color-warning)]">Текст правлен вручную: строки таблицы его больше не меняют. Проверьте цены в тексте.</p>}
                </div>
              </>
            )}
            {recentAt && (
              <div role="alert" className="flex min-w-0 flex-col gap-2 rounded-lg border border-[var(--color-warning)] px-3 py-2">
                <span>По этой задаче уже отправлен ответ из Монолитики — {fmtDT(recentAt)}. Повтор добавит ещё одни комментарии, дело и строки в базу ответов.</span>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={primaryBtn} disabled={sending} onClick={() => void send(true)}>Отправить ещё раз</button>
                  <button type="button" className={secondaryBtn} onClick={() => setRecentAt(null)}>Не отправлять</button>
                </div>
              </div>
            )}
            {error && <p role="alert" className="rounded-lg border border-[var(--color-negative)] bg-[var(--color-negative-soft)] px-3 py-2 text-[var(--color-negative)]">{error}</p>}
            {!result && filled.length > 0 && filled.length < rows.length && (
              <p className="text-[12px] text-[var(--color-text-muted)]">Пустые строки ({rows.length - filled.length}) в ответ не попадут — их позиции останутся в сделке как были.</p>
            )}
            {!result && !recentAt && problems.length > 0 && d.sendEnabled && (
              <p className="text-[12px] text-[var(--color-text-muted)]">Чтобы отправить: {problems.slice(0, 3).join('; ')}{problems.length > 3 ? '…' : ''}</p>
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" onClick={close} disabled={sending} className={secondaryBtn}>{result ? 'Закрыть' : 'Отмена'}</button>
              {!result && (
                <button type="button" onClick={() => void send(false)} disabled={!canSend} className={primaryBtn}
                  title={d.sendBlockedReason ?? undefined}>
                  {sending ? 'Отправляю…' : d.dryRun ? 'Проверить отправку' : 'Отправить ответ'}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

// ── шапка ───────────────────────────────────────────────────────────────────

function Head({ d, payForm, setPayForm, region, setRegion }: {
  d: AnswerOpenResponse; payForm: PayForm; setPayForm: (p: PayForm) => void; region: string; setRegion: (r: string) => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5">
        <a href={d.dealUrl} target="_blank" rel="noreferrer" className="text-[var(--color-accent)] hover:underline">Сделка № {d.dealId} ↗</a>
        <span>Менеджер: <b className="font-medium">{d.creator?.name ?? '—'}</b></span>
        <span className="flex items-center gap-1.5">Форма оплаты: <Toggle value={payForm} onChange={setPayForm} label="Форма оплаты" /></span>
        <span className="flex min-w-0 items-center gap-1.5">Регион:
          <SearchSelect ariaLabel="Регион" value={region} onChange={setRegion} placeholder="выберите" className="min-h-11 w-28 sm:min-h-9"
            options={['СПБ', 'МСК', 'КРД'].map(r => ({ value: r, label: r }))} />
          {d.regionSource === 'project' && <span className="text-[11.5px] text-[var(--color-text-muted)]" title="Сервис ответов не отдал регион логиста — взят регион проекта">по проекту</span>}
        </span>
      </div>
      {(d.competitorPrice || d.comment) && (
        <div className="flex min-w-0 flex-col gap-0.5 rounded-md bg-[var(--color-bg-hover)] px-3 py-1.5 text-[12.5px]">
          {d.competitorPrice && <span>Цена конкурентов: <b className="font-medium">{d.competitorPrice}</b></span>}
          {d.comment && <span className="whitespace-pre-wrap break-words">Комментарий менеджера: {d.comment}</span>}
        </div>
      )}
      {d.dryRun && (
        <Note tone="info">Режим проверки: в Битрикс и в базу ответов ничего не запишется — после «Проверить отправку» будет видно, что ушло бы.</Note>
      )}
      {!d.sendEnabled && <Note tone="warn">Отправить отсюда пока нельзя: {d.sendBlockedReason}. Цены посчитать можно.</Note>}
      {d.sender.note && d.sender.source !== 'none' && <Note tone="warn">{d.sender.note}</Note>}
      {d.sendEnabled && !d.asUser && d.sender.source === 'bitrix' && (
        <Note tone="warn">Нет вашего входа через Битрикс: комментарии уйдут от служебной учётки, с вашей подписью в тексте. Чтобы автором были вы — откройте Монолитику из левого меню Битрикса и вернитесь сюда.</Note>
      )}
      {d.lastAnsweredAt && <Note tone="info">Ответ из Монолитики по задаче уже отправлялся — {fmtDT(d.lastAnsweredAt)}.</Note>}
      {d.itemsSource === 'deal' && <Note tone="info">В описании задачи нет таблицы товаров — позиции взяты из товаров сделки.</Note>}
    </div>
  );
}

function Note({ tone, children }: { tone: 'info' | 'warn'; children: React.ReactNode }) {
  return (
    <p className={`flex min-w-0 items-start gap-2 rounded-lg border px-3 py-2 text-[12.5px] ${tone === 'warn' ? 'border-[var(--color-warning)]' : 'border-[var(--color-border)] text-[var(--color-text-secondary)]'}`}>
      {tone === 'warn' ? <AlertTriangle size={15} className="mt-px shrink-0 text-[var(--color-warning)]" aria-hidden /> : <Info size={15} className="mt-px shrink-0" aria-hidden />}
      <span className="min-w-0 flex-1 break-words">{children}</span>
    </p>
  );
}

function Toggle({ value, onChange, label }: { value: PayForm; onChange: (p: PayForm) => void; label: string }) {
  return (
    <span role="radiogroup" aria-label={label} className="inline-flex shrink-0 overflow-hidden rounded-lg border border-[var(--color-border)]">
      {(['Нал', 'Безнал'] as const).map(p => (
        <button key={p} type="button" role="radio" aria-checked={value === p} onClick={() => onChange(p)}
          className={`min-h-11 px-2.5 text-[12.5px] sm:min-h-8 ${value === p ? 'bg-[var(--color-accent)] font-semibold text-[var(--color-text-inverse)]' : 'hover:bg-[var(--color-bg-hover)]'}`}>{p}</button>
      ))}
    </span>
  );
}

// ── строки ──────────────────────────────────────────────────────────────────

type Calc = (r: Row) => { mult: ReturnType<typeof multipliersFor>; auto: number; price: number; manual: boolean };

function RowsTable({ taskId, rows, calc, set, payForm, productions, units, dictError, suppliers, onPick, onBase, onRemove, filledKeys }: {
  taskId: number; rows: Row[]; calc: Calc; set: (key: number, p: Partial<Row>) => void; payForm: PayForm;
  productions: AnswerProduction[]; units: string[]; dictError: string | null; suppliers: LogistSuppliersResponse | null;
  onPick: (key: number, n: AnswerNomenclature) => void; onBase: (key: number, supplier: string, inn: string | null, price: number | null, cash: boolean | null) => void;
  onRemove: (key: number) => void;
  /** Строки, которые уйдут в ответ, — у них незаполненные обязательные поля подсвечиваются красным. */
  filledKeys: Set<number>;
}) {
  const prodOptions = useMemo(() => productions.map(p => ({ value: p.production, label: p.production, hint: p.inn || null })), [productions]);
  const unitOptions = useMemo(() => units.map(u => ({ value: u, label: u })), [units]);
  const th = 'px-1.5 py-1 text-left text-[11.5px] font-medium text-[var(--color-text-muted)] whitespace-nowrap';
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {dictError && <p className="text-[12px] text-[var(--color-negative)]">Справочник сервиса ответов не загрузился: {dictError}</p>}
      <div className="scroll-x -mx-1 px-1">
        <table className="w-full min-w-[1120px] border-collapse text-[12.5px]">
          <thead>
            <tr className="border-b border-[var(--color-border)]">
              <th className={th}>Номенклатура</th><th className={th}>Поставщик</th><th className={th}>Ед.</th><th className={th}>Кол-во</th>
              <th className={th}>Закупка, ₽</th><th className={th}>Закупаем</th><th className={th}>Цена менеджера ({payForm})</th>
              <th className={th}>Характеристика</th><th className={th} title="Цена не попадёт в калькулятор">Не в калькул.</th><th className={th} aria-label="Убрать строку" />
            </tr>
          </thead>
          <tbody>
            {rows.map(r => {
              const c = calc(r);
              const lvl = payForm === 'Нал' ? c.mult.from.nal : c.mult.from.unnal;
              const pos = suppliers?.positions.find(p => r.sourceName && normName(p.name) === normName(r.sourceName));
              const req = filledKeys.has(r.key);
              const bad = (empty: boolean) => (req && empty ? BAD : '');
              return (
                <tr key={r.key} className="border-b border-[var(--color-border)] align-top last:border-0">
                  <td className="w-[26%] px-1.5 py-1.5">
                    {r.sourceName && <div className="mb-1 text-[11.5px] text-[var(--color-text-muted)]">в запросе: <span className="text-[var(--color-text)]">{r.sourceName}</span>{r.sourceQty ? ` · ${r.sourceQty}` : ''}{r.competitor ? <> · конкурент <b className="font-medium text-[var(--color-text)]">{rub(r.competitor)} ₽</b></> : null}</div>}
                    <NomenclaturePicker taskId={taskId} value={r.name} initial={r.sourceName ?? ''} onPick={n => onPick(r.key, n)} invalid={!!bad(!r.name)} />
                    {r.bitrixId && <div className="mt-0.5 text-[11px] text-[var(--color-text-muted)]">ID {r.bitrixId}{r.category ? ` · ${r.category}` : ''}</div>}
                    {r.check && !r.name && (
                      <div className="mt-1 flex min-w-0 flex-col gap-0.5 rounded border border-[var(--color-negative)] px-1.5 py-1 text-[11.5px]">
                        <span className="text-[var(--color-negative)]">Точной позиции в справочнике нет — выберите сами{r.check.length ? ' (похожие ниже: проверьте размеры и марку)' : ' через поиск'}.</span>
                        {r.check.slice(0, 5).map((a, i) => (
                          <button key={i} type="button" onClick={() => onPick(r.key, a)} className="min-h-11 text-left text-[var(--color-accent)] hover:underline sm:min-h-6">{a.name}</button>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="w-[17%] px-1.5 py-1.5">
                    <SearchSelect ariaLabel="Поставщик" searchable value={r.production} onChange={v => set(r.key, { production: v, supplierSearch: null })} placeholder="поставщик"
                      searchPlaceholder="Поиск поставщика" options={prodOptions} openWith={r.supplierSearch}
                      className={`min-h-11 w-full min-w-0 sm:min-h-9 ${bad(!r.production)}`} panelClassName="w-80 max-w-[calc(100vw-16px)]" />
                    {pos && (pos.purchases.length > 0 || pos.quotes.length > 0) && <FromBase pos={pos} onPick={(s, inn, p, cash) => onBase(r.key, s, inn, p, cash)} />}
                  </td>
                  <td className="w-[7%] px-1.5 py-1.5">
                    <SearchSelect ariaLabel="Единица" value={r.unit} onChange={v => set(r.key, { unit: v })} placeholder="ед." searchable
                      options={unitOptions} className={`min-h-11 w-full min-w-0 sm:min-h-9 ${bad(!r.unit)}`} />
                  </td>
                  <td className="w-[7%] px-1.5 py-1.5"><input aria-label="Количество" inputMode="decimal" value={r.qty} onChange={e => set(r.key, { qty: e.target.value })} className={INPUT} /></td>
                  <td className="w-[9%] px-1.5 py-1.5"><input aria-label="Закупочная цена" inputMode="decimal" value={r.purchase} onChange={e => set(r.key, { purchase: e.target.value })} className={`${INPUT} ${bad(!((num(r.purchase) ?? 0) > 0))}`} placeholder="0" /></td>
                  <td className="px-1.5 py-1.5"><Toggle value={r.purchaseType} onChange={p => set(r.key, { purchaseType: p })} label="Тип закупки" /></td>
                  <td className="w-[11%] px-1.5 py-1.5">
                    <input aria-label="Цена менеджера" inputMode="decimal" value={r.manual ?? (c.auto ? String(c.auto) : '')}
                      onChange={e => set(r.key, { manual: e.target.value })} className={`${INPUT} ${c.manual ? 'border-[var(--color-warning)]' : ''}`} />
                    <div className="mt-0.5 text-[11px] text-[var(--color-text-muted)]">
                      {c.manual
                        ? <button type="button" className="text-[var(--color-accent)] hover:underline" onClick={() => set(r.key, { manual: null })}>вернуть расчёт {c.auto ? rub(c.auto) : ''}</button>
                        : <>×{rub(Math.round((payForm === 'Нал' ? c.mult.nal : c.mult.unnal) * 10000) / 10000)} {lvl ? LEVEL_LABEL[lvl] : 'маржа не задана'}</>}
                    </div>
                  </td>
                  <td className="w-[12%] px-1.5 py-1.5"><input aria-label="Характеристика" value={r.characteristic} onChange={e => set(r.key, { characteristic: e.target.value })} className={INPUT} /></td>
                  <td className="px-1.5 py-1.5 text-center">
                    <input type="checkbox" aria-label="Не добавлять в калькулятор" checked={r.skipCalc} onChange={e => set(r.key, { skipCalc: e.target.checked })} className="tap-target h-4 w-4 accent-[var(--color-accent)]" />
                  </td>
                  <td className="px-1 py-1.5">
                    <button type="button" aria-label="Убрать строку" title="Убрать строку из ответа" onClick={() => onRemove(r.key)}
                      className="tap-target rounded p-1 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-negative)]"><Trash2 size={14} /></button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Поиск номенклатуры по справочнику сервиса ответов (через наш сервер). */
function NomenclaturePicker({ taskId, value, initial, onPick, invalid = false }: { taskId: number; value: string; initial: string; onPick: (n: AnswerNomenclature) => void; invalid?: boolean }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  useEffect(() => { const h = setTimeout(() => setDq(q.trim()), 300); return () => clearTimeout(h); }, [q]);
  const res = useQuery<{ items: AnswerNomenclature[] }, LogistV2Error>({
    queryKey: dictKey(taskId, `search:${dq}`), enabled: open && dq.length >= 2, staleTime: 60_000,
    queryFn: () => v2Fetch(`${V2}/task/${taskId}/answer/dict?${new URLSearchParams({ kind: 'search', query: dq })}`),
  });
  return (
    <Popover open={open} onOpenChange={o => { setOpen(o); if (o && !q) { setQ(initial); setDq(initial.trim()); } }} className="w-[420px] max-w-[calc(100vw-16px)] p-2"
      trigger={(
        <button type="button" className={`${INPUT} flex items-center gap-1.5 text-left ${value ? '' : 'text-[var(--color-text-muted)]'} ${invalid ? BAD : ''}`}>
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
              className="flex min-h-11 w-full min-w-0 flex-col items-start rounded px-2 py-1 text-left hover:bg-[var(--color-bg-hover)] sm:min-h-9">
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
      trigger={<button type="button" className="mt-1 inline-flex min-h-11 items-center gap-1 rounded px-1 text-[12px] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)] sm:min-h-7"><Database size={12} aria-hidden /> Из базы ({items.length})</button>}>
      <div className="flex max-h-80 min-w-0 flex-col overflow-y-auto">
        {items.map(x => (
          <button key={x.k} type="button" onClick={() => { onPick(x.supplier, x.inn, x.price, x.cash); setOpen(false); }}
            className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded px-2 py-1 text-left hover:bg-[var(--color-bg-hover)]">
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

// ── товары сделки: как станет ───────────────────────────────────────────────

function DealRowsPreview({ d, rows, changes, confirm, setConfirm }: {
  d: AnswerOpenResponse; rows: AnswerRowInput[]; changes: AnswerDealChange[]; confirm: boolean; setConfirm: (v: boolean) => void;
}) {
  const ready = rows.filter(r => r.name);
  const repl = changes.filter(c => c.kind === 'replace'), add = changes.filter(c => c.kind === 'add'), keep = changes.filter(c => c.kind === 'keep');
  const renamed = repl.filter(c => c.renamed);
  const after = (c: AnswerDealChange) => {
    const r = ready.find(x => x.name === c.after?.name);
    return r ? ` · ${r.qty ?? 1} ${r.unit} × ${rub(r.managerPrice)} ₽` : '';
  };
  return (
    <div className={`flex min-w-0 flex-col gap-1 rounded-md border px-3 py-2 text-[12.5px] ${renamed.length ? 'border-[var(--color-negative)]' : 'border-[var(--color-border)]'}`}>
      <span className="font-medium">Товары сделки после ответа</span>
      {d.dealRows == null ? (
        <span className="text-[var(--color-text-muted)]">Текущие не прочитались — при отправке перечитаем; не прочитаются — ничего не отправится.</span>
      ) : (
        <ul className="flex min-w-0 flex-col gap-0.5">
          {repl.map((c, i) => (
            <li key={`r${i}`} className={`min-w-0 break-words ${c.renamed ? 'text-[var(--color-negative)]' : ''}`}>
              <b className="font-medium">будет заменено</b> · {c.before?.name} → {c.renamed ? <b className="font-medium">{c.after?.name}</b> : c.after?.name}{after(c)}
            </li>
          ))}
          {add.map((c, i) => <li key={`a${i}`} className="min-w-0 break-words"><b className="font-medium text-[var(--color-positive)]">будет добавлено</b> · {c.after?.name}{after(c)}</li>)}
          {keep.map((c, i) => <li key={`k${i}`} className="min-w-0 break-words text-[var(--color-text-muted)]">останется · {c.before?.name}</li>)}
          {!changes.length && <li className="text-[var(--color-text-muted)]">ничего не изменится</li>}
        </ul>
      )}
      {renamed.length > 0 && (
        <label className="mt-1 flex min-h-11 min-w-0 items-start gap-2 text-[var(--color-negative)]">
          <input type="checkbox" checked={confirm} onChange={e => setConfirm(e.target.checked)} className="tap-target mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-negative)]" />
          <span className="min-w-0">Строк{renamed.length === 1 ? 'а' : 'и'} сделки ({renamed.length}) заменя{renamed.length === 1 ? 'е' : 'ю'}тся позицией с другим названием. Понимаю, заменить.</span>
        </label>
      )}
    </div>
  );
}

// ── итог отправки ───────────────────────────────────────────────────────────

const STEP_ICON: Record<AnswerStep['status'], React.ReactNode> = {
  ok: <CheckCircle2 size={15} className="text-[var(--color-positive)]" aria-hidden />,
  skipped: <CircleDashed size={15} className="text-[var(--color-text-muted)]" aria-hidden />,
  not_run: <CircleDashed size={15} className="text-[var(--color-text-muted)]" aria-hidden />,
  error: <XCircle size={15} className="text-[var(--color-negative)]" aria-hidden />,
  unsure: <AlertTriangle size={15} className="text-[var(--color-warning)]" aria-hidden />,
};
const STEP_STATUS: Record<AnswerStep['status'], string> = { ok: 'готово', skipped: 'пропущено', not_run: 'не выполнялось', error: 'ошибка', unsure: 'не дождались ответа' };

function Result({ r }: { r: AnswerSendResponse }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className={`font-medium ${r.ok ? 'text-[var(--color-positive)]' : 'text-[var(--color-negative)]'}`}>
        {r.dryRun ? 'Проверка: ничего не записано. Вот что ушло бы:' : r.ok ? 'Ответ отправлен.' : 'Ответ отправлен не полностью — шаги ниже. Сделанное не откатывается; повторять только после проверки задачи и сделки.'}
      </p>
      <ol className="flex min-w-0 flex-col gap-1">
        {r.steps.map(s => (
          <li key={s.key} className="flex min-w-0 items-start gap-2">
            <span className="mt-px shrink-0">{STEP_ICON[s.status]}</span>
            <span className="min-w-0 flex-1 break-words">{ANSWER_STEP_LABEL[s.key]} — {STEP_STATUS[s.status]}{s.detail ? `: ${s.detail}` : ''}</span>
          </li>
        ))}
      </ol>
      {r.viaWebhook && !r.dryRun && <p className="text-[12px] text-[var(--color-warning)]">Комментарии ушли от служебной учётки с вашей подписью в тексте.</p>}
      {r.calls && (
        <details className="min-w-0 rounded-md border border-[var(--color-border)]">
          <summary className="flex min-h-11 cursor-pointer list-none items-center px-3 text-[12.5px] [&::-webkit-details-marker]:hidden">Вызовы ({r.calls.length})</summary>
          <pre className="max-h-80 overflow-auto px-3 pb-2 text-[11.5px] whitespace-pre-wrap break-words">{JSON.stringify(r.calls, null, 2)}</pre>
        </details>
      )}
    </div>
  );
}
