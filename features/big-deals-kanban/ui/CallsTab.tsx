'use client';
// Вкладка «Звонки» открытой карточки задачи канбана больших чеков (собрание РОПов 18.11): «просто звонки,
// как в карточке клиента; все друг за другом, с датой; большим текстом во всю ширину; разговор — пузыри
// чата слева/справа; "Спикер 1/2" → "Менеджер/Клиент"; кнопка отправить на транскрибацию звонков без текста».
// 30.11 (собрание): во всю ширину 3440px читать нельзя — колонка ≤ 800px, плотные пузыри (клиент слева, менеджер справа).
// Данные — GET /api/big-deals-kanban/task/{id}/calls: доступ как к самой задаче, заказчик — из её сделки
// (Осипов 19.11: директор по продажам видел «Звонки видят только РОПы» — раньше шло через ИИ-анализ с правом action.ai_call_analysis).
// Расшифровка — POST /api/big-deals-kanban/transcribe (общая очередь сервера транскрибации), готовность —
// опрос раз в 10 с, не дольше 10 минут.
// 07.12 (баг РОПа, задача 185076: «звонков нет», а в Битриксе звонок есть): списки окон задач отдают и звонки с метками
// n8n (CallListItem.flag, CLAUDE.md «Звонки: va.calls», исключение окон задач): not_cached с текстом — как обычный звонок
// (у 185076 расшифровка есть), без текста — «без записи», кнопки расшифровки нет (transcribeCandidates берёт только
// failed_at_stage IS NULL); not_owner — «звонил: …» (manager_id = звонивший). Счётчик «после постановки» их считает.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, FileAudio, Loader2, Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing } from 'lucide-react';
import { apiFetch } from '@/lib/client/apiFetch';
import type { CallListItem } from '@/features/ai-analysis/engine/collect';
import { hasSpeakerLabels, labelSpeakers, ROLE_LABEL, type SpeakerRole } from '@/features/ai-analysis/engine/speakers';
import { plural } from './format';

const POLL_MS = 10_000;
const POLL_LIMIT_MS = 10 * 60_000;

async function getJson<T>(url: string): Promise<T> {
  const r = await apiFetch(url);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error ?? 'Ошибка загрузки'), { status: r.status });
  return j as T;
}

const tz = { timeZone: 'Europe/Moscow' } as const;
const dayKey = (iso: string) => new Date(iso).toLocaleDateString('ru-RU', { ...tz, year: 'numeric', month: '2-digit', day: '2-digit' });
const dayTitle = (iso: string) => new Date(iso).toLocaleDateString('ru-RU', { ...tz, weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { ...tz, hour: '2-digit', minute: '2-digit' });
const dur = (s: number | null) => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : '—');
const isTalk = (c: CallListItem) => c.result === 'completed' && (c.durationSec ?? 0) > 15;
/** Расшифровать по кнопке можно только обычный звонок: очередь (transcribeCandidates) звонки с метками n8n не берёт. */
const canTranscribe = (c: CallListItem) => !c.flag && !c.hasText && isTalk(c);

// ── Мок: показ вкладки локально без БД ─────────────────────────────────────
const MOCK_TEXT_1 = [
  'Спикер 1: Алло, да.',
  'Спикер 2: Добрый день! Меня зовут Анна, компания Монолит, звоню по вашей заявке на бетон М300.',
  'Спикер 1: Да-да, помню. Нам на объект в Химках, кубов сорок, на следующую неделю.',
  'Спикер 2: Отлично. Подача миксером или нужен насос? Какая длина стрелы?',
  'Спикер 1: Насос нужен, метров двадцать восемь. И пришлите счёт на почту, пожалуйста.',
  'Спикер 2: Хорошо, сегодня до вечера пришлю КП и счёт, и наберу вас завтра уточнить дату.',
].join('\n');
const MOCK_TEXT_2 = [
  'Спикер 1: Монолит, отдел продаж, Анна, здравствуйте.',
  'Спикер 2: Здравствуйте, я по счёту за бетон. Можно сдвинуть поставку на четверг?',
  'Спикер 1: Да, давайте на четверг, на восемь утра. Насос тот же.',
  'Спикер 2: Да, спасибо, тогда ждём.',
].join('\n');
const MOCK_TEXT_3 = [
  'Спикер 1: Алло.',
  'Спикер 2: Добрый день, это Анна. Подскажите, бетон приняли, всё в порядке?',
  'Спикер 1: Всё хорошо. Скоро будем лить второй этаж, я вам наберу.',
].join('\n');
function mockCalls(transcribed: boolean): CallListItem[] {
  const now = Date.now(), d = 86_400_000;
  const base = { manager: 'Иванова Анна', dealId: 412233 };
  return [
    { ...base, id: 'mock-4', calledAt: new Date(now - 2 * 3_600_000).toISOString(), direction: 'outbound', result: 'completed', durationSec: 95, hasText: true, textChars: MOCK_TEXT_3.length, text: MOCK_TEXT_3, hasRoles: true },
    { ...base, id: 'mock-5', calledAt: new Date(now - 3 * 3_600_000).toISOString(), direction: 'outbound', result: 'completed', durationSec: 41, hasText: false, textChars: 0, flag: 'not_cached' },
    { ...base, id: 'mock-3', calledAt: new Date(now - 1 * d).toISOString(), direction: 'outbound', result: 'completed', durationSec: 212,
      ...(transcribed
        ? { hasText: true, textChars: 60, text: 'Добрый день, по оплате счёта всё прошло, ждём машину к восьми, спасибо, до свидания.', hasRoles: false }
        : { hasText: false, textChars: 0 }) },
    { ...base, id: 'mock-6', manager: 'Петров Олег', calledAt: new Date(now - 2 * d).toISOString(), direction: 'inbound', result: 'completed', durationSec: 77, hasText: false, textChars: 0, flag: 'not_owner' },
    { ...base, id: 'mock-2', calledAt: new Date(now - 3 * d).toISOString(), direction: 'inbound', result: 'completed', durationSec: 64, hasText: true, textChars: MOCK_TEXT_2.length, text: MOCK_TEXT_2, hasRoles: true },
    { ...base, id: 'mock-0', calledAt: new Date(now - 6 * d + 3_600_000).toISOString(), direction: 'outbound', result: 'missed', durationSec: 0, hasText: false, textChars: 0 },
    { ...base, id: 'mock-1', calledAt: new Date(now - 6 * d).toISOString(), direction: 'outbound', result: 'completed', durationSec: 183, hasText: true, textChars: MOCK_TEXT_1.length, text: MOCK_TEXT_1, hasRoles: true },
  ];
}

// ── Текст разговора: пузыри чата ──────────────────────────────────────────
interface Bubble { role: SpeakerRole | null; who: string | null; text: string }

function toBubbles(text: string, direction: string | null, manager: string | null): Bubble[] {
  const out: Bubble[] = [];
  for (const l of labelSpeakers(text, direction, manager)) {
    const t = l.text.trim();
    if (!t) continue;
    // Строка без метки — продолжение предыдущей реплики.
    if (!l.speaker && out.length) { out[out.length - 1].text += `\n${t}`; continue; }
    out.push({ role: l.role, who: l.role ? ROLE_LABEL[l.role] : l.speaker, text: t });
  }
  return out;
}

function Dialogue({ call }: { call: CallListItem }) {
  // Метки «Спикер N [мм:сс]:» бывают и в сыром тексте (formatted_dialogue пуст) — смотрим на сам текст, не на hasRoles.
  const labeled = call.hasRoles || hasSpeakerLabels(call.text);
  const bubbles = useMemo(() => (labeled ? toBubbles(call.text ?? '', call.direction, call.manager ?? null) : []), [call, labeled]);
  if (!labeled || !bubbles.length) {
    return (
      <div className="mt-1">
        <div className="mb-1 text-[12px] text-[var(--color-text-muted)]">Роли не размечены распознаванием — сплошной текст</div>
        <div className="whitespace-pre-wrap break-words rounded-xl bg-[var(--color-bg-hover)] px-3 py-2 text-[14px] leading-snug">{call.text || 'Текст расшифровки пустой'}</div>
      </div>
    );
  }
  return (
    <div className="mt-1 flex flex-col gap-1">
      {bubbles.map((b, i) => {
        const mine = b.role === 'manager';
        const showWho = i === 0 || bubbles[i - 1].who !== b.who;
        return (
          <div key={i} className={`flex min-w-0 flex-col ${mine ? 'items-end' : 'items-start'} ${showWho && i > 0 ? 'mt-1' : ''}`}>
            {showWho && b.who && <span className="px-1 text-[11px] leading-4 text-[var(--color-text-muted)]">{b.who}</span>}
            <div className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3 py-1.5 text-[14px] leading-snug ${
              mine ? 'rounded-br-md bg-[var(--color-accent-soft,color-mix(in_srgb,var(--color-accent)_16%,transparent))]'
                : 'rounded-bl-md bg-[var(--color-bg-hover)]'}`}>
              {b.text}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ── Расшифровка ───────────────────────────────────────────────────────────
interface TrJob { ids: string[]; startedAt: number; sent: number }
type TrState = { ready: string[]; failed: string[]; pending: string[] };

export function CallsTab({ taskId, contactId, companyId, mock, listUrl, transcribeBody, since }: {
  taskId: number; contactId: number | null; companyId: number | null; mock?: boolean;
  /** Окно задачи повторки (ТЗ 03.12, п. 3): свой список звонков и тело запроса расшифровки; по умолчанию — большие. */
  listUrl?: string; transcribeBody?: Record<string, unknown>;
  /** Постановка задачи: звонки после неё — с меткой «после постановки», граница в списке. */
  since?: string | null;
}) {
  const qc = useQueryClient();
  // Один параметр: компания, если есть, иначе контакт (как ClientSummaryPanel).
  const qs = companyId ? `companyId=${companyId}` : contactId ? `contactId=${contactId}` : '';
  const body = transcribeBody ?? { taskId };
  const url = listUrl ?? `/api/big-deals-kanban/task/${taskId}/calls`;
  const listKey = ['big-deals-calls', url, !!mock];

  const [mockTranscribed, setMockTranscribed] = useState(false);
  const list = useQuery<{ calls: CallListItem[] }>({
    queryKey: [...listKey, mockTranscribed],
    enabled: !!mock || !!qs,
    // Сбой БД (таймауты пула 23.11 — Осипов: «звонки в большие не подсасываются») — повторить дважды; 4xx — сразу.
    retry: (n, e) => n < 2 && ((e as { status?: number }).status ?? 500) >= 500,
    retryDelay: n => 1500 * (n + 1),
    staleTime: 60_000,
    queryFn: () => (mock ? Promise.resolve({ calls: mockCalls(mockTranscribed) }) : getJson(url)),
  });
  const calls = useMemo(() => list.data?.calls ?? [], [list.data]);

  // Все свёрнуты в строку (собрание 26.11: «звонки свернуть»; раньше первые 3 с текстом были развёрнуты и
  // уталкивали список); клик — развернуть один, «Развернуть все» — все с текстом.
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const isOpen = (id: string) => opened.has(id);
  const toggle = (id: string) => setOpened(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const withText = calls.filter(c => c.hasText);
  const allOpen = withText.length > 0 && withText.every(c => opened.has(c.id));

  const days = useMemo(() => {
    const out: { key: string; title: string; items: CallListItem[] }[] = [];
    for (const c of calls) {
      const k = dayKey(c.calledAt);
      if (out.at(-1)?.key !== k) out.push({ key: k, title: dayTitle(c.calledAt), items: [] });
      out.at(-1)!.items.push(c);
    }
    return out;
  }, [calls]);

  // Расшифровка звонков без текста.
  const [job, setJob] = useState<TrJob | null>(null);
  const [trMsg, setTrMsg] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const noText = calls.filter(canTranscribe).length;

  const state = useQuery<TrState>({
    queryKey: ['big-deals-transcribe', job?.ids.join(',')],
    enabled: !!job && !mock && job.ids.length > 0,
    refetchInterval: POLL_MS,
    retry: false,
    queryFn: () => getJson(`/api/big-deals-kanban/transcribe?ids=${encodeURIComponent(job!.ids.join(','))}`),
  });
  const lastReady = useRef(0);
  useEffect(() => {
    if (!job || mock || !state.data) return;
    const { ready, failed, pending } = state.data;
    if (ready.length !== lastReady.current) { lastReady.current = ready.length; void qc.invalidateQueries({ queryKey: listKey }); }
    const timedOut = Date.now() - job.startedAt > POLL_LIMIT_MS;
    if (!pending.length || timedOut) {
      setJob(null);
      void qc.invalidateQueries({ queryKey: listKey });
      setTrMsg(!pending.length
        ? `Готово: расшифровано ${ready.length}${failed.length ? `, не удалось ${failed.length} (нет записи)` : ''}.`
        : `Готово ${ready.length} из ${job.ids.length}; остальные расшифруются позже — обновите вкладку.`);
    }
    // listKey — производная от qs/mock, отдельно в зависимостях не нужна.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.data, job, mock, qc]);

  async function transcribe() {
    setTrMsg(null);
    if (mock) {
      setJob({ ids: ['mock-3'], startedAt: Date.now(), sent: 1 });
      setTimeout(() => { setMockTranscribed(true); setJob(null); setTrMsg('Готово: расшифровано 1.'); }, 3000);
      return;
    }
    setSending(true);
    try {
      const r = await apiFetch('/api/big-deals-kanban/transcribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({})) as { sent?: number; inWork?: number; ids?: string[]; rateLimitedSec?: number; error?: string };
      if (r.status === 429) {
        setTrMsg(`Сервис расшифровки занят, попробуйте через ${Math.max(1, Math.ceil((j.rateLimitedSec ?? 60) / 60))} мин.`);
        return;
      }
      if (!r.ok) { setTrMsg(j.error ?? 'Не удалось отправить на расшифровку'); return; }
      const ids = j.ids ?? [];
      if (!ids.length) { setTrMsg('Расшифровывать нечего: у остальных звонков нет записи или они старше окна расшифровки.'); return; }
      lastReady.current = 0;
      setJob({ ids, startedAt: Date.now(), sent: j.sent ?? 0 });
    } catch {
      setTrMsg('Не удалось отправить на расшифровку');
    } finally {
      setSending(false);
    }
  }

  if (!mock && !qs) return <div className="p-4 text-[14px] text-[var(--color-text-muted)]">У задачи нет заказчика — звонков не найти.</div>;
  if (list.isLoading) return <div className="flex items-center gap-2 p-4 text-[14px] text-[var(--color-text-muted)]"><Loader2 size={16} className="animate-spin" /> Загружаем звонки…</div>;
  if (list.isError) {
    const status = (list.error as { status?: number }).status ?? 500;
    return (
      <div className="flex flex-wrap items-center gap-2 p-4 text-[14px] text-[var(--color-text-muted)]">
        <span>{status >= 500 ? 'Звонки не загрузились — база не ответила. Это не значит, что звонков нет.' : (list.error as Error).message}</span>
        {status >= 500 && <button type="button" onClick={() => void list.refetch()} className="min-h-11 rounded-md border border-[var(--color-border)] px-3 text-[13px] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)] sm:min-h-8">Повторить</button>}
      </div>
    );
  }
  if (!calls.length) return <div className="p-4 text-[14px] text-[var(--color-text-muted)]">Звонков по заказчику нет.</div>;

  const pendingN = job ? (state.data?.pending.length ?? job.ids.length) : 0;

  // Колонка ≤ 800px (собрание 30.11, Осипов на 3440px: «очень неудобно, глазами из стороны в сторону»); на телефоне — во всю ширину.
  return (
    <div className="flex w-full min-w-0 max-w-[800px] flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 text-[13px] text-[var(--color-text-muted)]">
        <span>{calls.length} {plural(calls.length, 'звонок', 'звонка', 'звонков')} · с текстом {withText.length}</span>
        {withText.length > 0 && (
          <button type="button" onClick={() => setOpened(allOpen ? new Set() : new Set(withText.map(c => c.id)))} aria-pressed={allOpen}
            className="flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--color-border)] px-3 text-[13px] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)] sm:min-h-9">
            <ChevronDown size={15} className={`transition-transform ${allOpen ? 'rotate-180' : ''}`} /> {allOpen ? 'Свернуть все' : 'Развернуть все'}
          </button>
        )}
        {job ? (
          <span className="flex min-h-11 items-center gap-2 text-[var(--color-text)]">
            <Loader2 size={15} className="animate-spin" /> Расшифровываю {pendingN} {plural(pendingN, 'звонок', 'звонка', 'звонков')}…
          </span>
        ) : noText > 0 && (
          <button type="button" onClick={transcribe} disabled={sending}
            className="flex min-h-11 items-center gap-2 rounded-lg border border-[var(--color-border)] px-3 text-[13px] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)] disabled:opacity-60">
            {sending ? <Loader2 size={15} className="animate-spin" /> : <FileAudio size={15} />}
            Расшифровать звонки без текста ({noText})
          </button>
        )}
      </div>
      {trMsg && <div className="rounded-lg bg-[var(--color-bg-hover)] px-3 py-2 text-[13px]">{trMsg}</div>}

      {since && (() => {
        const after = calls.filter(c => c.calledAt >= since);
        const talks = after.filter(isTalk).length;
        return (
          <div className={`rounded-lg px-3 py-2 text-[13px] ${talks ? 'bg-[var(--color-positive-soft,var(--color-bg-hover))]' : 'bg-[var(--color-negative-soft)] text-[var(--color-negative)]'}`}>
            После постановки задачи ({timeOf(since)} {new Date(since).toLocaleDateString('ru-RU', tz)}): {after.length ? `${after.length} ${plural(after.length, 'звонок', 'звонка', 'звонков')}, разговоров ${talks}` : 'звонков нет'}
          </div>
        );
      })()}
      {days.map(d => (
        <section key={d.key} className="min-w-0">
          <h4 className="sticky top-0 z-[1] bg-[var(--color-bg-surface,var(--color-bg))] py-1 text-[12px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">{d.title}</h4>
          <div className="flex flex-col divide-y divide-[var(--color-border)]">
            {d.items.map(c => {
              const open = c.hasText && isOpen(c.id);
              const Icon = c.result !== 'completed' ? PhoneMissed : c.direction === 'inbound' ? PhoneIncoming : c.direction === 'outbound' ? PhoneOutgoing : Phone;
              const head = (
                <>
                  <span className="w-12 shrink-0 tabular-nums font-medium">{timeOf(c.calledAt)}</span>
                  <Icon size={15} className={`shrink-0 ${c.result === 'completed' ? 'text-[var(--color-text-muted)]' : 'text-[var(--color-negative)]'}`} />
                  <span className="min-w-0 flex-1 break-words">
                    {since && c.calledAt >= since && <span className="mr-1 rounded bg-[var(--color-accent-soft)] px-1 text-[11.5px] font-semibold text-[var(--color-accent)]">после постановки</span>}
                    {c.direction === 'inbound' ? 'Входящий' : 'Исходящий'}
                    {c.result !== 'completed' ? ' · не дозвонились' : ` · ${dur(c.durationSec)}`}
                    {' · '}#{c.dealId}
                    {c.manager && <span className="text-[var(--color-text-muted)]"> · {c.flag === 'not_owner' ? `звонил: ${c.manager}` : c.manager}</span>}
                    {c.flag === 'not_owner' && !c.manager && <span className="text-[var(--color-text-muted)]"> · звонил не ответственный</span>}
                    {/* Собрание 30.11: «где-то не было раскрыть» — у звонка без текста явная подпись, а не пустая строка. */}
                    {c.flag === 'not_cached' && !c.hasText
                      ? <span className="ml-1 rounded bg-[var(--color-bg-hover)] px-1 text-[11.5px] text-[var(--color-text-muted)]" title="Звонок был, но запись в систему не попала — текста нет, расшифровать по кнопке нельзя">без записи</span>
                      : !c.hasText && c.result === 'completed' && <span className="text-[var(--color-text-muted)]"> · {isTalk(c) ? 'нет расшифровки' : 'короткий, без расшифровки'}</span>}
                  </span>
                </>
              );
              return (
                <div key={c.id} className="min-w-0 py-1">
                  {c.hasText ? (
                    <button type="button" aria-expanded={open} onClick={() => toggle(c.id)}
                      className="flex min-h-11 w-full min-w-0 items-center gap-2 text-left text-[14px]">
                      {head}
                      <ChevronDown size={16} className={`shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
                    </button>
                  ) : (
                    <div className="flex min-h-11 w-full min-w-0 items-center gap-2 text-[14px]">{head}</div>
                  )}
                  {open && <div className="pb-2"><Dialogue call={c} /></div>}
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
