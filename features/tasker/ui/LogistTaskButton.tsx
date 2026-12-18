'use client';
// «Задача руководителю логистики» (собрание 17.12, Осипов и Коваленко) — кнопка и короткая форма в окне задачи БЧ и
// повторки вместо «Запроса логисту»: задача логисту по сделке уходит в Задачник (POST /api/tasker/logist-task), там
// видно, что сделано. Сверху — логист (обязателен; руководители логистики первыми), затем «что сделать», позиции
// (галочки сняты — отмечают сами), адрес, оплата Нал/Безнал, срок (по умолчанию конец следующего рабочего дня).
// Шапка и позиции — та же выгрузка сделки, что у старой формы (GET /api/logist-requests/deal/:id, только чтение).
import { TemplatesButton } from '@/components/templates/TemplatesPicker';
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Truck } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { SearchSelect } from '@/components/ui/SearchSelect';
import type { DealSnapshotResponse, LogistsResponse } from '@/features/logist-kanban/engine/requests/contract';
import { mockSnapshot } from '@/features/logist-kanban/form/mock';
import {
  nextWorkdayYmd, PAYMENT_LABEL,
  type LogistTaskBoard, type LogistTaskItem, type LogistTaskPayment, type LogistTaskResponse,
} from '../logistTask';

const input = 'w-full min-w-0 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-2.5 py-2 text-[16px] sm:text-sm outline-none focus:border-[var(--color-accent)]';
const labelCls = 'mb-1 block text-[12px] font-medium text-[var(--color-text-secondary)]';
const btn = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-md px-4 text-sm font-medium disabled:opacity-50';
const ROLE_HINT = { head: 'руководитель логистики', lead: 'руководитель логистов', logist: 'логист' } as const;

const MOCK_LOGISTS: LogistsResponse = { logists: [
  { bitrixId: '1999', name: 'Балацырь (мок)', role: 'head', inQueue: false },
  { bitrixId: '2001', name: 'Тимошенко (мок)', role: 'head', inQueue: false },
  { bitrixId: '2125', name: 'Ирина Старшова', role: 'lead', inQueue: false },
  { bitrixId: '2062', name: 'Ольга Логинова', role: 'logist', inQueue: false },
  { bitrixId: '2069', name: 'Сергей Доставкин', role: 'logist', inQueue: false },
] };

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  const j = await r.json().catch(() => ({}));
  // Нет текста ошибки в ответе — ответил не сервер приложения, а прокси (502/504: сервер или Битрикс не успел, 17.12).
  if (!r.ok) throw new Error((j as { error?: string }).error ?? (r.status >= 500 ? `сервер не ответил (${r.status}) — обычно разовый сбой, повторите` : `ошибка ${r.status}`));
  return j as T;
}
const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(36).slice(2)}`);
const numOrNull = (v: string): number | null => {
  const t = v.replace(/\s/g, '').replace(',', '.');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const rub = (n: number | null | undefined) => (n == null ? '—' : `${Math.round(n).toLocaleString('ru-RU')} ₽`);

export interface LogistTaskButtonProps {
  board: LogistTaskBoard;
  sourceTaskId: number;
  dealId: number;
  className?: string;
  mock?: boolean;
  /** задача создана: bitrixTaskId — окно открывает её вкладку */
  onDone?: (r: LogistTaskResponse) => void;
}

/** Подпись: на телефоне короче («Задача логистике»), чтобы влезала в полосу вкладок. */
export function LogistTaskButton(p: LogistTaskButtonProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} title="Поставить задачу логисту по этой сделке в Задачник"
        className={p.className ?? 'inline-flex min-h-11 items-center gap-1.5 rounded-md border border-[var(--color-border)] px-3 text-[12.5px] font-medium hover:bg-[var(--color-bg-hover)] sm:min-h-8'}>
        <Truck size={13} aria-hidden className="shrink-0" />
        <span className="sm:hidden">Задача логистике</span>
        <span className="hidden sm:inline">Задача руководителю логистики</span>
      </button>
      <Modal open={open} onOpenChange={setOpen} title="Задача руководителю логистики" desktopWidth="sm:max-w-2xl sm:w-[94vw]">
        {open && <LogistTaskForm {...p} close={() => setOpen(false)} />}
      </Modal>
    </>
  );
}

interface Row extends LogistTaskItem { key: string; on: boolean }

function LogistTaskForm(p: LogistTaskButtonProps & { close: () => void }) {
  const mock = !!p.mock;
  const logists = useQuery<LogistsResponse>({
    queryKey: ['logist-pickable', 'heads', mock],
    queryFn: () => (mock ? Promise.resolve(MOCK_LOGISTS) : getJson('/api/logist-kanban/logists?order=heads')), staleTime: 5 * 60_000,
  });
  const snap = useQuery<DealSnapshotResponse>({
    queryKey: ['logist-deal-snapshot', p.dealId, mock],
    queryFn: () => (mock ? Promise.resolve(mockSnapshot(p.dealId)) : getJson(`/api/logist-requests/deal/${p.dealId}`)), staleTime: 30_000,
    retry: 1, // разовый сбой Битрикса/прокси (502) — ещё одна попытка сама
  });
  if (snap.isLoading) return <p className="py-6 text-center text-sm text-[var(--color-text-muted)]">Читаю сделку и товары из Битрикса…</p>;
  return <Editor {...p} logists={logists.data?.logists ?? null} logistsLoading={logists.isLoading} logistsError={logists.error ? (logists.error as Error).message : null}
    snap={snap.data ?? null} snapError={snap.error ? (snap.error as Error).message : null}
    snapRetry={() => void snap.refetch()} snapRetrying={snap.isFetching} />;
}

function Editor(p: LogistTaskButtonProps & {
  close: () => void; logists: LogistsResponse['logists'] | null; logistsLoading: boolean; logistsError: string | null;
  snap: DealSnapshotResponse | null; snapError: string | null; snapRetry: () => void; snapRetrying: boolean;
}) {
  const [logistId, setLogistId] = useState('');
  const [comment, setComment] = useState('');
  const [address, setAddress] = useState(p.snap?.address ?? '');
  const [payment, setPayment] = useState<LogistTaskPayment | null>(null);
  const [deadline, setDeadline] = useState(() => nextWorkdayYmd());
  const [rows, setRows] = useState<Row[]>(() => (p.snap?.items ?? []).map((i, n) => ({
    key: `r${n}`, on: false, name: i.name, quantity: i.quantity ?? null, measure: i.measure ?? null, ourPrice: i.ourPrice ?? null, competitorPrice: null,
  })));
  const [clientKey] = useState(newKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<LogistTaskResponse | null>(null);

  const options = useMemo(() => (p.logists ?? []).map(x => ({ value: x.bitrixId, label: x.name, hint: ROLE_HINT[x.role] })), [p.logists]);
  const logistName = options.find(o => o.value === logistId)?.label ?? '';
  const setRow = (key: string, patch: Partial<Row>) => setRows(rs => rs.map(r => (r.key === key ? { ...r, ...patch } : r)));
  const problems: string[] = [];
  if (!logistId) problems.push('выберите логиста');
  if (!comment.trim()) problems.push('напишите, что сделать');
  if (!deadline) problems.push('укажите срок');

  async function submit() {
    setBusy(true); setError(null);
    const body = {
      board: p.board, sourceTaskId: p.sourceTaskId, dealId: p.dealId, logistBitrixId: logistId, comment, address: address.trim() || null, payment,
      items: rows.filter(r => r.on).map(({ key: _k, on: _o, ...i }) => { void _k; void _o; return i; }), deadline, clientKey,
    };
    try {
      let res: LogistTaskResponse;
      if (p.mock) {
        await new Promise(r => setTimeout(r, 300));
        res = { taskerTaskId: 7001, bitrixTaskId: 990002, duplicate: false, logistName, warning: null };
      } else {
        const r = await fetch('/api/tasker/logist-task', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error((j as { error?: string }).error ?? `Ошибка ${r.status}`);
        res = j as LogistTaskResponse;
      }
      setDone(res);
      p.onDone?.(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="flex min-w-0 flex-col gap-3 text-sm">
        <p className="rounded-md bg-[color-mix(in_srgb,var(--color-positive)_12%,transparent)] px-3 py-2 text-[var(--color-positive)]">
          Задача {done.duplicate ? 'уже была поставлена' : 'поставлена'}{done.logistName ? ` — ${done.logistName}` : ''}, она в Задачнике.
          {done.bitrixTaskId ? ` В Битриксе — задача #${done.bitrixTaskId}, открыта во вкладке окна: ответ логиста придёт в её чат. Закрываете её вы, когда примете ответ.` : ''}
        </p>
        {done.warning && <p className="rounded-md bg-[color-mix(in_srgb,var(--color-negative)_10%,transparent)] px-3 py-2 text-[var(--color-negative)]">{done.warning}</p>}
        <button type="button" onClick={p.close} className={`${btn} self-end border border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]`}>Готово</button>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div>
        <span className={labelCls}>Логист *</span>
        <SearchSelect options={options} value={logistId} onChange={setLogistId} searchable searchPlaceholder="Поиск логиста"
          placeholder={p.logistsLoading ? 'Загружаю…' : options.length ? 'Выберите логиста' : 'Логистов нет в оргструктуре'} className="w-full min-h-11" ariaLabel="Логист" />
        {p.logistsError && <p className="mt-1 text-[12px] text-[var(--color-negative)]">{p.logistsError}</p>}
      </div>

      {/* Оплата — сразу под логистом (владелец 17.12: «нал/безнал передвинь наверх»). */}
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="min-w-0">
          <span className={labelCls}>Оплата</span>
          <div className="flex h-11 min-w-0 overflow-hidden rounded-md border border-[var(--color-border)]" role="group" aria-label="Оплата">
            {(['cash', 'cashless'] as const).map((k, n) => (
              <button key={k} type="button" aria-pressed={payment === k} onClick={() => setPayment(x => (x === k ? null : k))}
                className={`h-full flex-1 px-3 text-[16px] sm:text-sm ${n ? 'border-l border-[var(--color-border)]' : ''} ${payment === k ? 'bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent)]' : 'bg-[var(--color-bg-surface)] hover:bg-[var(--color-bg-hover)]'}`}>
                {PAYMENT_LABEL[k]}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div>
        <label className={labelCls} htmlFor="lt-comment">Что сделать *</label>
        <TemplatesButton mock={!!p.mock} onInsert={t => setComment((comment.trim() ? `${comment.trimEnd()}\n${t}` : t))} />
        <textarea id="lt-comment" className={`${input} min-h-24`} value={comment} onChange={e => setComment(e.target.value)} maxLength={4000}
          placeholder="Например: позвони поставщику и узнай, дадут ли скидку 2 %. Аналог можно предлагать." />
      </div>

      <div className="min-w-0">
        <span className={labelCls}>Позиции — отметьте, о чём задача (цена конкурента — если есть)</span>
        {p.snapError && (
          <p className="mb-1 text-[12px] text-[var(--color-negative)]">
            {p.snap ? 'Сделку не обновили (позиции — с прошлого чтения)' : 'Сделку не прочитали'}: {p.snapError}
            <button type="button" onClick={p.snapRetry} disabled={p.snapRetrying} className="tap-target ml-2 font-medium underline">{p.snapRetrying ? 'Читаю…' : 'Повторить'}</button>
          </p>
        )}
        {rows.length === 0 && !p.snapError && <p className="text-[12.5px] text-[var(--color-text-muted)]">В сделке нет товаров.</p>}
        <ul className="flex min-w-0 flex-col divide-y divide-[var(--color-border)] rounded-md border border-[var(--color-border)]">
          {rows.map(r => (
            <li key={r.key} className="flex min-w-0 flex-col gap-1.5 px-2.5 py-2 sm:flex-row sm:items-center sm:gap-3">
              <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 sm:min-h-0">
                <input type="checkbox" checked={r.on} onChange={e => setRow(r.key, { on: e.target.checked })} className="size-4 shrink-0" />
                <span className="min-w-0">
                  <span className="block truncate text-[13px]">{r.name}</span>
                  <span className="block text-[11.5px] text-[var(--color-text-muted)]">
                    {r.quantity != null ? `${r.quantity} ${r.measure ?? 'шт'}` : 'кол-во —'} · {rub(r.ourPrice)}{r.ourPrice != null && r.quantity != null ? ` · ${rub(r.ourPrice * r.quantity)}` : ''}
                  </span>
                </span>
              </label>
              {r.on && (
                <input inputMode="decimal" aria-label={`Цена конкурента: ${r.name}`} placeholder="цена конкурента" className={`${input} sm:w-36`}
                  value={r.competitorPrice ?? ''} onChange={e => setRow(r.key, { competitorPrice: numOrNull(e.target.value) })} />
              )}
            </li>
          ))}
        </ul>
      </div>

      {/* Адрес — своей строкой на всю ширину, 2 строки (владелец 17.12: «важно, чтобы его было видно сразу»). */}
      <div className="min-w-0">
        <label className={labelCls} htmlFor="lt-addr">Населённый пункт / адрес</label>
        <textarea id="lt-addr" rows={2} className={`${input} block resize-y leading-snug`} value={address} onChange={e => setAddress(e.target.value)} maxLength={500} />
      </div>
      {/* Срок — внизу, полполя на sm+ (та же высота 44px, что у «Оплаты»). */}
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="min-w-0">
          <label className={labelCls} htmlFor="lt-deadline">Срок</label>
          <input id="lt-deadline" type="date" className={`${input} block h-11 py-0`} value={deadline} onChange={e => setDeadline(e.target.value)} />
        </div>
      </div>

      {error && <p className="rounded-md bg-[color-mix(in_srgb,var(--color-negative)_10%,transparent)] px-3 py-2 text-sm text-[var(--color-negative)]">{error}</p>}
      {problems.length > 0 && <p className="text-[12px] text-[var(--color-text-muted)]">Чтобы поставить: {problems.join('; ')}.</p>}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" onClick={p.close} className={`${btn} border border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]`}>Отмена</button>
        <button type="button" disabled={busy || problems.length > 0} onClick={() => void submit()} className={`${btn} bg-[var(--color-accent)] text-white`}>
          <Truck size={15} aria-hidden />{busy ? 'Ставлю…' : 'Поставить задачу'}
        </button>
      </div>
    </div>
  );
}
