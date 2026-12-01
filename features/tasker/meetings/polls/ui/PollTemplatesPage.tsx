'use client';
// Задачник → «Опросы собраний» (/tasker/polls, ТЗ tz/2026-11-30_tasker.md п.8, решение владельца 01.12): шаблоны опроса,
// который бот «Аналитик» задаёт 2–3 участникам-менеджерам после вхождения регулярного собрания. Правят админы+.
// Шаблон выбирается у собрания в его форме («Шаблон опроса»). Текст вопроса — с подстановками {собрание}, {время},
// {организатор}; у варианта ответа — оценка (🟢 / ⚪ / 🔴) и флаги «стоп-ответ» и «красный флаг».
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowDown, ArrowUp, Archive, ClipboardList, Flag, Octagon, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { TaskerTabs } from '../../../ui/shared/TaskerPage';
import { plural } from '../../../ui/shared/format';
import { DELAY_RANGE, MAX_LABEL, MAX_OPTIONS, MAX_QUESTIONS } from '../template';
import { SCORE_EMOJI, type PollOption, type PollQuestion, type PollScore, type PollTemplate, type PollTemplateInput } from '../types';
import { POLL_TEMPLATES_KEY, createPollTemplate, updatePollTemplate, usePollTemplates } from './api';

const INPUT = 'min-h-11 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 text-base text-[var(--color-text)] outline-none focus:border-[var(--color-accent)] disabled:opacity-50 sm:text-sm';
const BTN = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--color-border)] px-3 text-sm text-[var(--color-text)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50';
const ICON_BTN = 'tap-target inline-flex size-9 shrink-0 items-center justify-center rounded-md text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text)] disabled:opacity-30';

const RESPONDENT_OPTIONS: SearchSelectOption[] = Array.from({ length: 10 }, (_, i) => ({ value: String(i + 1), label: `${i + 1} ${plural(i + 1, 'человек', 'человека', 'человек')}` }));
const DELAY_OPTIONS: SearchSelectOption[] = [0, 5, 10, 15, 30, 45, 60, 90, 120, 180, 240]
  .filter(m => m >= DELAY_RANGE[0] && m <= DELAY_RANGE[1])
  .map(m => ({ value: String(m), label: m === 0 ? 'Сразу после конца' : `Через ${m} мин` }));
const TYPE_OPTIONS: SearchSelectOption[] = [
  { value: 'buttons', label: 'Кнопки — один вариант' },
  { value: 'text', label: 'Свободный текст (можно пропустить)' },
];
const SCORE_OPTIONS: SearchSelectOption[] = [
  { value: 'positive', label: `${SCORE_EMOJI.positive} Положительный` },
  { value: 'neutral', label: `${SCORE_EMOJI.neutral} Нейтральный` },
  { value: 'negative', label: `${SCORE_EMOJI.negative} Отрицательный` },
];

const newOption = (score: PollScore = 'neutral'): PollOption => ({ id: '', label: '', score, stop: false, redFlag: false });
const newQuestion = (): PollQuestion => ({ id: '', text: '', type: 'buttons', weight: 1, options: [newOption('positive'), newOption('negative')] });
const EMPTY: PollTemplateInput = { title: '', respondents: 3, delayMin: 15, questions: [newQuestion()] };

function TemplateEditor({ initial, pending, error, onSave, onCancel }: {
  initial: PollTemplateInput; pending: boolean; error: string | null;
  onSave: (t: PollTemplateInput) => void; onCancel: () => void;
}) {
  const [t, setT] = useState<PollTemplateInput>(() => structuredClone(initial));
  const setQ = (i: number, patch: Partial<PollQuestion>) => setT(x => ({ ...x, questions: x.questions.map((q, j) => (j === i ? { ...q, ...patch } : q)) }));
  const setO = (i: number, k: number, patch: Partial<PollOption>) =>
    setQ(i, { options: t.questions[i].options.map((o, j) => (j === k ? { ...o, ...patch } : o)) });
  const moveQ = (i: number, d: -1 | 1) => setT(x => {
    const qs = [...x.questions];
    const j = i + d;
    if (j < 0 || j >= qs.length) return x;
    [qs[i], qs[j]] = [qs[j], qs[i]];
    return { ...x, questions: qs };
  });

  const problems: string[] = [];
  if (!t.title.trim()) problems.push('название');
  if (!t.questions.length) problems.push('вопросы');
  if (!t.questions.some(q => q.type === 'buttons')) problems.push('хотя бы один вопрос с кнопками');
  t.questions.forEach((q, i) => {
    if (!q.text.trim()) problems.push(`текст вопроса ${i + 1}`);
    if (q.type === 'buttons' && (q.options.length < 2 || q.options.some(o => !o.label.trim()))) problems.push(`варианты вопроса ${i + 1}`);
  });

  return (
    <form className="flex min-w-0 max-w-3xl flex-col gap-4 rounded-xl border border-[var(--color-border)] p-3 sm:p-4"
      onSubmit={e => { e.preventDefault(); if (!problems.length) onSave(t); }}>
      <label className="flex min-w-0 flex-col gap-1.5">
        <span className="text-xs font-semibold text-[var(--color-text-muted)]">Название шаблона</span>
        <input value={t.title} onChange={e => setT({ ...t, title: e.target.value })} maxLength={120} placeholder="Планёрка" className={INPUT} />
      </label>
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="text-xs font-semibold text-[var(--color-text-muted)]">Сколько менеджеров спрашивать</span>
          <SearchSelect options={RESPONDENT_OPTIONS} value={String(t.respondents)} onChange={v => setT({ ...t, respondents: Number(v) })}
            ariaLabel="Сколько менеджеров спрашивать" className="min-h-11 w-full" />
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="text-xs font-semibold text-[var(--color-text-muted)]">Когда спрашивать</span>
          <SearchSelect options={DELAY_OPTIONS} value={String(t.delayMin)} onChange={v => setT({ ...t, delayMin: Number(v) })}
            ariaLabel="Задержка после конца собрания" className="min-h-11 w-full" />
          <span className="text-[11px] leading-snug text-[var(--color-text-muted)]">От планового конца встречи (начало + длительность). Только будни, 9–19 МСК.</span>
        </div>
      </div>

      <section className="flex min-w-0 flex-col gap-3" aria-label="Вопросы">
        <div className="text-xs text-[var(--color-text-muted)]">
          В тексте можно писать <code>{'{собрание}'}</code>, <code>{'{время}'}</code>, <code>{'{организатор}'}</code> — бот подставит название, время начала и фамилию организатора.
        </div>
        {t.questions.map((q, i) => (
          <div key={i} className="flex min-w-0 flex-col gap-2 rounded-lg bg-[var(--color-bg-surface)] p-3">
            <div className="flex min-w-0 items-center gap-1">
              <span className="text-sm font-semibold text-[var(--color-text)]">Вопрос {i + 1}</span>
              <span className="ml-auto flex items-center gap-0.5">
                <button type="button" onClick={() => moveQ(i, -1)} disabled={i === 0} aria-label="Выше" className={ICON_BTN}><ArrowUp size={15} /></button>
                <button type="button" onClick={() => moveQ(i, 1)} disabled={i === t.questions.length - 1} aria-label="Ниже" className={ICON_BTN}><ArrowDown size={15} /></button>
                <button type="button" onClick={() => setT({ ...t, questions: t.questions.filter((_, j) => j !== i) })} disabled={t.questions.length <= 1}
                  aria-label="Удалить вопрос" className={ICON_BTN}><Trash2 size={15} /></button>
              </span>
            </div>
            <textarea value={q.text} onChange={e => setQ(i, { text: e.target.value })} rows={2} maxLength={500}
              placeholder="Была ли сегодня {собрание} в {время}?" aria-label={`Текст вопроса ${i + 1}`} className={`${INPUT} py-2`} />
            <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-[1fr_9rem]">
              <SearchSelect options={TYPE_OPTIONS} value={q.type} ariaLabel={`Тип вопроса ${i + 1}`} className="min-h-11 w-full"
                onChange={v => setQ(i, v === 'text' ? { type: 'text', options: [] } : { type: 'buttons', options: q.options.length ? q.options : [newOption('positive'), newOption('negative')] })} />
              {q.type === 'buttons' && (
                <label className="flex min-w-0 items-center gap-2 text-xs text-[var(--color-text-muted)]">
                  Вес
                  <input type="number" inputMode="decimal" min={0.1} max={10} step={0.5} value={q.weight}
                    onChange={e => setQ(i, { weight: Number(e.target.value) || 1 })} aria-label={`Вес вопроса ${i + 1}`} className={`${INPUT.replace('w-full ', '')} w-20 tabular-nums`} />
                </label>
              )}
            </div>
            {q.type === 'buttons' && (
              <div className="flex min-w-0 flex-col gap-2">
                {q.options.map((o, k) => (
                  <div key={k} className="flex min-w-0 flex-col gap-1.5 rounded-md border border-[var(--color-border)] bg-[var(--color-bg)] p-2 lg:flex-row lg:items-center">
                    <input value={o.label} onChange={e => setO(i, k, { label: e.target.value })} maxLength={MAX_LABEL} placeholder="Подпись кнопки"
                      aria-label={`Вариант ${k + 1} вопроса ${i + 1}`} className={`${INPUT} lg:flex-1`} />
                    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                      <SearchSelect options={SCORE_OPTIONS} value={o.score} onChange={v => setO(i, k, { score: v as PollScore })}
                        ariaLabel={`Оценка варианта ${k + 1}`} className="min-h-11 w-48 max-w-full" />
                      <label className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 text-xs text-[var(--color-text)]" title="Опрос на этом ответе заканчивается">
                        <input type="checkbox" checked={o.stop} onChange={e => setO(i, k, { stop: e.target.checked })} className="size-4" />
                        <Octagon size={13} className="text-[var(--color-text-muted)]" aria-hidden /> стоп
                      </label>
                      <label className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 text-xs text-[var(--color-text)]" title="Вхождение красное независимо от остальных ответов">
                        <input type="checkbox" checked={o.redFlag} onChange={e => setO(i, k, { redFlag: e.target.checked })} className="size-4" />
                        <Flag size={13} className="text-[var(--color-negative)]" aria-hidden /> красный флаг
                      </label>
                      <button type="button" onClick={() => setQ(i, { options: q.options.filter((_, j) => j !== k) })} disabled={q.options.length <= 2}
                        aria-label="Удалить вариант" className={`${ICON_BTN} ml-auto`}><Trash2 size={14} /></button>
                    </div>
                  </div>
                ))}
                {q.options.length < MAX_OPTIONS && (
                  <button type="button" onClick={() => setQ(i, { options: [...q.options, newOption()] })} className={`${BTN} w-fit`}>
                    <Plus size={15} aria-hidden /> Вариант
                  </button>
                )}
              </div>
            )}
            {q.type === 'text' && <p className="text-xs text-[var(--color-text-muted)]">Менеджер отвечает сообщением боту; у вопроса всегда есть кнопка «Пропустить». В рейтинг не входит — текст виден в карточке собрания.</p>}
          </div>
        ))}
        {t.questions.length < MAX_QUESTIONS && (
          <button type="button" onClick={() => setT({ ...t, questions: [...t.questions, newQuestion()] })} className={`${BTN} w-fit`}>
            <Plus size={15} aria-hidden /> Вопрос
          </button>
        )}
      </section>

      {error && <div role="alert" className="rounded-lg bg-[var(--color-negative)]/10 p-3 text-sm text-[var(--color-negative)]">{error}</div>}
      {problems.length > 0 && <div className="text-xs text-[var(--color-text-muted)]">Не заполнено: {problems.join(', ')}</div>}
      <div className="flex min-w-0 flex-wrap justify-end gap-2">
        <button type="button" onClick={onCancel} className={BTN}>Отмена</button>
        <button type="submit" disabled={pending || problems.length > 0}
          className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 text-sm font-medium text-[var(--color-text-inverse)] hover:bg-[var(--color-accent-hover)] disabled:opacity-50">
          {pending ? 'Сохраняю…' : 'Сохранить шаблон'}
        </button>
      </div>
    </form>
  );
}

function TemplateCard({ t, busy, onEdit, onArchive }: { t: PollTemplate; busy: boolean; onEdit: () => void; onArchive: () => void }) {
  return (
    <div className={`flex min-w-0 flex-col gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-3 ${t.active ? '' : 'opacity-60'}`}>
      <div className="flex min-w-0 items-center gap-2">
        <ClipboardList size={16} className="shrink-0 text-[var(--color-accent)]" aria-hidden />
        <span className="min-w-0 flex-1 break-words font-semibold text-[var(--color-text)]">{t.title}</span>
        {!t.active && <span className="rounded bg-[var(--color-bg-hover)] px-1.5 py-0.5 text-[11px] text-[var(--color-text-muted)]">архив</span>}
      </div>
      <div className="text-xs text-[var(--color-text-secondary)]">
        {t.questions.length} {plural(t.questions.length, 'вопрос', 'вопроса', 'вопросов')} · спрашивать {t.respondents} {plural(t.respondents, 'человека', 'человек', 'человек')} ·{' '}
        {t.delayMin ? `через ${t.delayMin} мин после конца` : 'сразу после конца'}
      </div>
      <ol className="list-decimal space-y-0.5 pl-5 text-xs text-[var(--color-text-muted)]">
        {t.questions.map(q => (
          <li key={q.id} className="break-words">
            {q.text}{q.type === 'text' ? ' — текст' : `: ${q.options.map(o => `${o.label} ${SCORE_EMOJI[o.score]}${o.stop ? ' стоп' : ''}${o.redFlag ? ' 🚩' : ''}`).join(' · ')}`}
          </li>
        ))}
      </ol>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="text-xs text-[var(--color-text-muted)]">{t.meetingsCount ? `В ${t.meetingsCount} ${plural(t.meetingsCount, 'собрании', 'собраниях', 'собраниях')}` : 'Ни у одного собрания'}</span>
        <span className="ml-auto flex gap-2">
          <button type="button" onClick={onEdit} disabled={busy} className={BTN}><Pencil size={14} aria-hidden /> Изменить</button>
          <button type="button" onClick={onArchive} disabled={busy} className={BTN}>
            {t.active ? <><Archive size={14} aria-hidden /> В архив</> : <><RotateCcw size={14} aria-hidden /> Вернуть</>}
          </button>
        </span>
      </div>
    </div>
  );
}

export function PollTemplatesPage() {
  const qc = useQueryClient();
  const q = usePollTemplates();
  const [editing, setEditing] = useState<number | 'new' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: POLL_TEMPLATES_KEY });
    qc.invalidateQueries({ queryKey: ['tasker-meetings', 'options'] });
  };
  const save = useMutation({
    mutationFn: async (t: PollTemplateInput) => {
      if (editing === 'new' || editing === null) await createPollTemplate(t);
      else await updatePollTemplate(editing, t);
    },
    onSuccess: () => { setEditing(null); setErr(null); refresh(); },
    onError: (e: Error) => setErr(e.message),
  });
  const archive = useMutation({
    mutationFn: (t: PollTemplate) => updatePollTemplate(t.id, { active: !t.active }),
    onSuccess: () => { setErr(null); refresh(); },
    onError: (e: Error) => setErr(e.message),
  });
  const list = q.data?.templates ?? [];
  const current = typeof editing === 'number' ? list.find(t => t.id === editing) : null;

  return (
    <div className="h-full overflow-y-auto overflow-x-hidden">
      <div className="flex min-w-0 flex-col gap-3 px-4 py-4 sm:px-6 sm:py-6">
        <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          <h1 className="text-xl font-semibold text-[var(--color-text)]">Задачник</h1>
          {q.data?.ready && editing === null && (
            <button type="button" onClick={() => { setErr(null); setEditing('new'); }}
              className="ml-auto inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-4 text-sm font-medium text-[var(--color-text-inverse)] hover:bg-[var(--color-accent-hover)]">
              <Plus size={16} aria-hidden /> Новый шаблон
            </button>
          )}
        </header>
        <TaskerTabs active="polls" />
        <details className="max-w-3xl text-sm text-[var(--color-text-secondary)]">
          <summary className="min-h-11 cursor-pointer content-center">
            Опросы после собраний · <span className="text-[var(--color-accent)]">как это работает</span>
          </summary>
          <div className="flex flex-col gap-1.5 pb-1">
            <p>У регулярного собрания в его форме выбирается «Шаблон опроса». После встречи (через заданное время после планового конца) бот «Аналитик» спрашивает кнопками нескольких случайных участников-менеджеров — кого давно не спрашивали. Организатора, РОПов, директоров и тренера не спрашивает; организатору об опросе не пишет.</p>
            <p>Одно напоминание через 2 часа, к концу рабочего дня — «не ответил», больше не трогает. Опросы — только по встречам после включения шаблона, будни, 9–19 МСК.</p>
            <p>Рейтинг встречи: ответ 🟢 = 1, ⚪ = 0,5, 🔴 = 0, с весом вопроса. 🟢 от 75 %, 🟡 40–75 % или ответы противоположны (🟢 против 🔴 / флага) на вопросе с красным флагом, 🔴 ниже 40 % или хоть один «красный флаг», ⚫ — никто не ответил. Нейтральный стоп-ответ («Меня не было») = «не был на собрании»: такой человек в рейтинг не входит, в сводке показан отдельно. Видно в карточке собрания и в «Дне РОПа» Большого брата.</p>
          </div>
        </details>

        {q.error && <p className="rounded-lg bg-[var(--color-negative)]/10 p-3 text-sm text-[var(--color-negative)]">{q.error.message === 'Forbidden' ? 'Шаблоны опросов правят администраторы.' : q.error.message}</p>}
        {q.isLoading && <div className="h-24 max-w-3xl animate-pulse rounded-xl bg-[var(--color-bg-surface)]" aria-label="Загружаю" />}
        {q.data && !q.data.ready && (
          <p className="flex max-w-3xl items-start gap-2 rounded-lg bg-[var(--color-warning)]/10 p-3 text-sm text-[var(--color-text)]">
            <AlertTriangle size={16} className="mt-0.5 shrink-0 text-[var(--color-warning)]" aria-hidden />
            Опросы ещё не включены на этом сервере: нужна миграция 307.
          </p>
        )}
        {q.data?.ready && !q.data.channelEnabled && (
          <p className="flex max-w-3xl items-start gap-2 rounded-lg bg-[var(--color-warning)]/10 p-3 text-sm text-[var(--color-text)]">
            <AlertTriangle size={16} className="mt-0.5 shrink-0 text-[var(--color-warning)]" aria-hidden />
            <span>Функция бота «Задачник: опрос после планёрки» выключена — шаблоны можно готовить, но вопросы не уходят. Включается в «Настройки → Боты → Аналитик».</span>
          </p>
        )}

        {editing !== null && (editing === 'new' || current) ? (
          <TemplateEditor key={String(editing)} pending={save.isPending} error={err}
            initial={current ? { title: current.title, respondents: current.respondents, delayMin: current.delayMin, questions: current.questions, active: current.active } : EMPTY}
            onSave={t => save.mutate(t)} onCancel={() => { setEditing(null); setErr(null); }} />
        ) : (
          <>
            {err && <div role="alert" className="max-w-3xl rounded-lg bg-[var(--color-negative)]/10 p-3 text-sm text-[var(--color-negative)]">{err}</div>}
            {q.data?.ready && list.length === 0 && (
              <div className="max-w-3xl rounded-xl border border-dashed border-[var(--color-border)] px-4 py-8 text-center text-sm text-[var(--color-text-muted)]">Шаблонов пока нет</div>
            )}
            <div className="grid min-w-0 max-w-5xl grid-cols-1 gap-2.5 lg:grid-cols-2">
              {list.map(t => (
                <TemplateCard key={t.id} t={t} busy={archive.isPending} onEdit={() => { setErr(null); setEditing(t.id); }} onArchive={() => archive.mutate(t)} />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
