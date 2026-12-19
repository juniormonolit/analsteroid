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
// Адаптивность: Modal (на телефоне bottom-sheet); строки — карточки уже xl, таблица на xl+ (AnswerRows.tsx);
// поля ≥16px на телефоне, без нативных select.
//
// Аудит UX 19.12 (раздел 3): черновик в sessionStorage по задаче + подтверждение закрытия изменённой формы; причины
// неактивной кнопки — все, по строкам, с переходом к полю; количество и ручная цена проверяются; пока маржа грузится,
// цена менеджера не считается по резервной матрице (упала маржа — резерв с подписью, как раньше).
import { TemplatesButton } from '@/components/templates/TemplatesPicker';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, CircleDashed, Info, Plus, RotateCcw, XCircle } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { SearchSelect } from '@/components/ui/SearchSelect';
import { primaryBtn, secondaryBtn } from '@/components/task-window/ActionBar';
import {
  ANSWER_STEP_LABEL, type AnswerCategory, type AnswerDealChange, type AnswerMargins, type AnswerNomenclature, type AnswerOpenResponse,
  type AnswerProduction, type AnswerRowInput, type AnswerSendBody, type AnswerSendResponse, type AnswerStep, type PayForm,
} from '../../engine/answer/contract';
import { managerPrice, multipliersFor } from '../../engine/answer/managerPrice';
import { answerText, rub } from '../../engine/answer/text';
import { matchProduction, normalizeUnit } from '../../engine/answer/match';
import { dealChanges } from '../../engine/answer/build';
import type { LogistSuppliersResponse } from '../../engine/suppliers/contract';
import { LogistV2Error, V2, qk, useRefreshLogist, v2Fetch } from './api';
import { fmtDT } from './format';
import { FOCUS, INPUT, RowsEditor, Toggle, answerKey, emptyRow, num, numInput, type Calc, type Field, type Row, type RowIssue } from './AnswerRows';

export { answerKey } from './AnswerRows';
const dictKey = answerKey;

// ── черновик (sessionStorage: живёт до закрытия вкладки, у каждой задачи свой) ──────────────────────────────
type DraftRow = Omit<Row, 'key' | 'supplierSearch'>;
interface Draft { v: 1; at: string; rows: DraftRow[]; payForm: PayForm; region: string; comment: string; textEdit: string | null }
const draftKey = (taskId: number) => `logist-answer-draft:${taskId}`;
const readDraft = (taskId: number): Draft | null => {
  try {
    const j = JSON.parse(sessionStorage.getItem(draftKey(taskId)) ?? 'null') as Draft | null;
    return j && j.v === 1 && Array.isArray(j.rows) ? j : null;
  } catch { return null; }
};
const writeDraft = (taskId: number, d: Draft | null) => {
  try { if (d) sessionStorage.setItem(draftKey(taskId), JSON.stringify(d)); else sessionStorage.removeItem(draftKey(taskId)); } catch { /* приватный режим/iframe — без черновика */ }
};
const stripRow = ({ key: _k, supplierSearch: _s, ...r }: Row): DraftRow => r;
/** Отпечаток состояния формы: сравниваем с только что открытой — изменена ли. */
const snapshot = (rows: Row[], payForm: PayForm, region: string, comment: string, textEdit: string | null) =>
  JSON.stringify({ rows: rows.map(stripRow), payForm, region, comment, textEdit });

const FIELD_ORDER: Field[] = ['name', 'production', 'unit', 'qty', 'purchase', 'manual'];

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
  /** Отпечаток формы сразу после открытия (null — ещё не собрана). */
  const [initialSnap, setInitialSnap] = useState<string | null>(null);
  /** Форма восстановлена из черновика — когда он сохранён. */
  const [restoredAt, setRestoredAt] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const formRef = useRef<HTMLDivElement>(null);

  const freshRows = (o: AnswerOpenResponse): Row[] => (o.items.length
    ? o.items.map(i => {
      const s = i.suggestion;
      return emptyRow({
        sourceName: i.name, competitor: i.competitorPrice ?? null, sourceQty: i.qty != null ? `${rub(i.qty)}${i.unit ? ` ${i.unit}` : ''}` : null,
        qty: i.qty != null ? numInput(i.qty) : '', unit: i.unitSuggested ?? '',
        ...(s ? { name: s.nomenclature.name, bitrixId: s.nomenclature.bitrix_id, category: s.category, calculator: s.calculator }
          : { check: i.candidates?.length ? i.candidates : [] }),
      });
    })
    : [emptyRow()]);

  /** Собрать форму из ответа сервера; useDraft — поверх положить черновик этой задачи, если он есть. */
  const load = (o: AnswerOpenResponse, useDraft: boolean) => {
    const fresh = freshRows(o);
    const region0 = o.region ?? '';
    setInitialSnap(snapshot(fresh, o.paymentForm, region0, '', null));
    const draft = useDraft ? readDraft(taskId) : null;
    if (draft) {
      setRows(draft.rows.map(r => emptyRow({ ...r })));
      setPayForm(draft.payForm); setRegion(draft.region); setComment(draft.comment); setTextEdit(draft.textEdit); setRestoredAt(draft.at);
    } else {
      setRows(fresh); setPayForm(o.paymentForm); setRegion(region0); setComment(''); setTextEdit(null); setRestoredAt(null);
    }
    setResult(null); setError(null); setRecentAt(null);
  };

  // Новое открытие — свежая форма из ответа сервера (или черновик, если форму закрыли, не отправив).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (d) load(d, true); }, [d]);

  const dirty = initialSnap != null && snapshot(rows, payForm, region, comment, textEdit) !== initialSnap;

  // Черновик пишется на каждое изменение; форма вернулась к исходной — черновик не нужен.
  useEffect(() => {
    if (initialSnap == null || result) return;
    writeDraft(taskId, dirty ? { v: 1, at: new Date().toISOString(), rows: rows.map(stripRow), payForm, region, comment, textEdit } : null);
  }, [taskId, initialSnap, result, dirty, rows, payForm, region, comment, textEdit]);

  // Маржа ещё не пришла (и не упала) — цену менеджера не считаем, иначе она «прыгнет» с резервной матрицы (п. 3.7).
  const marginsPending = margins.isPending;
  const m = margins.data?.margins ?? null;
  const calc: Calc = (r: Row) => {
    const mult = multipliersFor(m, { production: r.production || null, category: r.category, calculator: r.calculator, region: region || null, purchaseType: r.purchaseType });
    const p = num(r.purchase) ?? 0;
    const auto = marginsPending ? 0 : managerPrice(p, mult, payForm);
    const manual = r.manual != null ? num(r.manual) : null;
    return { mult, auto, price: manual ?? auto, manual: manual != null, pending: marginsPending };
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
    const mp = matchProduction(supplier, inn, productions.data?.items ?? []);
    set(key, {
      ...(mp.production
        ? { production: mp.production, supplierSearch: null, supplierHint: null }
        : { production: '', supplierSearch: { query: mp.query, key: Date.now() }, supplierHint: `«${supplier}» в справочнике поставщиков однозначно не нашёлся — цена подставлена, выберите поставщика из списка.` }),
      ...(price != null ? { purchase: numInput(price) } : {}), ...(cash != null ? { purchaseType: cash ? 'Нал' : 'Безнал' } : {}), manual: null,
    });
  };

  // Позиция запроса без выбранной номенклатуры НЕ пропускается молча: выберите её или уберите строку корзиной.
  const filled = rows.filter(r => r.sourceName || r.name || r.production || r.purchase);
  const issues = new Map<number, RowIssue[]>();
  filled.forEach(r => {
    const list: RowIssue[] = [];
    if (!r.name) list.push({ field: 'name', text: r.sourceName ? `точной «${r.sourceName}» в справочнике нет — выберите номенклатуру сами или уберите строку` : 'выберите номенклатуру' });
    if (!r.production) list.push({ field: 'production', text: 'выберите поставщика' });
    if (!r.unit) list.push({ field: 'unit', text: 'выберите единицу' });
    const q = num(r.qty);
    if (!r.qty.trim()) list.push({ field: 'qty', text: 'укажите количество' });
    else if (q == null || !(q > 0)) list.push({ field: 'qty', text: `количество «${r.qty.trim()}» — нужно число больше 0` });
    const purchaseOk = (num(r.purchase) ?? 0) > 0;
    if (!purchaseOk) list.push({ field: 'purchase', text: 'закупочная цена — больше 0' });
    if (r.manual != null) {
      const mv = num(r.manual);
      if (!r.manual.trim()) list.push({ field: 'manual', text: 'цена менеджера пустая — введите её или верните расчёт' });
      else if (mv == null || !(mv > 0)) list.push({ field: 'manual', text: `цена менеджера «${r.manual.trim()}» — нужно число больше 0` });
    } else if (purchaseOk && !marginsPending && !(calc(r).price > 0)) list.push({ field: 'manual', text: 'нет цены менеджера' });
    list.sort((a, b) => FIELD_ORDER.indexOf(a.field) - FIELD_ORDER.indexOf(b.field));
    if (list.length) issues.set(r.key, list);
  });
  const groups = rows.flatMap((r, i) => {
    const list = issues.get(r.key);
    if (!list) return [];
    const nm = r.name || r.sourceName;
    return [{ title: `Позиция ${i + 1}${nm ? ` · ${nm.length > 40 ? `${nm.slice(0, 40)}…` : nm}` : ''}`, items: list.map(x => ({ af: `${r.key}:${x.field}`, text: x.text })) }];
  });
  const common: { af: string | null; text: string }[] = [];
  if (!filled.length) common.push({ af: null, text: 'Заполните хотя бы одну строку' });
  if (!/^(СПБ|МСК|КРД)$/.test(region)) common.push({ af: 'region', text: 'Выберите регион' });
  if (common.length) groups.unshift({ title: 'Общее', items: common.map(c => ({ af: c.af ?? '', text: c.text })) });
  const leftCount = groups.reduce((s, g) => s + g.items.length, 0);
  const blocked = leftCount > 0 || marginsPending;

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

  // Предпросмотр: вместо прочерков — что именно не выбрано (сервер собирает текст сам, если его не правили).
  const autoText = answerText({
    rows: sendRows.map(r => ({ name: r.name || '(номенклатура не выбрана)', qty: r.qty, unit: r.unit, managerPrice: r.managerPrice, production: r.production || '(поставщик не выбран)' })),
    logist: d?.sender.name ?? '', paymentForm: payForm, comment,
  });
  const text = textEdit ?? autoText;

  /** Прокрутить к полю и поставить в него фокус (берётся видимый вид — таблица или карточка). */
  const focusField = (af: string) => {
    if (!af) return;
    const all = formRef.current?.querySelectorAll<HTMLElement>(`[data-af="${af}"]`);
    const el = all && [...all].find(e => e.getClientRects().length > 0);
    if (!el) return;
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
    const target = el.matches('input,button,textarea') ? el : el.querySelector<HTMLElement>('input,button,textarea');
    target?.focus({ preventScroll: true });
  };
  const firstAf = groups.flatMap(g => g.items).find(x => x.af)?.af ?? '';

  const send = async (force = false) => {
    if (sending || !d) return;
    setSending(true); setError(null); setRecentAt(null);
    const body: AnswerSendBody = { rows: sendRows, paymentForm: payForm, comment, text: textEdit != null ? textEdit : null, region, force };
    try {
      const r = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
      if (!r) throw new Error('Нет связи с сервером. Не повторяйте вслепую: сначала проверьте задачу — ответ мог уйти.');
      const j = await r.json().catch(() => ({})) as AnswerSendResponse & { error?: string; recentAt?: string };
      if (!r.ok) {
        if (r.status === 409 && j.recentAt) { setRecentAt(j.recentAt); return; }
        throw new Error(j.error || `Ошибка ${r.status}`);
      }
      setResult(j);
      // Ответ ушёл (даже частично) — черновик больше не нужен; после проверки (dry-run) он остаётся для настоящей отправки.
      if (!j.dryRun) { writeDraft(taskId, null); refresh(); }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };

  // Закрытие (Esc, подложка, крестик, «Отмена»): изменённая и не отправленная форма — сначала спросить.
  const close = () => {
    if (sending) return;
    if (result || !dirty) { onClose(); return; }
    setConfirmClose(true);
  };
  const discardAndClose = () => { writeDraft(taskId, null); setConfirmClose(false); onClose(); };
  const canPress = !!d?.sendEnabled && !sending && !result;
  const canSend = canPress && !blocked;
  const dictLoading = { productions: productions.isPending, units: units.isPending };
  const loadingDicts = [productions.isPending && 'поставщики', units.isPending && 'единицы', marginsPending && 'маржа'].filter(Boolean) as string[];
  const dictFailed = [productions, units, margins].filter(q => q.error);

  return (
    <Modal open={open} onOpenChange={o => { if (!o) close(); }} title="Ответить на запрос" desktopWidth="sm:max-w-[min(1240px,96vw)]">
      <div ref={formRef} className="flex min-w-0 flex-col gap-3 text-[13px]">
        {opened.isLoading && <p className="text-[var(--color-text-muted)]">Читаю задачу, сделку и товары из Битрикса…</p>}
        {opened.error && (
          <div role="alert" className="flex min-w-0 flex-col gap-2 rounded-lg border border-[var(--color-negative)] px-3 py-2">
            <span className="break-words text-[var(--color-negative)]">Форма не открылась: {opened.error.message}</span>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={secondaryBtn} disabled={opened.isFetching} onClick={() => void opened.refetch()}>
                <RotateCcw size={14} aria-hidden /> {opened.isFetching ? 'Пробую…' : 'Повторить'}
              </button>
              <button type="button" className={secondaryBtn} onClick={onClose}>Закрыть</button>
            </div>
          </div>
        )}
        {d && (
          <>
            <Head d={d} payForm={payForm} setPayForm={setPayForm} region={region} setRegion={setRegion} />
            {restoredAt && !result && (
              <Note tone="info">
                <span className="flex min-w-0 flex-wrap items-center gap-x-2">
                  <span>Восстановлен черновик — форму закрыли, не отправив ({fmtDT(restoredAt)}).</span>
                  <button type="button" className={`min-h-11 rounded px-1 text-[var(--color-accent)] hover:underline sm:min-h-7 ${FOCUS}`}
                    onClick={() => { writeDraft(taskId, null); load(d, false); }}>Начать заново</button>
                </span>
              </Note>
            )}
            {result ? <Result r={result} /> : (
              <>
                {loadingDicts.length > 0 && (
                  <p className="flex min-w-0 items-center gap-2 text-[12.5px] text-[var(--color-text-secondary)]" aria-live="polite">
                    <CircleDashed size={14} className="shrink-0 animate-spin" aria-hidden />
                    Загружаю справочники: {loadingDicts.join(', ')}…{marginsPending ? ' Цена менеджера посчитается после загрузки маржи.' : ''}
                  </p>
                )}
                {dictFailed.length > 0 && (
                  <div role="alert" className="flex min-w-0 flex-wrap items-center gap-2 text-[12.5px] text-[var(--color-negative)]">
                    <span className="min-w-0 break-words">Справочник сервиса ответов не загрузился: {dictFailed[0].error?.message}{margins.error ? ' Цена менеджера — по резервной матрице.' : ''}</span>
                    <button type="button" className={`min-h-11 rounded px-2 text-[var(--color-accent)] hover:underline sm:min-h-7 ${FOCUS}`}
                      onClick={() => dictFailed.forEach(q => void q.refetch())}>Повторить</button>
                  </div>
                )}
                <RowsEditor taskId={taskId} rows={rows} calc={calc} set={set} payForm={payForm}
                  productions={productions.data?.items ?? []} units={units.data?.items ?? []} dictLoading={dictLoading}
                  suppliers={suppliers.data ?? null} onPick={pickNomenclature} onBase={fromBase} issues={issues}
                  onRemove={key => setRows(rs => rs.filter(r => r.key !== key))} />
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <button type="button" className={secondaryBtn} onClick={() => setRows(rs => [...rs, emptyRow()])}><Plus size={15} aria-hidden /> Строка</button>
                </div>
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <label htmlFor={`answer-comment-${taskId}`} className="text-[12px] text-[var(--color-text-muted)]">Комментарий к ответу (необязательно; пусто — «Нет»)</label>
                    <TemplatesButton onInsert={t => setComment((comment.trim() ? `${comment.trimEnd()}\n${t}` : t))} />
                  </div>
                  <textarea id={`answer-comment-${taskId}`} value={comment} onChange={e => setComment(e.target.value)} rows={2} className={`${INPUT} min-h-16 py-2`} placeholder="Срок поставки, условия, наличие…" />
                </div>
                <DealRowsPreview d={d} rows={sendRows} changes={changes} />
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <span className="text-[12px] text-[var(--color-text-muted)]">Текст ответа — уйдёт в задачу, в сделку и в дело менеджеру{textEdit != null ? ' (правлен вручную)' : ''}</span>
                    {textEdit != null && <button type="button" onClick={() => setTextEdit(null)} className={`min-h-11 rounded px-2 text-[12.5px] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)] sm:min-h-8 ${FOCUS}`}>Собрать заново</button>}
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
            {!result && !recentAt && leftCount > 0 && d.sendEnabled && (
              <Problems groups={groups} left={leftCount} onGo={focusField} />
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
              <button type="button" onClick={close} disabled={sending} className={secondaryBtn}>{result ? 'Закрыть' : 'Отмена'}</button>
              {!result && (
                // Причины — заполнить поля: кнопка не disabled, а ведёт к первому незаполненному (aria-disabled для читалок).
                <button type="button" aria-disabled={!canSend || undefined}
                  onClick={() => { if (canSend) void send(false); else if (canPress && firstAf) focusField(firstAf); }}
                  disabled={!canPress} className={`${primaryBtn} ${canSend ? '' : 'opacity-50'}`}
                  title={d.sendBlockedReason ?? (leftCount ? `Осталось заполнить: ${leftCount} — нажмите, чтобы перейти к первому полю` : marginsPending ? 'Жду справочник маржи' : undefined)}>
                  {sending ? 'Отправляю…' : d.dryRun ? 'Проверить отправку' : 'Отправить ответ'}
                </button>
              )}
            </div>
          </>
        )}
      </div>
      <Modal open={confirmClose} onOpenChange={o => { if (!o) setConfirmClose(false); }} title="Закрыть без отправки?" desktopWidth="sm:max-w-md">
        <p className="text-sm text-[var(--color-text)]">
          Ответ не отправлен. «Закрыть» — введённое останется черновиком в этой вкладке браузера и вернётся, когда снова откроете
          форму по этой задаче. «Удалить черновик» — введённое пропадёт.
        </p>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={() => setConfirmClose(false)} className={`min-h-11 rounded-lg px-4 text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)] ${FOCUS}`}>Вернуться</button>
          <button type="button" onClick={discardAndClose} className={`min-h-11 rounded-lg px-4 text-sm font-medium text-[var(--color-negative)] hover:underline ${FOCUS}`}>Удалить черновик</button>
          <button type="button" autoFocus onClick={() => { setConfirmClose(false); onClose(); }} className={primaryBtn}>Закрыть</button>
        </div>
      </Modal>
    </Modal>
  );
}

/** Что мешает отправить: все причины, по строкам, каждая ведёт к своему полю (аудит п. 3.3). */
function Problems({ groups, left, onGo }: { groups: { title: string; items: { af: string; text: string }[] }[]; left: number; onGo: (af: string) => void }) {
  const first = groups.flatMap(g => g.items).find(x => x.af)?.af ?? '';
  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-[var(--color-warning)] px-3 py-2 text-[13px]" aria-live="polite">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-semibold"><AlertTriangle size={15} className="shrink-0 text-[var(--color-warning)]" aria-hidden />Осталось заполнить: {left}</span>
        {first && <button type="button" onClick={() => onGo(first)} className={`min-h-11 rounded px-2 text-[12.5px] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)] sm:min-h-8 ${FOCUS}`}>К первому полю ↓</button>}
      </div>
      <ul className="flex min-w-0 flex-col gap-1">
        {groups.map(g => (
          <li key={g.title} className="min-w-0">
            <span className="text-[12.5px] font-medium">{g.title}</span>
            <ul className="flex min-w-0 flex-col">
              {g.items.map((x, i) => (
                <li key={i} className="flex min-w-0 items-start gap-1">
                  <span aria-hidden className="mt-[5px] shrink-0 text-[var(--color-warning)]">•</span>
                  {x.af
                    ? <button type="button" onClick={() => onGo(x.af)} className={`min-h-8 min-w-0 rounded px-1 py-1 text-left text-[12.5px] text-[var(--color-text)] underline decoration-[var(--color-warning)] decoration-dotted underline-offset-2 hover:bg-[var(--color-bg-hover)] ${FOCUS}`}>{x.text}</button>
                    : <span className="px-1 py-1 text-[12.5px]">{x.text}</span>}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── шапка ───────────────────────────────────────────────────────────────────

function Head({ d, payForm, setPayForm, region, setRegion }: {
  d: AnswerOpenResponse; payForm: PayForm; setPayForm: (p: PayForm) => void; region: string; setRegion: (r: string) => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5">
        <a href={d.dealUrl} target="_blank" rel="noreferrer" className={`rounded text-[var(--color-accent)] hover:underline ${FOCUS}`}>Сделка № {d.dealId} ↗</a>
        <span>Менеджер: <b className="font-medium">{d.creator?.name ?? '—'}</b></span>
        <span className="flex items-center gap-1.5">Клиент платит: <Toggle value={payForm} onChange={setPayForm} label="Как платит клиент" /></span>
        <span className="flex min-w-0 items-center gap-1.5">Регион:
          <span data-af="region">
            <SearchSelect ariaLabel="Регион" value={region} onChange={setRegion} placeholder="выберите" className={`min-h-11 w-28 sm:min-h-9 ${FOCUS} ${/^(СПБ|МСК|КРД)$/.test(region) ? '' : '!border-[var(--color-negative)]'}`}
              options={['СПБ', 'МСК', 'КРД'].map(r => ({ value: r, label: r }))} />
          </span>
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
    <div className={`flex min-w-0 items-start gap-2 rounded-lg border px-3 py-2 text-[12.5px] ${tone === 'warn' ? 'border-[var(--color-warning)]' : 'border-[var(--color-border)] text-[var(--color-text-secondary)]'}`}>
      {tone === 'warn' ? <AlertTriangle size={15} className="mt-px shrink-0 text-[var(--color-warning)]" aria-hidden /> : <Info size={15} className="mt-px shrink-0" aria-hidden />}
      <div className="min-w-0 flex-1 break-words">{children}</div>
    </div>
  );
}


// ── товары сделки: как станет ───────────────────────────────────────────────

function DealRowsPreview({ d, rows, changes }: { d: AnswerOpenResponse; rows: AnswerRowInput[]; changes: AnswerDealChange[] }) {
  const ready = rows.filter(r => r.name);
  const priced = changes.filter(c => c.kind === 'price'), add = changes.filter(c => c.kind === 'add'), keep = changes.filter(c => c.kind === 'keep');
  const row = (c: AnswerDealChange) => ready.find(x => x.name === c.after?.name);
  const after = (c: AnswerDealChange) => { const r = row(c); return r ? ` · ${r.qty != null ? `${rub(r.qty)} ${r.unit}` : 'кол-во не указано'} × ${rub(r.managerPrice)} ₽` : ''; };
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-md border border-[var(--color-border)] px-3 py-2 text-[12.5px]">
      <span className="font-medium">Товары сделки после ответа <span className="font-normal text-[var(--color-text-muted)]">— товары не меняются, только цена</span></span>
      {d.dealRows == null ? (
        <span className="text-[var(--color-text-muted)]">Текущие не прочитались — при отправке перечитаем; не прочитаются — ничего не отправится.</span>
      ) : (
        <ul className="flex min-w-0 flex-col gap-0.5">
          {priced.map((c, i) => {
            const r = row(c);
            return (
              <li key={`p${i}`} className="min-w-0 break-words">
                <b className="font-medium">цена обновится</b> · {c.before?.name}{r ? ` → ${rub(r.managerPrice)} ₽` : ''}
              </li>
            );
          })}
          {add.map((c, i) => <li key={`a${i}`} className="min-w-0 break-words"><b className="font-medium text-[var(--color-positive)]">будет добавлено</b> · {c.after?.name}{after(c)}</li>)}
          {keep.map((c, i) => <li key={`k${i}`} className="min-w-0 break-words text-[var(--color-text-muted)]">останется · {c.before?.name}</li>)}
          {!changes.length && <li className="text-[var(--color-text-muted)]">ничего не изменится</li>}
        </ul>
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
      {/* Сырые вызовы — только в режиме проверки (сервер и отдаёт их только там): обычному логисту это отладочный шум. */}
      {r.dryRun && r.calls && (
        <details className="min-w-0 rounded-md border border-[var(--color-border)]">
          <summary className="flex min-h-11 cursor-pointer list-none items-center px-3 text-[12.5px] [&::-webkit-details-marker]:hidden">Вызовы ({r.calls.length})</summary>
          <pre className="max-h-80 overflow-auto px-3 pb-2 text-[11.5px] whitespace-pre-wrap break-words">{JSON.stringify(r.calls, null, 2)}</pre>
        </details>
      )}
    </div>
  );
}
