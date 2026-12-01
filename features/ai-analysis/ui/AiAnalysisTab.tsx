'use client';
// Вкладка «ИИ-анализ» карточки клиента (BACKLOG «ИИ-анализ звонков заказчика», этап 1).
// Видят и запускают только РОПы (право action.ai_call_analysis): без права API отвечает 403 и
// виджет вкладку не показывает (useAiAnalysisAccess). Анализ идёт в фоне (~1 мин), вкладку можно
// закрыть — отчёт сохранится; прогресс честный — этапы, а не выдуманные проценты.
//
// Отчёт — markdown модели с фиксированными разделами «### N.»; каждую «цитату» код проверил по
// расшифровкам (engine/verify.ts): ✓ — найдена (клик ведёт к звонку и подсвечивает место),
// ⚠ — не найдена в звонках (возможна ошибка модели — проверить по записи).
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, Copy, Phone, PhoneMissed, Send, ThumbsDown, ThumbsUp, TriangleAlert } from 'lucide-react';
import { apiFetch } from '@/lib/client/apiFetch';
import { MonolitikHelper } from '@/components/mascot/MonolitikHelper';
import type { CallListItem } from '../engine/collect';
import type { AnalysisRow } from '../engine/store';
import type { QuoteCheck } from '../engine/verify';
import { memoLines, PROPOSE_ASK_MARK, taskTextPlain } from '../engine/memo';
import { hasSpeakerLabels, labelSpeakers, ROLE_LABEL } from '../engine/speakers';
import { CRITERIA_LABELS, VIOLATION_LABELS, type CriterionVerdict } from '../engine/parse';
import { CLIENT_TYPES } from '@/features/client-module/engine/types';
import Link from 'next/link';

interface ClientPayload {
  ref: string;
  calls: CallListItem[];
  analyses: AnalysisRow[];
  /** Открытая задача канбана по заказчику — для «В открытую задачу». */
  openTask: { id: number; responsibleName: string | null } | null;
  /** Звонки без текста, которые расшифруем перед разбором (engine/transcribe.ts); null — функция выключена. */
  toTranscribe: { count: number; total: number; max: number; older: number } | null;
  promptVersion: string;
  quota: { used: number; max: number };
}

// Порядок — по задаче РОПа перед постановкой (аудит 23.10): памятка (отдельно) → что предложить → риски →
// оценка → нарушения; справочные разделы (кто заказчик, объекты, качество данных) — свёрнуты.
const SECTIONS: { n: number; title: string; tone?: 'danger'; collapsed?: boolean }[] = [
  { n: 3, title: 'Что предложить дальше' },
  { n: 4, title: 'Риски и обещания' },
  { n: 9, title: 'Связки и запросы' },
  { n: 5, title: 'Оценка работы менеджера' },
  { n: 6, title: 'Нарушения и тревожные сигналы', tone: 'danger' },
  { n: 1, title: 'Кто заказчик', collapsed: true },
  { n: 2, title: 'Объекты', collapsed: true },
  { n: 7, title: 'Качество данных', collapsed: true },
];

const VERDICT_CHIP: Record<CriterionVerdict, { mark: string; label: string; cls: string }> = {
  yes: { mark: '✓', label: 'да', cls: 'text-[var(--color-positive)] border-[color-mix(in_srgb,var(--color-positive)_40%,transparent)]' },
  partial: { mark: '◐', label: 'частично', cls: 'text-[var(--color-warning, #e8590c)] border-[color-mix(in_srgb,var(--color-warning, #e8590c)_45%,transparent)]' },
  no: { mark: '✗', label: 'нет', cls: 'text-[var(--color-negative)] border-[color-mix(in_srgb,var(--color-negative)_40%,transparent)]' },
  na: { mark: '—', label: 'неприменимо', cls: 'text-[var(--color-text-muted)] border-[var(--color-border)]' },
};
const SHORT_CRIT = ['Тип заказчика', 'Что строит', 'Стадия', 'По цепочке', 'Ассортимент', 'Сроки', 'След. шаг', 'Причина отказа'];
const pctTone = (v: number | null) => (v === null ? 'text-[var(--color-text-muted)]' : v < 0.4 ? 'text-[var(--color-negative)]' : v < 0.7 ? 'text-[var(--color-warning, #e8590c)]' : 'text-[var(--color-positive)]');
// Проверки, убранные владельцем 23.10 (ложные срабатывания) — в старых отчётах их строки не показываем.
const REMOVED_CHECKS = /оплата мимо компании|не от «?монолит|представился не от/i;

const PHASE_TEXT: Record<string, string> = {
  queued: 'Анализ в очереди — сейчас начну.',
  transcribing: 'Расшифровываю звонки без текста, потом сразу анализ…',
  collecting: 'Собираю сделки и звонки заказчика, убираю телефоны и адреса…',
  thinking: 'Читаю разговоры…',
  writing: 'Пишу отчёт…',
};

/** 1 звонок, 2 звонка, 5 звонков. */
const callsWord = (n: number) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'звонок' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'звонка' : 'звонков'}`;
const fmtDT = (iso: string) => new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });
const fmtD = (iso: string) => new Date(iso).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Moscow' });
const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/g, ' ').trim();

async function getJson<T>(url: string): Promise<T> {
  const r = await apiFetch(url);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error ?? 'Ошибка загрузки'), { status: r.status });
  return j as T;
}

/** Есть ли у пользователя вкладка: тот же запрос, что у самой вкладки (кэш общий). */
/** enabled=false — во вкладке Битрикса (менеджеры): запрос не шлём вовсе (аудит 23.10: слово «ai-analysis» в сети). */
export function useAiAnalysisAccess(qs: string, enabled = true) {
  const q = useQuery<ClientPayload>({
    queryKey: ['ai-analysis-client', qs],
    enabled: enabled && qs.length > 0,
    retry: false,
    staleTime: 60_000,
    queryFn: () => getJson(`/api/ai-analysis/client?${qs}`),
  });
  return { allowed: q.isSuccess, data: q.data };
}

/** Разделы «### N.» отчёта. */
function splitSections(md: string): Map<number, string> {
  const out = new Map<number, string>();
  const parts = md.split(/^#{2,4}\s*(\d{1,2})\.\s*[^\n]*$/m);
  for (let i = 1; i < parts.length; i += 2) out.set(Number(parts[i]), parts[i + 1].trim());
  return out;
}

/** Строка markdown → React: **жирный**, *курсив*, «цитата» со значком проверки. */
function Inline({ text, quotes, onQuote }: { text: string; quotes: Map<string, QuoteCheck>; onQuote: (q: QuoteCheck) => void }) {
  const nodes: React.ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|«[^«»\n]+»|\*[^*\n]+\*)/g;
  let last = 0, m: RegExpExecArray | null, k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith('**')) nodes.push(<b key={k++}>{tok.slice(2, -2)}</b>);
    else if (tok.startsWith('*')) nodes.push(<i key={k++}>{tok.slice(1, -1)}</i>);
    else {
      const q = quotes.get(tok.slice(1, -1).trim());
      nodes.push(
        <span key={k++}>
          {tok}
          {q?.found && q.calledAt && (
            // Тихая отметка (аудит 23.10: чипы с фоном рвали абзацы): иконка + дата, без фона; нажатие — к месту в звонке.
            <button type="button" onClick={() => onQuote(q)} title="Цитата найдена в расшифровке — открыть место" aria-label={`Открыть цитату в звонке ${fmtD(q.calledAt)}`}
              className="tap-target ml-0.5 inline-flex items-center gap-px whitespace-nowrap align-baseline text-[10.5px] text-[var(--color-text-muted)] hover:text-[var(--color-positive)]">
              <Check size={10} className="text-[var(--color-positive)]" />{fmtD(q.calledAt)}
            </button>
          )}
          {q && !q.found && q.kind === 'call' && (
            <span title="Цитаты нет в расшифровке — проверьте по записи" aria-label="нет в расшифровке"
              className="ml-0.5 inline-flex items-center align-baseline text-[var(--color-warning, #e8590c)]">
              <TriangleAlert size={11} />
            </span>
          )}
        </span>,
      );
    }
    last = m.index + tok.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return <>{nodes}</>;
}

function Line({ raw, quotes, onQuote, cls = '' }: { raw: string; quotes: Map<string, QuoteCheck>; onQuote: (q: QuoteCheck) => void; cls?: string }) {
  const line = raw.trim();
  const bullet = /^[-*•—]\s+/.test(line), num = /^\d+[.)]\s+/.test(line);
  const body = line.replace(/^[-*•—]\s+|^\d+[.)]\s+/, '');
  return (
    <div className={`flex min-w-0 gap-2 ${cls}`}>
      {(bullet || num) && <span className="shrink-0 text-[var(--color-text-muted)]">{num ? line.match(/^\d+/)![0] + '.' : '•'}</span>}
      <div className="min-w-0 break-words"><Inline text={body} quotes={quotes} onQuote={onQuote} /></div>
    </div>
  );
}

const BODY = 'flex flex-col gap-1.5 text-[14px] leading-relaxed sm:text-[13.5px]';

function SectionBody({ md, quotes, onQuote }: { md: string; quotes: Map<string, QuoteCheck>; onQuote: (q: QuoteCheck) => void }) {
  return <div className={BODY}>{md.split('\n').filter(l => l.trim()).map((l, i) => <Line key={i} raw={l} quotes={quotes} onQuote={onQuote} />)}</div>;
}

/** Нарушения: найденные — наверх красным, «слабо/частично» — жёлтым, «не найдено» — одной серой строкой. */
function ViolationsBody({ md, quotes, onQuote }: { md: string; quotes: Map<string, QuoteCheck>; onQuote: (q: QuoteCheck) => void }) {
  const lines = md.split('\n').map(l => l.trim()).filter(l => l && !REMOVED_CHECKS.test(l) && !/^ОБЯЗАТЕЛЬНО/i.test(l));
  const isNot = (l: string) => /НЕ НАЙДЕНО/i.test(l);
  const weak = (l: string) => /(СЛАБО|ЧАСТИЧНО)\s*(НАЙДЕНО)?/i.test(l) && !/НЕ НАЙДЕНО/i.test(l);
  const found = lines.filter(l => !isNot(l) && !weak(l) && /НАЙДЕНО|НЕ ПОДТВЕРЖД/i.test(l));
  const weakL = lines.filter(weak);
  const notL = lines.filter(isNot);
  const other = lines.filter(l => !found.includes(l) && !weakL.includes(l) && !notL.includes(l));
  const title = (l: string) => l.replace(/^[-*•—]\s+/, '').replace(/\*\*/g, '').split(/\s+[—–-]\s+|:/)[0].trim();
  return (
    <div className={BODY}>
      {found.length === 0 && weakL.length === 0 && <div className="font-semibold text-[var(--color-positive)]">Нарушений не найдено</div>}
      {found.map((l, i) => <Line key={`f${i}`} raw={l} quotes={quotes} onQuote={onQuote}
        cls="rounded-lg border border-[color-mix(in_srgb,var(--color-negative)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-negative)_8%,transparent)] px-2.5 py-1.5" />)}
      {weakL.map((l, i) => <Line key={`w${i}`} raw={l} quotes={quotes} onQuote={onQuote}
        cls="rounded-lg border border-[color-mix(in_srgb,var(--color-warning, #e8590c)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning, #e8590c)_8%,transparent)] px-2.5 py-1.5" />)}
      {other.map((l, i) => <Line key={`o${i}`} raw={l} quotes={quotes} onQuote={onQuote} />)}
      {notL.length > 0 && <div className="text-[12.5px] text-[var(--color-text-muted)]">Не найдено: {notL.map(title).join('; ')}.</div>}
    </div>
  );
}

function CallsList({ qs, calls, openId, highlights }: { qs: string; calls: CallListItem[]; openId: string | null; highlights: QuoteCheck[] }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const isOpen = (id: string) => open.has(id) || openId === id;
  const anyOpen = open.size > 0 || openId !== null;
  const texts = useQuery<ClientPayload>({
    queryKey: ['ai-analysis-texts', qs],
    enabled: anyOpen,
    staleTime: 5 * 60_000,
    queryFn: () => getJson(`/api/ai-analysis/client?${qs}&texts=1`),
  });
  const textOf = useMemo(() => new Map((texts.data?.calls ?? []).map(c => [c.id, c])), [texts.data]);
  const marks = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const q of highlights) if (q.found && q.callId) {
      const head = norm(q.quote.split(/…|\.\.\./)[0]).split(' ').slice(0, 4).join(' ');
      if (head) m.set(q.callId, [...(m.get(q.callId) ?? []), head]);
    }
    return m;
  }, [highlights]);
  const withText = calls.filter(c => c.hasText);

  return (
    <div className="flex flex-col divide-y divide-[var(--color-border)]">
      {withText.map(c => {
        const opened = isOpen(c.id);
        const full = textOf.get(c.id);
        const heads = marks.get(c.id) ?? [];
        return (
          <div key={c.id} id={`ai-call-${c.id}`} className="py-1">
            <button type="button" aria-expanded={opened}
              onClick={() => setOpen(prev => { const n = new Set(prev); if (n.has(c.id)) n.delete(c.id); else n.add(c.id); return n; })}
              className="flex min-h-11 w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-left text-[12.5px]">
              <span className="w-[110px] shrink-0 tabular-nums text-[var(--color-text-muted)]">{fmtDT(c.calledAt)}</span>
              <span className="text-[var(--color-text-muted)]">{c.result === 'completed' ? <Phone size={13} /> : <PhoneMissed size={13} />}</span>
              <span className="min-w-0 flex-1">
                {c.direction === 'inbound' ? 'Входящий' : 'Исходящий'} · {c.durationSec ? `${Math.floor(c.durationSec / 60)}:${String(c.durationSec % 60).padStart(2, '0')}` : '—'} · #{c.dealId}
                {heads.length > 0 && <span className="ml-1 text-[var(--color-positive)]">· цитируется в отчёте</span>}
              </span>
              {c.manager && <span className="shrink-0 text-[11px] text-[var(--color-text-muted)]">{c.manager}</span>}
              <ChevronDown size={14} className={`shrink-0 transition-transform ${opened ? 'rotate-180' : ''}`} />
            </button>
            {opened && (
              <div className="mb-2 mt-1 rounded-lg bg-[var(--color-surface-2,var(--color-bg))] p-2.5 text-[13px] leading-relaxed">
                {!full ? <span className="text-[var(--color-text-muted)]">{texts.isError ? 'Не удалось загрузить текст' : 'Загружаем текст…'}</span> : (
                  <>
                    {!full.hasRoles && !hasSpeakerLabels(full.text) && <div className="mb-1 text-[11px] text-[var(--color-text-muted)]">Роли не размечены распознаванием — сплошной текст</div>}
                    {(() => {
                      // «Спикер 1/2» → «Менеджер/Клиент» (engine/speakers.ts); строк столько же, сколько в тексте.
                      const labeled = labelSpeakers(full.text!, c.direction, c.manager);
                      return full.text!.split('\n').map((ln, i) => {
                        const hit = heads.some(h => norm(ln).includes(h));
                        const l = labeled[i];
                        const who = l?.speaker ? (l.role ? ROLE_LABEL[l.role] : l.speaker) : null;
                        return (
                          <div key={i} className={`break-words ${hit ? 'rounded bg-[color-mix(in_srgb,var(--color-accent)_16%,transparent)] px-1' : ''}`}>
                            {who ? <><b className="text-[var(--color-text-muted)]">{who}:</b> {l!.text}</> : ln}
                          </div>
                        );
                      });
                    })()}
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function AiAnalysisTab({ qs, params, cardClientType }: {
  qs: string; params: Record<string, string>;
  /** Тип заказчика, который показывает карточка (зеркало или Битрикс) — для «Записать в карточку». */
  cardClientType: string | null;
}) {
  const qc = useQueryClient();
  const client = useQuery<ClientPayload>({
    queryKey: ['ai-analysis-client', qs],
    retry: false,
    staleTime: 60_000,
    queryFn: () => getJson(`/api/ai-analysis/client?${qs}`),
  });
  const latest = client.data?.analyses[0] ?? null;
  const active = latest && (latest.status === 'queued' || latest.status === 'running') ? latest : null;
  const lastDone = client.data?.analyses.find(a => a.status === 'done') ?? null;
  const [openCall, setOpenCall] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [note, setNote] = useState('');
  const [legend, setLegend] = useState(false);
  const [confirmTr, setConfirmTr] = useState(false);
  // Уточнения к главному промпту на этот запуск (собрание 12.11, п.3; migrations/264). Последний текст помним в браузере.
  const EXTRA_KEY = 'ai-analysis:extra';
  const [extra, setExtraState] = useState(() => { try { return localStorage.getItem(EXTRA_KEY) ?? ''; } catch { return ''; } });
  const [extraOpen, setExtraOpen] = useState(() => extra.trim().length > 0);
  const setExtra = (v: string) => { setExtraState(v); try { localStorage.setItem(EXTRA_KEY, v); } catch { /* приватный режим */ } };

  const job = useQuery<AnalysisRow>({
    queryKey: ['ai-analysis', active?.id],
    enabled: !!active,
    refetchInterval: q => (q.state.data && (q.state.data.status === 'done' || q.state.data.status === 'error') ? false : 4000),
    queryFn: () => getJson(`/api/ai-analysis/${active!.id}`),
  });
  const jobFinished = !!job.data && (job.data.status === 'done' || job.data.status === 'error');
  useEffect(() => { if (jobFinished) void qc.invalidateQueries({ queryKey: ['ai-analysis-client', qs] }); }, [jobFinished, qc, qs]);

  const run = useMutation({
    mutationFn: async () => {
      const r = await apiFetch('/api/ai-analysis/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...params, extra: extra.trim() || undefined }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? 'Не удалось запустить анализ');
      return j as { id: number };
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['ai-analysis-client', qs] }),
  });
  const toTask = useMutation({
    mutationFn: async (id: number) => {
      const r = await apiFetch(`/api/ai-analysis/${id}/to-task`, { method: 'POST' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? 'Не удалось отправить памятку');
      return j as { taskId: number; responsibleName: string | null };
    },
  });
  const saveType = useMutation({
    mutationFn: async (v: { id: number; clientType: string }) => {
      const r = await apiFetch(`/api/ai-analysis/${v.id}/client-type`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientType: v.clientType }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? 'Не удалось записать тип');
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['ai-analysis-client', qs] });
      void qc.invalidateQueries({ queryKey: ['client-module'] });
    },
  });
  const feedback = useMutation({
    mutationFn: async (v: { id: number; feedback: 'useful' | 'inaccurate'; note?: string }) => {
      const r = await apiFetch(`/api/ai-analysis/${v.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(v) });
      if (!r.ok) throw new Error('Не удалось сохранить отзыв');
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['ai-analysis-client', qs] }),
  });

  const quotes = useMemo(() => new Map((lastDone?.quotes ?? []).map(q => [q.quote, q])), [lastDone]);
  const sections = useMemo(() => splitSections(lastDone?.reportMd ?? ''), [lastDone]);

  if (client.isLoading) return <div className="text-sm text-[var(--color-text-muted)]">Загружаем звонки…</div>;
  if (client.error || !client.data) return <div className="text-sm text-[var(--color-negative)]">{client.error instanceof Error ? client.error.message : 'Ошибка'}</div>;

  const { calls, quota } = client.data;
  const withText = calls.filter(c => c.hasText).length;
  const completed = calls.filter(c => c.result === 'completed').length;
  const newSince = lastDone ? calls.filter(c => c.hasText && c.calledAt > lastDone.createdAt).length : 0;
  const quotaLeft = Math.max(0, quota.max - quota.used);
  const shownJob = job.data ?? active;
  const tr = client.data.toTranscribe;
  const trCount = tr?.count ?? 0;
  const failed = latest?.status === 'error' ? latest : null;
  const goQuote = (q: QuoteCheck) => {
    if (!q.callId) return;
    setOpenCall(q.callId);
    requestAnimationFrame(() => document.getElementById(`ai-call-${q.callId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  const copyMemo = async () => {
    if (!lastDone) return;
    try { await navigator.clipboard.writeText(taskTextPlain(lastDone.reportMd ?? '', lastDone.createdAt, lastDone.parsed?.links?.propose ?? [], lastDone.parsed?.links?.clarify ?? [])); setCopied(true); setTimeout(() => setCopied(false), 2500); } catch { /* нет доступа к буферу */ }
  };

  // Сводка и запуск. Есть отчёт — блок ниже памятки и тоньше (аудит 23.10: сверху он отодвигал памятку).
  const runBlock = (
    <div className={`flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-[var(--color-border)] ${lastDone && !active ? 'px-3 py-2' : 'p-3'}`}>
        <div className="min-w-0 flex-1 basis-48 text-[13px]">
          <div className="font-semibold">Звонков с заказчиком: {calls.length}</div>
          <div className="text-[var(--color-text-muted)]">
            Состоялось {completed}, расшифровано {withText}
            {lastDone && <> · анализ от {fmtDT(lastDone.createdAt)}, прочитано {lastDone.callsCount ?? withText}</>}
            {lastDone && newSince > 0 && <b className="text-[var(--color-text)]"> · с тех пор +{newSince} звонков</b>}
          </div>
        </div>
        {(withText > 0 || trCount > 0) && !active && (
          <button type="button" disabled={run.isPending || quotaLeft === 0} onClick={() => (trCount > 0 && !confirmTr ? setConfirmTr(true) : (setConfirmTr(false), run.mutate()))}
            className="min-h-11 w-full rounded-lg bg-[var(--color-accent)] px-4 text-[13.5px] font-semibold text-[var(--color-text-inverse)] disabled:opacity-50 sm:w-auto">
            {run.isPending ? 'Запускаю…' : trCount > 0 ? `Расшифровать ${trCount} и ${lastDone ? 'обновить' : 'запустить'} анализ` : lastDone ? 'Обновить анализ' : 'Запустить анализ'}
          </button>
        )}
        {/* Предупреждение перед расшифровкой (владелец 23.10: «предупредив пользователя»). */}
        {confirmTr && trCount > 0 && !active && (
          <div className="basis-full rounded-lg border border-[color-mix(in_srgb,var(--color-warning, #e8590c)_45%,transparent)] bg-[color-mix(in_srgb,var(--color-warning, #e8590c)_8%,transparent)] p-2.5 text-[13px]">
            <div>
              Без текста {tr!.total > trCount ? `${callsWord(tr!.total)} — расшифруем ${trCount} самых свежих` : callsWord(trCount)}.
              Сначала расшифровка — примерно {Math.max(1, Math.ceil(trCount * 15 / 60 / 2))}–{Math.max(2, Math.ceil(trCount * 20 / 60))} мин, потом анализ. Вкладку можно закрыть — отчёт сохранится.
              {' '}Что не расшифруется за 10 минут, в анализ не войдёт.
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" onClick={() => { setConfirmTr(false); run.mutate(); }}
                className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 text-[13px] font-semibold text-[var(--color-text-inverse)]">Да, расшифровать и запустить</button>
              <button type="button" onClick={() => setConfirmTr(false)}
                className="min-h-11 rounded-lg border border-[var(--color-border)] px-4 text-[13px]">Отмена</button>
            </div>
          </div>
        )}
        {lastDone?.transcribe?.done && !active && (lastDone.transcribe.failed + lastDone.transcribe.skipped) > 0 && (
          <div className="basis-full text-[12px] text-[var(--color-warning, #e8590c)]">
            Перед анализом не удалось расшифровать: {lastDone.transcribe.failed + lastDone.transcribe.skipped}{lastDone.transcribe.serviceError ? ' (сервис расшифровки был недоступен)' : ''}.
          </div>
        )}
        {!active && (
          <div className="basis-full">
            <button type="button" onClick={() => setExtraOpen(v => !v)} aria-expanded={extraOpen}
              className="inline-flex min-h-11 items-center gap-1 text-[12.5px] text-[var(--color-accent)] hover:underline">
              <ChevronDown size={13} className={extraOpen ? 'rotate-180' : ''} /> Уточнения к анализу{extra.trim() && !extraOpen ? ' · заданы' : ''}
            </button>
            {extraOpen && (
              <label className="mt-1 flex flex-col gap-1 text-[12px] text-[var(--color-text-muted)]">
                На что ещё смотреть в разговорах. Допишется к основному заданию для ИИ только в этом запуске, а в отчёте будет видно, с какими уточнениями его делали.
                <textarea value={extra} onChange={e => setExtra(e.target.value.slice(0, 2000))} rows={3} maxLength={2000}
                  placeholder="Например: обрати внимание, обсуждали ли сроки доставки и предлагал ли менеджер монтаж"
                  className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-base text-[var(--color-text)] sm:text-sm" />
              </label>
            )}
          </div>
        )}
        {lastDone?.extraInstructions && !active && (
          <div className="basis-full rounded-lg bg-[var(--color-bg-surface)] px-2.5 py-1.5 text-[12px] text-[var(--color-text-secondary)]">
            <b>Последний анализ — с уточнениями{lastDone.createdByName ? ` (${lastDone.createdByName})` : ''}:</b> <span className="whitespace-pre-line">{lastDone.extraInstructions}</span>
          </div>
        )}
        <div className="basis-full text-[11.5px] text-[var(--color-text-muted)]">
          {!lastDone || active
            ? <>Анализ займёт около минуты, вкладку можно закрыть — отчёт сохранится. Телефоны, адреса и название компании перед отправкой модели вырезаются. Осталось запусков сегодня: {quotaLeft} из {quota.max}.</>
            : <>Осталось запусков сегодня: {quotaLeft} из {quota.max}.</>}
        </div>
      </div>
  );

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {!lastDone || active ? runBlock : null}
      {run.error && <div className="text-sm text-[var(--color-negative)]">{run.error.message}</div>}
      {toTask.error && <div className="text-sm text-[var(--color-negative)]">{toTask.error.message}</div>}

      {/* Монолитик */}
      {withText === 0 && trCount === 0 && (
        <MonolitikHelper pose="sleep" title="Анализировать пока нечего"
          text={(tr?.older ?? 0) > 0
            ? `Все разговоры с заказчиком старше года (${callsWord(tr!.older)} без текста). Разбор берёт последние 12 месяцев, а записей таких старых звонков уже нет — расшифровать их не получится. Появится свежий разговор — можно будет запустить.`
            : 'У заказчика нет разговоров с текстом и нечего отправить на расшифровку: короткие разговоры, недозвоны и звонки без записи не расшифровываются.'}
          closable={false} />
      )}
      {shownJob && (shownJob.status === 'queued' || shownJob.status === 'running') && (
        <MonolitikHelper pose={shownJob.phase === 'collecting' || shownJob.status === 'queued' ? 'think' : 'work'}
          title={shownJob.phase === 'transcribing' ? 'Расшифровываю звонки…' : 'Проверяю звонки…'}
          text={shownJob.phase === 'transcribing' && shownJob.transcribe
            ? `Готово ${shownJob.transcribe.ready} из ${shownJob.transcribe.wait.length + (shownJob.transcribe.pendingSend?.length ?? 0)}${shownJob.transcribe.retryAt ? ' — сервис расшифровки занят, жду очереди' : ''}. Потом сразу анализ; вкладку можно закрыть.`
            : PHASE_TEXT[shownJob.phase ?? shownJob.status] ?? PHASE_TEXT.thinking}
          progress="indeterminate" closable={false} />
      )}
      {failed && !active && (
        <MonolitikHelper pose="alert" title="Анализ не получился" text={failed.error ?? 'Неизвестная ошибка'} closable={false} />
      )}
      {lastDone && (() => {
        const lines = memoLines(lastDone.reportMd ?? '');
        return (
          <section className="min-w-0 rounded-xl border-2 border-[var(--color-accent)] p-3">
            <div className="mb-1.5 flex flex-wrap items-baseline gap-x-2">
              <h3 className="text-[15px] font-bold">Памятка менеджеру</h3>
              <span className="text-[11.5px] text-[var(--color-text-muted)]">уходит в задачу при постановке из канбана (отчёт не старше 14 дней)</span>
            </div>
            {lines ? (
              <ul className="flex flex-col gap-1.5 text-[14.5px] leading-relaxed sm:text-[14px]">
                {lines.map((l, i) => (
                  <li key={i} className="flex min-w-0 gap-2"><span className="shrink-0 text-[var(--color-accent)]">•</span><span className="min-w-0 break-words">{l.replace(/^—\s*/, '')}</span></li>
                ))}
              </ul>
            ) : null}
            {/* С v8 в задачу уходят ещё «Предложить» и «Выяснить» (связки, просьбы заказчика, вопросы анкет). */}
            {(['propose', 'clarify'] as const).map(k => {
              const items = lastDone.parsed?.links?.[k] ?? [];
              if (!items.length) return null;
              return (
                <div key={k} className="mt-2.5">
                  <div className="text-[13px] font-bold">{k === 'propose' ? 'Предложить' : 'Выяснить'}</div>
                  <ul className="mt-1 flex flex-col gap-1 text-[14px] leading-relaxed sm:text-[13.5px]">
                    {items.map((l, i) => l.startsWith(PROPOSE_ASK_MARK)
                      ? <li key={i} className="-mt-0.5 min-w-0 break-words pl-4 text-[13px] text-[var(--color-text-muted)]"><i>{PROPOSE_ASK_MARK}</i> {l.slice(PROPOSE_ASK_MARK.length).trim()}</li>
                      : <li key={i} className="flex min-w-0 gap-2"><span className="shrink-0 text-[var(--color-text-muted)]">•</span><span className="min-w-0 break-words">{l.replace(/^—\s*/, '')}</span></li>)}
                  </ul>
                </div>
              );
            })}
            {lines ? null : (
              <div className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--color-text-muted)]">
                <span className="min-w-0 flex-1 basis-48">Короткой памятки нет — отчёт старой версии.</span>
                {!active && (
                  <button type="button" disabled={run.isPending || quotaLeft === 0} onClick={() => run.mutate()}
                    className="min-h-11 rounded-lg border border-[var(--color-accent)] px-3 font-semibold text-[var(--color-accent)] disabled:opacity-50">
                    {run.isPending ? 'Запускаю…' : 'Обновить анализ'}
                  </button>
                )}
              </div>
            )}
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" onClick={copyMemo} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--color-border)] px-3 text-[13px]">
                {copied ? <Check size={14} /> : <Copy size={14} />}{copied ? 'Скопировано' : 'Скопировать'}
              </button>
              {client.data.openTask && (
                <button type="button" disabled={toTask.isPending || toTask.isSuccess} onClick={() => toTask.mutate(lastDone.id)}
                  title={`Комментарием в чат задачи #${client.data.openTask.id}${client.data.openTask.responsibleName ? ` (${client.data.openTask.responsibleName})` : ''}`}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--color-border)] px-3 text-[13px] disabled:opacity-60">
                  <Send size={14} />{toTask.isSuccess ? 'Отправлено в задачу' : toTask.isPending ? 'Отправляю…' : 'В открытую задачу'}
                </button>
              )}
            </div>
          </section>
        );
      })()}

      {/* Отчёт */}
      {lastDone && (
        <div className="flex flex-col gap-2.5">
          {(() => {
            const aiType = lastDone.parsed?.clientType ?? null;
            if (!aiType || aiType === cardClientType) return null;
            const label = (v: string | null) => CLIENT_TYPES.find(t => t.value === v)?.label ?? 'не заполнен';
            return (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--color-border)] p-3 text-[13px]">
                <span className="min-w-0 flex-1">
                  ИИ считает тип заказчика: <b>{label(aiType)}</b>. В карточке: {label(cardClientType)}.
                </span>
                <button type="button" disabled={saveType.isPending || saveType.isSuccess} onClick={() => saveType.mutate({ id: lastDone.id, clientType: aiType })}
                  className="min-h-11 rounded-lg border border-[var(--color-accent)] px-3 text-[13px] font-semibold text-[var(--color-accent)] disabled:opacity-60">
                  {saveType.isSuccess ? 'Записано' : saveType.isPending ? 'Записываю…' : 'Записать в карточку'}
                </button>
                {saveType.error && <span className="basis-full text-[var(--color-negative)]">{saveType.error.message}</span>}
              </div>
            );
          })()}
          {runBlock}
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-1.5">
              <h3 className="text-[15px] font-bold">Отчёт</h3>
              {/* Легенда — по нажатию (на таче hover нет). */}
              <button type="button" onClick={() => setLegend(v => !v)} aria-expanded={legend} aria-label="Как читать отметки у цитат"
                className="tap-target inline-flex size-5 items-center justify-center rounded-full border border-[var(--color-border)] text-[11px] font-bold text-[var(--color-text-muted)]">?</button>
            </div>
            {legend && (
              <div className="text-[12px] text-[var(--color-text-muted)]">
                <Check size={10} className="inline text-[var(--color-positive)]" />06.10 после цитаты — найдена в расшифровке звонка этого дня, нажмите, чтобы открыть место;{' '}
                <TriangleAlert size={11} className="inline text-[var(--color-warning, #e8590c)]" /> — цитаты в расшифровке нет, модель могла ошибиться, проверьте по записи.
              </div>
            )}
          </div>
          {SECTIONS.map(sec => {
            const md = sections.get(sec.n);
            if (!md) return null;
            const parsed = lastDone.parsed;
            const violCount = (parsed?.violations ?? []).filter(k => k in VIOLATION_LABELS).length;
            const hint = sec.n === 5 && parsed?.score != null ? `${Math.round(parsed.score * 100)}%`
              : sec.n === 6 ? (violCount ? `найдено: ${violCount}` : 'не найдено') : null;
            const boxCls = `min-w-0 rounded-xl border p-3 ${sec.tone === 'danger' && violCount ? 'border-[color-mix(in_srgb,var(--color-negative)_30%,var(--color-border))]' : 'border-[var(--color-border)]'}`;
            const body = sec.n === 6 ? <ViolationsBody md={md} quotes={quotes} onQuote={goQuote} />
              : sec.n === 5 ? (
                <div className="flex flex-col gap-2">
                  {parsed && (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                      {parsed.score != null && <div className={`text-[28px] font-bold leading-none tabular-nums ${pctTone(parsed.score)}`}>{Math.round(parsed.score * 100)}%</div>}
                      <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
                        {parsed.criteria.map((v, i) => {
                          const c = v ? VERDICT_CHIP[v] : null;
                          return (
                            <span key={i} title={CRITERIA_LABELS[i]} className={`inline-flex min-h-8 items-center gap-1 rounded-full border px-2 text-[12px] ${c?.cls ?? 'border-[var(--color-border)] text-[var(--color-text-muted)]'}`}>
                              <b>{c?.mark ?? '?'}</b>{SHORT_CRIT[i]}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  <div className="text-[11.5px] text-[var(--color-text-muted)]">✓ сделал сам · ◐ частично (клиент рассказал сам) · ✗ не сделал · — не было повода</div>
                  {/* Проверки менеджера из анкет (group_questions.audience = manager_check, migrations/251). */}
                  {(() => {
                    const checks = (parsed?.links?.questions ?? []).filter(q => q.audience === 'manager_check');
                    if (!checks.length) return null;
                    return (
                      <div className="flex flex-col gap-1 rounded-lg bg-[color-mix(in_srgb,var(--color-text-muted)_7%,transparent)] px-2.5 py-2">
                        <div className="text-[11.5px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">По анкетам · проверки менеджера</div>
                        {checks.map(q => (
                          <div key={q.id} className="flex min-w-0 gap-2 text-[13px]">
                            <b className={`shrink-0 ${q.asked === 'yes' ? 'text-[var(--color-positive)]' : q.asked === 'no' ? 'text-[var(--color-negative)]' : 'text-[var(--color-text-muted)]'}`}>{q.asked === 'yes' ? '✓' : q.asked === 'no' ? '✗' : '?'}</b>
                            <span className="min-w-0 break-words">{q.question}{q.quote ? <span className="text-[var(--color-text-muted)]"> — «{q.quote}»{q.quoteFound ? '' : ' (нет в расшифровке)'}</span> : null}</span>
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                  {/* Вопросы анкеты клиенту (владелец 29.10): и по отгруженным группам, и по тем, что предлагаем —
                      они уходят в задачу «Выяснить». Задал ли менеджер и что ответил клиент. */}
                  {(() => {
                    const qs = (parsed?.links?.questions ?? []).filter(q => q.audience !== 'manager_check');
                    if (!qs.length) return null;
                    const asked = qs.filter(q => q.asked === 'yes').length;
                    return (
                      <div className="flex flex-col gap-1 rounded-lg bg-[color-mix(in_srgb,var(--color-text-muted)_7%,transparent)] px-2.5 py-2">
                        <div className="text-[11.5px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">По анкете · вопросы клиенту · задано {asked} из {qs.length}</div>
                        {qs.map(q => {
                          const ans = q.answerText || (q.answerOptions?.length ? q.answerOptions.join(', ') : null);
                          return (
                            <div key={q.id} className="flex min-w-0 gap-2 text-[13px]">
                              <b className={`shrink-0 ${q.asked === 'yes' ? 'text-[var(--color-positive)]' : q.asked === 'no' ? 'text-[var(--color-negative)]' : 'text-[var(--color-text-muted)]'}`}>{q.asked === 'yes' ? '✓' : q.asked === 'no' ? '✗' : '?'}</b>
                              <span className="min-w-0 break-words">
                                {q.question}
                                {ans && <> → <b className="font-semibold">{ans}</b></>}
                                {q.quote ? <span className="text-[var(--color-text-muted)]"> — «{q.quote}»{q.quoteFound ? '' : ' (нет в расшифровке)'}</span> : null}
                                {q.asked === 'no' && <span className="text-[var(--color-text-muted)]"> — не спросил</span>}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                  <details className="border-t border-[var(--color-border)]">
                    <summary className="flex min-h-11 cursor-pointer items-center gap-1 text-[13px] text-[var(--color-accent)]"><ChevronDown size={13} className="shrink-0" />Подробно, с цитатами</summary>
                    <SectionBody md={md} quotes={quotes} onQuote={goQuote} />
                  </details>
                </div>
              ) : <SectionBody md={md} quotes={quotes} onQuote={goQuote} />;
            if (sec.collapsed) {
              return (
                <details key={sec.n} className={boxCls}>
                  <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-[14px] font-bold">
                    <ChevronDown size={14} className="shrink-0" />{sec.title}
                  </summary>
                  <div className="mt-1">{body}</div>
                </details>
              );
            }
            return (
              <section key={sec.n} className={boxCls}>
                <h3 className="mb-2 flex flex-wrap items-baseline gap-x-2 text-[14px] font-bold">
                  {sec.title}{hint && <span className={`text-[12.5px] font-semibold ${sec.n === 6 && violCount ? 'text-[var(--color-negative)]' : 'text-[var(--color-text-muted)]'}`}>{hint}</span>}
                </h3>
                {body}
              </section>
            );
          })}
          <details className="text-[11.5px] text-[var(--color-text-muted)]">
            <summary className="flex min-h-11 cursor-pointer items-center">Как сделан отчёт</summary>
            Это мнение модели по автоматическим расшифровкам — в них бывают ошибки распознавания и перепутанные роли. Нарушения перед разбором с менеджером проверьте по записи звонка.
            {' '}Модель {lastDone.model ?? '—'}, промпт {lastDone.promptVersion}. Запустил(а): {lastDone.createdByName ?? lastDone.createdBy}.
          </details>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13px]">Отчёт полезен?</span>
            <button type="button" onClick={() => feedback.mutate({ id: lastDone.id, feedback: 'useful' })}
              className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 text-[13px] ${lastDone.feedback === 'useful' ? 'border-[var(--color-positive)] text-[var(--color-positive)]' : 'border-[var(--color-border)]'}`}>
              <ThumbsUp size={14} />Полезно
            </button>
            <button type="button" onClick={() => feedback.mutate({ id: lastDone.id, feedback: 'inaccurate', note })}
              className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 text-[13px] ${lastDone.feedback === 'inaccurate' ? 'border-[var(--color-negative)] text-[var(--color-negative)]' : 'border-[var(--color-border)]'}`}>
              <ThumbsDown size={14} />Неточно
            </button>
            <input value={note} onChange={e => setNote(e.target.value)} placeholder="Что не так (необязательно)"
              className="min-h-11 min-w-0 flex-1 basis-56 rounded-lg border border-[var(--color-border)] bg-transparent px-3 text-base sm:text-sm" />
          </div>
          {lastDone.feedbackNote && <div className="text-[12px] text-[var(--color-text-muted)]">Отзыв: {lastDone.feedbackNote}</div>}
          <Link href="/ai-analysis/managers" className="inline-flex min-h-11 items-center text-[13px] text-[var(--color-accent)] hover:underline">
            Сводка по менеджерам из всех отчётов →
          </Link>
        </div>
      )}

      {/* Звонки */}
      {withText > 0 && (
        <section className="min-w-0 rounded-xl border border-[var(--color-border)] p-3">
          <h3 className="mb-1 text-[14px] font-bold">Расшифровки · {withText}</h3>
          <div className="mb-1 text-[11.5px] text-[var(--color-text-muted)]">Свежие сверху. Подсвечены места, которые цитирует отчёт.</div>
          <CallsList key={openCall ?? 'none'} qs={qs} calls={calls} openId={openCall} highlights={lastDone?.quotes ?? []} />
        </section>
      )}
    </div>
  );
}

