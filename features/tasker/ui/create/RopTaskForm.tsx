'use client';
// «Задача РОПу» (отзыв руководителей 17.12) — третий вид в «Поставить задачу». Поток как «Назначить» в БЧ: выбрал РОПа,
// написал (шаблон + своё), срок (общий пикер срока БЧ/Задачника, по умолчанию — конец следующего рабочего дня), «Поставить».
// Менеджеров, длительности, пары «срок / контрольная дата», записи на обучение, цели и снимка по менеджерам — нет.
// Показатель / товарная группа — по желанию: сервер кладёт цифры отдела РОПа за период в описание задачи.
// Контракт — features/tasker/ropTask.ts, движок — engine/ropTask.ts.
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ExternalLink } from 'lucide-react';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { DeadlineField } from '@/components/task-window/DeadlineField';
import { END_OF_DAY } from '@/components/task-window/deadline';
import { TASKER_METRIC_GROUP_LABELS, TASKER_ROP_TOPIC_ID, isServiceTopicKind, type TaskerMetric } from '@/features/tasker/types';
import { nextWorkdayYmd } from '@/features/tasker/logistTask';
import type { RopTaskOptionsResponse, RopTaskRequest, RopTaskResponse } from '@/features/tasker/ropTask';
import { fetchTemplates, TaskerApiError } from './api';
import { renderTemplateBody, templateToBitrix } from '../templates/templateBody';
import { TASKS_KEY } from '../shared/api';

const INPUT = 'min-h-11 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 text-base text-[var(--color-text)] outline-none focus:border-[var(--color-accent)] disabled:opacity-50 sm:text-sm';

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new TaskerApiError(body?.error ?? `Ошибка ${res.status}`, res.status, body?.code);
  return body as T;
}
export const fetchRopTaskOptions = () => call<RopTaskOptionsResponse>('/api/tasker/rop-task');
const postRopTask = (req: RopTaskRequest) => call<RopTaskResponse>('/api/tasker/rop-task', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(req),
});
export const ROP_OPTIONS_KEY = ['tasker', 'rop-task-options'] as const;

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmtPeriod = (s: string) => `${s.slice(8, 10)}.${s.slice(5, 7)}`;
const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}${Math.random()}`).replace(/[^\w]/g, '').slice(0, 24);

function Field({ label, hint, children }: { label: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-xs font-semibold text-[var(--color-text-muted)]">{label}</span>
      {children}
      {hint && <span className="text-[11px] leading-snug text-[var(--color-text-muted)]">{hint}</span>}
    </div>
  );
}

export function RopTaskForm({ metrics, onClose, banner }: { metrics: TaskerMetric[]; onClose: () => void; banner?: React.ReactNode }) {
  const qc = useQueryClient();
  const optsQ = useQuery({ queryKey: ROP_OPTIONS_KEY, queryFn: fetchRopTaskOptions, staleTime: 5 * 60_000, retry: false });
  const [ropId, setRopId] = useState('');
  const [templateChoice, setTemplateChoice] = useState('');
  const [extra, setExtra] = useState('');
  const [templateOpen, setTemplateOpen] = useState(false);
  const [metricId, setMetricId] = useState('');
  const today = ymd(new Date());
  const [periodFrom, setPeriodFrom] = useState(`${today.slice(0, 8)}01`);
  const [periodTo, setPeriodTo] = useState(today);
  const [deadline, setDeadline] = useState(() => `${nextWorkdayYmd()}T${END_OF_DAY}`);
  const [clientKey, setClientKey] = useState(newKey);
  const [result, setResult] = useState<RopTaskResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const ropOptions = useMemo<SearchSelectOption[]>(() => (optsQ.data?.options ?? []).map(o => ({
    value: o.id, label: o.name, hint: o.hint,
    group: o.mine ? 'Ваши РОПы' : o.role === 'director' ? 'Директора отделов' : 'РОПы',
  })), [optsQ.data]);
  const topicOptions = useMemo<SearchSelectOption[]>(() => metrics
    .filter(m => m.active !== false && !isServiceTopicKind(m.kind))
    .map(m => m.kind === 'product_group'
      ? { value: m.id, label: m.label, group: 'Товарные группы', hint: m.pgMeasure === 'share' ? 'Доля в продажах' : 'Сумма продаж группы' }
      : { value: m.id, label: m.label, group: 'Показатели', hint: TASKER_METRIC_GROUP_LABELS[m.group] }), [metrics]);

  // Шаблоны — служебная тема «Задачи РОПу» в «Задачник → Шаблоны» (как у задач по сделке); первый — по умолчанию.
  const templatesQ = useQuery({ queryKey: ['tasker', 'templates', TASKER_ROP_TOPIC_ID], queryFn: () => fetchTemplates(TASKER_ROP_TOPIC_ID), staleTime: 5 * 60_000, retry: false });
  const templates = useMemo(() => templatesQ.data?.templates ?? [], [templatesQ.data]);
  const template = templateChoice === 'none' ? null
    : templates.find(t => String(t.id) === templateChoice) ?? (templateChoice === '' ? templates[0] ?? null : null);
  const body = [template ? templateToBitrix(template.body) : '', extra.trim()].filter(Boolean).join('\n\n');
  const periodOk = !!periodFrom && !!periodTo && periodFrom <= periodTo;

  const mutation = useMutation({
    mutationFn: postRopTask,
    onMutate: () => setErr(null),
    onSuccess: res => { setResult(res); qc.invalidateQueries({ queryKey: [TASKS_KEY] }); },
    onError: (e: unknown) => setErr(e instanceof TaskerApiError && e.code === 'not_configured' ? e.message : e instanceof Error ? e.message : 'Не удалось поставить задачу'),
  });

  const problems: string[] = [];
  if (!ropId) problems.push('выберите РОПа');
  if (!body.trim()) problems.push('напишите, что сделать');
  if (!deadline) problems.push('укажите срок');
  if (metricId && !periodOk) problems.push('проверьте период');
  const canSubmit = !problems.length && !mutation.isPending;
  const ropName = ropOptions.find(o => o.value === ropId)?.label ?? '';

  if (result) {
    return (
      <div className="flex min-h-full flex-col gap-4 p-4">
        <div className="flex items-start gap-2 text-[var(--color-text)]">
          <CheckCircle2 size={20} className="mt-0.5 shrink-0 text-[var(--color-positive)]" aria-hidden />
          <div className="min-w-0">
            <p className="font-semibold">{result.duplicate ? 'Эта задача уже поставлена' : 'Задача поставлена'} — {result.ropName}</p>
            <p className="text-[13px] text-[var(--color-text-secondary)]">РОП сдаёт её с отчётом «Что сделано», принимаете вы. Задача — во вкладке «РОПы».</p>
          </div>
        </div>
        {result.warning && <p className="rounded-lg bg-[var(--color-warning)]/10 px-3 py-2 text-[13px] text-[var(--color-text)]">{result.warning}</p>}
        <div className="flex flex-wrap gap-2">
          <a href={`/tasker?task=${result.taskerTaskId}`} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--color-border)] px-4 text-sm font-medium text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]">
            Открыть задачу <ExternalLink size={14} aria-hidden />
          </a>
          <button type="button" onClick={() => { setResult(null); setExtra(''); setClientKey(newKey()); }}
            className="min-h-11 rounded-lg border border-[var(--color-border)] px-4 text-sm font-medium text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]">
            Ещё задачу
          </button>
          <button type="button" onClick={onClose} className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 text-sm font-semibold text-[var(--color-text-inverse)]">Готово</button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-full flex-col">
      <div className="flex flex-col gap-4 p-4">
        {banner}
        {optsQ.error && <p className="text-[13px] text-[var(--color-negative)]">Не загрузился список РОПов: {(optsQ.error as Error).message}</p>}

        <Field label="РОП" hint="Задача — на него: исполнитель РОП, постановщик — вы. Менеджеров выбирать не нужно">
          <SearchSelect searchable options={ropOptions} value={ropId} onChange={setRopId}
            placeholder={optsQ.isLoading ? 'Загрузка…' : 'Выберите РОПа'} ariaLabel="РОП" className="w-full sm:max-w-[calc(50%-8px)]" disabled={optsQ.isLoading} />
        </Field>

        <Field label="Что сделать" hint="Вариант текста и ваше дополнение уходят в задачу Битрикса и первым сообщением в её чат. Варианты правят в «Задачник → Шаблоны» → «Задача РОПу»">
          {templates.length > 0 && (
            <SearchSelect
              options={[...templates.map(t => ({ value: String(t.id), label: t.title })), { value: 'none', label: 'Без шаблона — только своё' }]}
              value={template ? String(template.id) : 'none'}
              onChange={v => { setTemplateChoice(v); setTemplateOpen(false); }}
              placeholder="Вариант текста" ariaLabel="Вариант текста" className="w-full" />
          )}
          {template && (
            <div className="min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-hover)]/40 p-3">
              <div className={`whitespace-pre-wrap break-words text-sm leading-relaxed text-[var(--color-text)] ${templateOpen ? '' : 'line-clamp-4'}`}>{renderTemplateBody(template.body)}</div>
              {(template.body.length > 200 || template.body.split('\n').length > 4) && (
                <button type="button" onClick={() => setTemplateOpen(o => !o)} className="mt-1 min-h-8 text-xs text-[var(--color-accent)] hover:underline">
                  {templateOpen ? 'Свернуть' : 'Показать целиком'}
                </button>
              )}
            </div>
          )}
          <textarea value={extra} rows={template ? 3 : 5} onChange={e => setExtra(e.target.value)}
            aria-label={template ? 'Дописать своё' : 'Что сделать'}
            placeholder={template ? 'Дописать своё (необязательно)…' : 'Например: продажи газобетона в отделе упали на 20 % — разберитесь с менеджерами и пришлите план'}
            className={`${INPUT} ${template ? 'min-h-[80px]' : 'min-h-[110px]'} resize-y py-2 leading-snug`} />
        </Field>

        <Field label="Показатель или товарная группа (необязательно)"
          hint={metricId ? `Цифры отдела РОПа за ${fmtPeriod(periodFrom)} – ${fmtPeriod(periodTo)} (итог отдела и по менеджерам) уйдут в описание задачи. Без замера и вердикта` : 'Если задача про просевший показатель — его цифры по отделу РОПа попадут в описание'}>
          <SearchSelect searchable options={topicOptions} value={metricId} onChange={setMetricId}
            allLabel="Без показателя" ariaLabel="Показатель" className="w-full sm:max-w-[calc(50%-8px)]" />
        </Field>
        {metricId && (
          <div className="grid grid-cols-2 gap-3 sm:max-w-[calc(50%-8px)]">
            <Field label="Цифры с"><input type="date" value={periodFrom} max={periodTo} onChange={e => setPeriodFrom(e.target.value)} className={INPUT} /></Field>
            <Field label="по"><input type="date" value={periodTo} min={periodFrom} onChange={e => setPeriodTo(e.target.value)} className={INPUT} /></Field>
          </div>
        )}

        <DeadlineField label="Срок задачи" value={deadline} onChange={setDeadline} />

        {err && <p role="alert" className="text-[13px] leading-snug text-[var(--color-negative)]">{err}</p>}
      </div>

      <div className="sticky bottom-0 mt-auto flex flex-col gap-2 border-t border-[var(--color-border)] bg-[var(--color-bg-overlay)] p-4 [backdrop-filter:var(--glass-blur)] sm:flex-row sm:items-center">
        <span className="min-w-0 flex-1 text-xs text-[var(--color-text-muted)]">
          {problems.length ? `Осталось: ${problems.join(', ')}` : `Исполнитель — ${ropName}; задача уйдёт в Битрикс, проект «Задачник», принимаете вы`}
        </span>
        <div className="flex gap-2">
          <button type="button" onClick={onClose}
            className="min-h-11 flex-1 rounded-lg border border-[var(--color-border)] px-4 text-sm font-medium text-[var(--color-text)] hover:bg-[var(--color-bg-hover)] sm:flex-none">
            Отмена
          </button>
          <button type="button" disabled={!canSubmit}
            onClick={() => mutation.mutate({
              ropBitrixId: ropId, body: body.trim(), templateId: template?.id ?? null,
              metricId: metricId || null, period: metricId ? { from: periodFrom, to: periodTo } : null, deadline, clientKey,
            })}
            className="min-h-11 flex-1 rounded-lg bg-[var(--color-accent)] px-4 text-sm font-semibold text-[var(--color-text-inverse)] disabled:opacity-50 sm:flex-none">
            {mutation.isPending ? 'Ставлю…' : 'Поставить задачу'}
          </button>
        </div>
      </div>
    </div>
  );
}
