'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ClipboardPaste, ImagePlus, Plus, Trash2, X } from 'lucide-react';
import { SearchSelect } from '@/components/ui/SearchSelect';
import type { TaskerMetric } from '../../types';
import type { TestFull, TestQuestion, TestResponse, TestSaveRequest, TestSettings } from '../types';
import { readDraft, writeDraft } from '@/lib/hooks/useStoredDraft';
import { parseQuestionsText } from '../importText';
import { ATTEMPT_CHOICES } from '../engine/attempts';
import { saveTest, uploadTestImage } from './api';
import { BTN, BTN_PRIMARY, INPUT } from './format';

const newId = () => Math.random().toString(36).slice(2, 10);
const blankQuestion = (): TestQuestion => ({
  id: newId(), kind: 'single', text: '', imageUrl: null, explanation: '',
  options: [{ id: newId(), text: '', correct: true }, { id: newId(), text: '', correct: false }],
});

/**
 * Редактор теста (тренер): настройки + вопросы. Рабочая копия сохраняется сама (собрание 07.12: «вышел из меню —
 * всё пропало»): через 2 с после правки, при уходе (размонтирование, вкладка скрыта, pagehide) и кнопкой «Сохранить».
 * Подстраховка — localStorage `draft:tasker-test:<id>`: не дошло до сервера — при следующем открытии черновик
 * восстанавливается с плашкой. Менеджеров это не задевает: прохождение идёт по опубликованной версии
 * (tasker_test_versions), рабочая копия уходит к ним только по «Опубликовать» (снимок-версия; по старой уже
 * проходили — появится новая, старые результаты остаются на своей).
 */
// 1–5: «без ограничений» нет — после отправки менеджер видит номера ошибок, бесконечные попытки = перебор ответов.
// 1–5 или «до сдачи» (0, миграция 322 — просьба РОПа Осипова 08.12).
const ATTEMPT_OPTIONS = ATTEMPT_CHOICES.map(c => ({ value: String(c.value), label: c.label }));

export function TestEditor({ test, metrics, busy, error, onSave, onSaved }: {
  test: TestFull;
  metrics: TaskerMetric[];
  busy: boolean;
  error: string | null;
  onSave: (req: TestSaveRequest) => Promise<unknown>;
  onSaved: (r: TestResponse) => void;
}) {
  const draftKey = `tasker-test:${test.id}`;
  // Снимок сервера на момент открытия и локальный черновик, если он новее (не дошёл до сервера).
  const [boot] = useState(() => {
    const server: Snap = {
      s: {
        title: test.title, description: test.description, metricId: test.metricId, passPercent: test.passPercent,
        timeLimitMin: test.timeLimitMin, shuffleQuestions: test.shuffleQuestions, shuffleOptions: test.shuffleOptions,
        isCertification: test.isCertification, maxAttempts: test.maxAttempts ?? 1,
      },
      qs: test.questions.length ? test.questions : [blankQuestion()],
    };
    const local = typeof window === 'undefined' ? null : readDraft<Snap & { at: number }>(draftKey);
    const fresh = local && local.at > Date.parse(test.updatedAt) && JSON.stringify(snapOf(local)) !== JSON.stringify(server) ? local : null;
    if (local && !fresh) writeDraft(draftKey, null);
    return { server, local: fresh };
  });
  const [s, setS] = useState<TestSettings>(boot.local?.s ?? boot.server.s);
  const [qs, setQs] = useState<TestQuestion[]>(boot.local?.qs ?? boot.server.qs);
  // Плашка «восстановлен черновик»: пока не решили, на сервер не пишем (иначе «Отбросить» нечего было бы отбрасывать).
  const [restoredAt, setRestoredAt] = useState<number | null>(boot.local?.at ?? null);
  const auto = useAutosave(test.id, draftKey, { s, qs }, JSON.stringify(boot.server), restoredAt === null, onSaved);
  const [uploadErr, setUploadErr] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const metricOptions = [{ value: '', label: 'Без темы' }, ...metrics.filter(m => m.active !== false && m.kind !== 'deal').map(m => ({ value: m.id, label: m.label }))];

  const upd = (i: number, patch: Partial<TestQuestion>) => setQs(list => list.map((q, j) => (j === i ? { ...q, ...patch } : q)));
  const move = (i: number, d: -1 | 1) => setQs(list => {
    const x = [...list]; const j = i + d;
    if (j < 0 || j >= x.length) return list;
    [x[i], x[j]] = [x[j], x[i]]; return x;
  });
  const payload = (): TestSaveRequest => ({ ...s, questions: qs });
  // Опубликовать / в архив — через родителя; успех = рабочая копия на сервере.
  const act = (req: TestSaveRequest) => onSave(req).then(() => auto.markSaved(JSON.stringify({ s, qs }))).catch(() => {});
  const archived = test.status === 'archived';

  return (
    <div className="flex min-w-0 flex-col gap-4 text-sm">
      {restoredAt !== null && (
        <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-[var(--color-warning,#d9a400)] px-3 py-2">
          <span className="min-w-0 flex-1">Восстановлен несохранённый черновик от {hhmm(restoredAt)} — он не успел дойти до сервера.</span>
          <button type="button" onClick={() => setRestoredAt(null)} className={BTN_PRIMARY}>Оставить</button>
          <button type="button" onClick={() => { setS(boot.server.s); setQs(boot.server.qs); writeDraft(draftKey, null); setRestoredAt(null); auto.markSaved(JSON.stringify(boot.server)); }}
            className={BTN}>Отбросить</button>
        </div>
      )}
      <section className="flex min-w-0 flex-col gap-3">
        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-[12.5px] text-[var(--color-text-secondary)]">Название</span>
          <input value={s.title} maxLength={200} onChange={e => setS({ ...s, title: e.target.value })} className={INPUT} placeholder="Например: Кровля — материалы и монтаж" />
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-[12.5px] text-[var(--color-text-secondary)]">Описание для менеджера</span>
          <textarea value={s.description} maxLength={4000} rows={2} onChange={e => setS({ ...s, description: e.target.value })}
            className={`${INPUT} py-2`} placeholder="О чём тест, по какому обучению" />
        </label>
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="flex min-w-0 flex-col gap-1 sm:col-span-1">
            <span className="text-[12.5px] text-[var(--color-text-secondary)]">Тема</span>
            <SearchSelect options={metricOptions} value={s.metricId ?? ''} onChange={v => setS({ ...s, metricId: v || null })} searchable
              ariaLabel="Тема теста" className="min-h-11 w-full min-w-0" />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            <span className="text-[12.5px] text-[var(--color-text-secondary)]">Проходной балл, %</span>
            <input type="number" min={1} max={100} inputMode="numeric" value={s.passPercent}
              onChange={e => setS({ ...s, passPercent: Number(e.target.value) || 0 })} className={INPUT} />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            <span className="text-[12.5px] text-[var(--color-text-secondary)]">Лимит времени, мин</span>
            <input type="number" min={0} max={240} inputMode="numeric" value={s.timeLimitMin ?? ''} placeholder="без лимита"
              onChange={e => setS({ ...s, timeLimitMin: e.target.value ? Number(e.target.value) : null })} className={INPUT} />
          </label>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-1">
          {/* Попытки (правка РОПа 07.12): сколько раз менеджер сдаёт сам, пока не сдал; засчитывается лучшая. */}
          <label className="inline-flex min-h-11 min-w-0 max-w-full items-center gap-2" title="Сколько раз менеджер может сдавать сам, пока не сдал. Засчитывается лучшая попытка. «До сдачи» — пересдаёт, пока не сдаст. Пересдачу сверх этого разрешает тренер в результатах.">
            Попыток
            <SearchSelect options={ATTEMPT_OPTIONS} value={String(s.maxAttempts)} onChange={v => setS({ ...s, maxAttempts: v === '' ? 1 : Number(v) })}
              ariaLabel="Сколько попыток на сдачу" className="min-h-11 min-w-20 max-w-full" />
          </label>
          {([['shuffleQuestions', 'Перемешивать вопросы'], ['shuffleOptions', 'Перемешивать варианты'], ['isCertification', 'Аттестационный (для грейдов)']] as const).map(([k, label]) => (
            <label key={k} className="inline-flex min-h-11 items-center gap-2">
              <input type="checkbox" checked={s[k]} onChange={e => setS({ ...s, [k]: e.target.checked })} className="size-4 accent-[var(--color-accent)]" />
              {label}
            </label>
          ))}
        </div>
      </section>

      <section className="flex min-w-0 flex-col gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="min-w-0 flex-1 text-[15px] font-semibold">Вопросы · {qs.length}</h3>
          {!archived && (
            <button type="button" onClick={() => setImporting(v => !v)} aria-expanded={importing} className={BTN}>
              <ClipboardPaste size={16} aria-hidden /> Вставить пачкой
            </button>
          )}
        </div>
        {importing && (
          <ImportPanel onCancel={() => setImporting(false)} room={100 - qs.filter(q => !isBlank(q)).length}
            onImport={list => { setQs(cur => [...cur.filter(q => !isBlank(q)), ...list]); setImporting(false); }} />
        )}
        {qs.map((q, i) => (
          <QuestionCard key={q.id} q={q} n={i + 1} total={qs.length}
            onChange={p => upd(i, p)} onMove={d => move(i, d)} onRemove={() => setQs(list => list.filter((_, j) => j !== i))}
            onUploadError={setUploadErr} />
        ))}
        <button type="button" onClick={() => setQs(list => [...list, blankQuestion()])} className={`${BTN} self-start`}>
          <Plus size={16} aria-hidden /> Добавить вопрос
        </button>
        {uploadErr && <p className="text-[var(--color-negative)]">{uploadErr}</p>}
      </section>

      {error && <p className="rounded-lg border border-[var(--color-negative)] px-3 py-2 text-[var(--color-negative)]">{error}</p>}
      {test.version != null && (
        <p className="text-[12.5px] text-[var(--color-text-muted)]">
          Опубликована версия {test.version}. Если по ней уже проходили, публикация правок создаст новую версию — прежние результаты останутся на своей.
        </p>
      )}
      <div className="sticky bottom-0 -mx-1 flex min-w-0 flex-wrap gap-2 border-t border-[var(--color-border)] bg-[var(--color-bg-surface,var(--color-bg))] px-1 py-3">
        <button type="button" disabled={busy || auto.status === 'saving'} onClick={() => { setRestoredAt(null); auto.flushNow(); }} className={BTN}>Сохранить</button>
        {!archived && (
          <button type="button" disabled={busy} onClick={() => { setRestoredAt(null); act({ ...payload(), action: 'publish' }); }} className={BTN_PRIMARY}>
            {test.status === 'published' ? 'Опубликовать правки' : 'Опубликовать'}
          </button>
        )}
        {archived
          ? <button type="button" disabled={busy} onClick={() => { setRestoredAt(null); act({ ...payload(), action: 'unarchive' }); }} className={BTN}>Вернуть из архива</button>
          : <button type="button" disabled={busy} onClick={() => { setRestoredAt(null); act({ ...payload(), action: 'archive' }); }} className={`${BTN} sm:ml-auto text-[var(--color-text-secondary)]`}>В архив</button>}
        <span role="status" aria-live="polite" className={`flex min-h-11 w-full items-center text-[12.5px] sm:w-auto ${auto.status === 'error' || auto.status === 'offline' ? 'text-[var(--color-negative)]' : 'text-[var(--color-text-muted)]'}`}>
          {restoredAt !== null ? 'Черновик восстановлен — выберите, оставить ли его'
            : auto.status === 'saving' ? 'Сохраняю…'
            : auto.status === 'dirty' ? 'Есть правки — сохраню через пару секунд'
            : auto.status === 'offline' ? 'Не сохранено — нет связи, повторю (черновик есть на этом устройстве)'
            : auto.status === 'error' ? `Не сохранено: ${auto.error}`
            : auto.savedAt ? `Сохранено · ${hhmm(auto.savedAt)}` : 'Сохраняется автоматически'}
        </span>
      </div>
    </div>
  );
}

type Snap = { s: TestSettings; qs: TestQuestion[] };
const snapOf = (x: Snap): Snap => ({ s: x.s, qs: x.qs });
const hhmm = (ms: number) => new Date(ms).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
const AUTOSAVE_MS = 2000;
const RETRY_MS = 10_000;
type AutoStatus = 'idle' | 'dirty' | 'saving' | 'saved' | 'offline' | 'error';

/**
 * Автосохранение рабочей копии теста. `savedJson` — что сейчас лежит на сервере; правка → черновик в localStorage
 * сразу (300 мс) и PATCH через 2 с тишины. Нет сети — повтор через 10 с; ошибка проверки (например, проходной балл 0) —
 * ждём следующей правки. При уходе (размонтирование, вкладка скрыта, pagehide) — сохранить немедленно, keepalive.
 * `enabled=false` — пока висит плашка восстановленного черновика: локально пишем, на сервер нет.
 */
function useAutosave(testId: number, draftKey: string, snap: Snap, initialSavedJson: string, enabled: boolean, onSaved: (r: TestResponse) => void) {
  const json = JSON.stringify(snap);
  const savedJson = useRef(initialSavedJson);
  const latest = useRef({ json, snap, enabled });
  latest.current = { json, snap, enabled };
  const inFlight = useRef(false);
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const mounted = useRef(true);
  const [status, setStatus] = useState<AutoStatus>('idle');
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback((keepalive = false) => {
    const { json: sent, snap: x, enabled: on } = latest.current;
    if (!on || sent === savedJson.current) return;
    if (inFlight.current && !keepalive) return; // догоним после ответа
    inFlight.current = true;
    if (mounted.current) setStatus('saving');
    saveTest(testId, { ...x.s, questions: x.qs }, { keepalive }).then(r => {
      savedJson.current = sent;
      if (latest.current.json === sent) writeDraft(draftKey, null);
      onSavedRef.current(r);
      if (!mounted.current) return;
      setSavedAt(Date.now()); setError(null);
      setStatus(latest.current.json === sent ? 'saved' : 'dirty');
    }, (e: unknown) => {
      if (!mounted.current) return;
      // fetch бросает TypeError, когда нет сети; ответ сервера с ошибкой — Error с текстом.
      if (e instanceof TypeError) {
        setStatus('offline');
        if (retry.current) clearTimeout(retry.current);
        retry.current = setTimeout(() => flush(), RETRY_MS);
      } else { setStatus('error'); setError(e instanceof Error ? e.message : String(e)); }
    }).finally(() => {
      inFlight.current = false;
      // Пока сохраняли, успели поправить — следующий заход по таймеру эффекта.
    });
  }, [testId, draftKey]);

  // Правка: черновик локально (300 мс) и на сервер через 2 с тишины.
  useEffect(() => {
    if (json === savedJson.current) {
      // Вернули как было — сохранять нечего.
      setStatus(st => (st === 'dirty' ? 'saved' : st));
      writeDraft(draftKey, null);
      return;
    }
    setStatus(st => (st === 'saving' ? st : 'dirty'));
    const local = setTimeout(() => writeDraft(draftKey, { ...snap, at: Date.now() }), 300);
    const remote = enabled ? setTimeout(() => flush(), AUTOSAVE_MS) : null;
    return () => { clearTimeout(local); if (remote) clearTimeout(remote); };
  }, [json, enabled]); // eslint-disable-line react-hooks/exhaustive-deps

  // Ответ пришёл, а правки за время запроса остались — дожать.
  useEffect(() => {
    if (status === 'dirty' && !inFlight.current && enabled) {
      const t = setTimeout(() => flush(), AUTOSAVE_MS);
      return () => clearTimeout(t);
    }
  }, [status, enabled, flush]);

  // Уход: вкладка скрыта / выгружается / редактор закрыли — сохранить сразу (и локально, и на сервер).
  useEffect(() => {
    mounted.current = true;
    const now = () => {
      const { json: j, snap: x } = latest.current;
      if (j !== savedJson.current) writeDraft(draftKey, { ...x, at: Date.now() });
      flush(true);
    };
    const onHide = () => { if (document.visibilityState === 'hidden') now(); };
    window.addEventListener('pagehide', now);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('pagehide', now);
      document.removeEventListener('visibilitychange', onHide);
      if (retry.current) clearTimeout(retry.current);
      mounted.current = false;
      now();
    };
  }, [draftKey, flush]);

  return {
    status, savedAt, error,
    flushNow: () => { latest.current.enabled = true; flush(); },
    markSaved: (j: string) => {
      savedJson.current = j;
      if (latest.current.json === j) { writeDraft(draftKey, null); setStatus('saved'); setSavedAt(Date.now()); setError(null); }
    },
  };
}

/** Пустая заготовка вопроса (новый тест) — при импорте заменяется, а не остаётся висеть первой. */
const isBlank = (q: TestQuestion) => !q.text.trim() && !q.imageUrl && q.options.every(o => !o.text.trim());

const IMPORT_EXAMPLE = `1. Какой минимальный уклон кровли для металлочерепицы?
- 5°
+ 14°
- 30°
? Пояснение для тренера (необязательно)

2. Что входит в комплект водосточной системы?
+ Желоб
+ Воронка
- Саморез по дереву`;

/**
 * «Вставить пачкой»: текст (вопрос, варианты с «+» правильный / «-» неправильный, пустая строка между вопросами)
 * или вставка из таблицы (колонки через Tab: вопрос | варианты, правильные со «*»). Сначала превью — что
 * распознано и какие ошибки, потом «Добавить». Сохраняет тренер обычной кнопкой «Сохранить».
 */
function ImportPanel({ onImport, onCancel, room }: { onImport: (qs: TestQuestion[]) => void; onCancel: () => void; room: number }) {
  const [text, setText] = useState('');
  const res = text.trim() ? parseQuestionsText(text) : null;
  const take = res ? res.questions.slice(0, Math.max(0, room)) : [];
  const over = res ? res.questions.length - take.length : 0;
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-xl border border-dashed border-[var(--color-accent)] p-3">
      <p className="text-[12.5px] text-[var(--color-text-secondary)]">
        Вставьте вопросы текстом: вопрос, ниже варианты — «+» правильный, «-» неправильный, между вопросами пустая строка.
        Или скопируйте строки из таблицы: колонка A — вопрос, дальше варианты, правильные начинаются со «*».
      </p>
      <textarea value={text} onChange={e => setText(e.target.value)} rows={8} placeholder={IMPORT_EXAMPLE}
        className={`${INPUT} py-2 font-mono text-base sm:text-[13px]`} aria-label="Вопросы текстом" />
      {res && (
        <div className="flex min-w-0 flex-col gap-1 text-[12.5px]">
          <p className={take.length ? 'text-[var(--color-positive)]' : 'text-[var(--color-text-muted)]'}>
            Распознано вопросов: {res.questions.length}
            {take.length ? ` (один ответ: ${take.filter(q => q.kind === 'single').length}, несколько: ${take.filter(q => q.kind === 'multi').length})` : ''}
          </p>
          {over > 0 && <p className="text-[var(--color-warning)]">В тесте не больше 100 вопросов — лишние {over} не добавятся.</p>}
          {res.errors.length > 0 && (
            <ul className="ml-4 list-disc text-[var(--color-negative)]">
              {res.errors.slice(0, 8).map((e, i) => <li key={i} className="break-words">{e}</li>)}
              {res.errors.length > 8 && <li>…и ещё {res.errors.length - 8}</li>}
            </ul>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={!take.length} onClick={() => onImport(take)} className={BTN_PRIMARY}>
          Добавить {take.length || ''} {take.length ? 'в тест' : ''}
        </button>
        <button type="button" onClick={onCancel} className={BTN}>Отмена</button>
      </div>
    </div>
  );
}

function QuestionCard({ q, n, total, onChange, onMove, onRemove, onUploadError }: {
  q: TestQuestion; n: number; total: number;
  onChange: (p: Partial<TestQuestion>) => void;
  onMove: (d: -1 | 1) => void;
  onRemove: () => void;
  onUploadError: (e: string | null) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const setOpt = (id: string, patch: Partial<TestQuestion['options'][number]>) =>
    onChange({ options: q.options.map(o => (o.id === id ? { ...o, ...patch } : o)) });
  const markCorrect = (id: string, on: boolean) =>
    onChange({ options: q.options.map(o => (o.id === id ? { ...o, correct: on } : q.kind === 'single' && on ? { ...o, correct: false } : o)) });
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setUploading(true); onUploadError(null);
    try { onChange({ imageUrl: (await uploadTestImage(f)).url }); } catch (e) { onUploadError((e as Error).message); }
    finally { setUploading(false); if (file.current) file.current.value = ''; }
  };

  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-xl border border-[var(--color-border)] p-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <b className="shrink-0">#{n}</b>
        <div className="inline-flex rounded-lg border border-[var(--color-border)] p-0.5" role="group" aria-label="Тип вопроса">
          {(['single', 'multi'] as const).map(k => (
            <button key={k} type="button" aria-pressed={q.kind === k}
              onClick={() => onChange({ kind: k, options: k === 'single' ? q.options.map((o, i) => ({ ...o, correct: i === q.options.findIndex(x => x.correct) })) : q.options })}
              className={`min-h-10 rounded-md px-2.5 text-[13px] ${q.kind === k ? 'bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'hover:bg-[var(--color-bg-hover)]'}`}>
              {k === 'single' ? 'Один ответ' : 'Несколько'}
            </button>
          ))}
        </div>
        <span className="ml-auto inline-flex items-center gap-1">
          <button type="button" aria-label="Выше" disabled={n === 1} onClick={() => onMove(-1)} className="tap-target inline-flex size-9 items-center justify-center rounded-md hover:bg-[var(--color-bg-hover)] disabled:opacity-30"><ArrowUp size={16} /></button>
          <button type="button" aria-label="Ниже" disabled={n === total} onClick={() => onMove(1)} className="tap-target inline-flex size-9 items-center justify-center rounded-md hover:bg-[var(--color-bg-hover)] disabled:opacity-30"><ArrowDown size={16} /></button>
          <button type="button" aria-label="Удалить вопрос" onClick={onRemove} className="tap-target inline-flex size-9 items-center justify-center rounded-md text-[var(--color-negative)] hover:bg-[var(--color-bg-hover)]"><Trash2 size={16} /></button>
        </span>
      </div>
      <textarea value={q.text} maxLength={2000} rows={2} onChange={e => onChange({ text: e.target.value })} placeholder="Текст вопроса"
        className={`${INPUT} py-2`} />
      {q.imageUrl ? (
        <div className="relative w-fit max-w-full">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={q.imageUrl} alt="" className="max-h-48 max-w-full rounded-lg border border-[var(--color-border)]" />
          <button type="button" aria-label="Убрать картинку" onClick={() => onChange({ imageUrl: null })}
            className="tap-target absolute right-1 top-1 inline-flex size-8 items-center justify-center rounded-full bg-black/60 text-white"><X size={14} /></button>
        </div>
      ) : (
        <button type="button" onClick={() => file.current?.click()} disabled={uploading} className={`${BTN} self-start`}>
          <ImagePlus size={16} aria-hidden /> {uploading ? 'Загружаю…' : 'Картинка'}
        </button>
      )}
      <input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={e => onFile(e.target.files?.[0])} />

      <div className="flex min-w-0 flex-col gap-1.5">
        <span className="text-[12px] text-[var(--color-text-muted)]">Варианты — отметьте {q.kind === 'single' ? 'правильный' : 'все правильные'}</span>
        {q.options.map((o, i) => (
          <div key={o.id} className="flex min-w-0 items-center gap-2">
            <input type={q.kind === 'single' ? 'radio' : 'checkbox'} name={`q-${q.id}`} checked={o.correct} aria-label={`Вариант ${i + 1} правильный`}
              onChange={e => markCorrect(o.id, e.target.checked)} className="size-5 shrink-0 accent-[var(--color-positive)]" />
            <input value={o.text} maxLength={500} onChange={e => setOpt(o.id, { text: e.target.value })} placeholder={`Вариант ${i + 1}`} className={INPUT} />
            <button type="button" aria-label="Удалить вариант" disabled={q.options.length <= 2}
              onClick={() => onChange({ options: q.options.filter(x => x.id !== o.id) })}
              className="tap-target inline-flex size-9 shrink-0 items-center justify-center rounded-md text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] disabled:opacity-30"><Trash2 size={15} /></button>
          </div>
        ))}
        {q.options.length < 10 && (
          <button type="button" onClick={() => onChange({ options: [...q.options, { id: newId(), text: '', correct: false }] })}
            className="inline-flex min-h-11 w-fit items-center gap-1 text-[13px] text-[var(--color-accent)] hover:underline">
            <Plus size={14} aria-hidden /> вариант
          </button>
        )}
      </div>
      <textarea value={q.explanation} maxLength={2000} rows={1} onChange={e => onChange({ explanation: e.target.value })}
        placeholder="Пояснение к правильному ответу (видит только тренер)" className={`${INPUT} py-2`} />
    </div>
  );
}
