'use client';
// «Задача РОПу» (отзыв руководителей 17.12) — третий вид в «Поставить задачу». Поток как «Назначить» в БЧ: выбрал РОПа,
// написал (шаблон + своё), срок (общий пикер срока БЧ/Задачника, по умолчанию — конец следующего рабочего дня), «Поставить».
// Менеджеров, длительности, пары «срок / контрольная дата», записи на обучение, цели и снимка по менеджерам — нет.
// Показатель / товарная группа — по желанию: сервер кладёт цифры отдела РОПа за период в описание задачи.
// «Задача по товару» (встреча 17.12): выбрана товарная группа (открыли из товарного отчёта или выбрали в поле) — сверху
// «Кому»: РОПу / Логисту (руководители логистики первыми) / Директору по продажам; шаблоны — свой раздел «Задача по
// товару»; цифры строки отчёта, откуда открыли, уходят в описание.
// Контракт — features/tasker/ropTask.ts, движок — engine/ropTask.ts.
import { TemplatesButton } from '@/components/templates/TemplatesPicker';
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ExternalLink } from 'lucide-react';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { DeadlineField } from '@/components/task-window/DeadlineField';
import { END_OF_DAY } from '@/components/task-window/deadline';
import { TASKER_METRIC_GROUP_LABELS, TASKER_PRODUCT_TASK_TOPIC_ID, TASKER_ROP_TOPIC_ID, isServiceTopicKind, type TaskerMetric } from '@/features/tasker/types';
import { nextWorkdayYmd } from '@/features/tasker/logistTask';
import { ROP_RECIPIENT_LABELS, type RopReportFigures, type RopTaskOptionsResponse, type RopTaskRecipient, type RopTaskRequest, type RopTaskResponse } from '@/features/tasker/ropTask';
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

/** Открыли из строки отчёта: тема группы (pg_<id>_amount или готовая), период и цифры строки.
 *  metricId '' — строка не товарная группа (источник, период, отдел — встреча 21.12 «из любого уровня отчёта»):
 *  обычная «Задача РОПу» с цифрами строки в описании, без темы. */
export interface RopProductContext {
  metricId: string;
  label: string;
  period?: { from: string; to: string };
  figures: RopReportFigures | null;
}

const RECIPIENTS: RopTaskRecipient[] = ['rop', 'logist', 'director'];
const PERSON_LABEL: Record<RopTaskRecipient, string> = { rop: 'РОП', logist: 'Логист', director: 'Директор по продажам' };

export function RopTaskForm({ metrics, onClose, banner, product }: { metrics: TaskerMetric[]; onClose: () => void; banner?: React.ReactNode; product?: RopProductContext | null }) {
  const qc = useQueryClient();
  const optsQ = useQuery({ queryKey: ROP_OPTIONS_KEY, queryFn: fetchRopTaskOptions, staleTime: 5 * 60_000, retry: false });
  const [recipient, setRecipient] = useState<RopTaskRecipient>('rop');
  const [ropId, setRopId] = useState('');
  const [templateChoice, setTemplateChoice] = useState('');
  const [extra, setExtra] = useState('');
  const [templateOpen, setTemplateOpen] = useState(false);
  const [metricId, setMetricId] = useState(product?.metricId ?? '');
  const today = ymd(new Date());
  const [periodFrom, setPeriodFrom] = useState(product?.period?.from ?? `${today.slice(0, 8)}01`);
  const [periodTo, setPeriodTo] = useState(product?.period?.to ?? today);
  const [deadline, setDeadline] = useState(() => `${nextWorkdayYmd()}T${END_OF_DAY}`);
  const [clientKey, setClientKey] = useState(newKey);
  const [result, setResult] = useState<RopTaskResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const topicOptions = useMemo<SearchSelectOption[]>(() => {
    const out: SearchSelectOption[] = metrics
      .filter(m => m.active !== false && !isServiceTopicKind(m.kind))
      .map(m => m.kind === 'product_group'
        ? { value: m.id, label: m.label, group: 'Товарные группы', hint: m.pgMeasure === 'share' ? 'Доля в продажах' : 'Сумма продаж группы' }
        : { value: m.id, label: m.label, group: 'Показатели', hint: TASKER_METRIC_GROUP_LABELS[m.group] });
    // Группа из отчёта без своей темы (pg_<id>_amount) — тема заведётся при постановке.
    if (product?.metricId && !out.some(o => o.value === product.metricId)) out.unshift({ value: product.metricId, label: product.label, group: 'Товарные группы', hint: 'Сумма продаж группы' });
    return out;
  }, [metrics, product]);
  // «Задача по товару»: выбрана товарная группа → сверху «Кому» (РОПу / Логисту / Директору по продажам).
  const productMode = !!metricId && (topicOptions.find(o => o.value === metricId)?.group === 'Товарные группы' || /^pg_\d+_/.test(metricId));
  const who: RopTaskRecipient = productMode ? recipient : 'rop';
  const ropOptions = useMemo<SearchSelectOption[]>(() => {
    if (who === 'logist') return (optsQ.data?.logists ?? []).map(o => ({ value: o.id, label: o.name, hint: o.hint }));
    if (who === 'director') return (optsQ.data?.salesDirectors ?? []).map(o => ({ value: o.id, label: o.name, hint: o.hint }));
    return (optsQ.data?.options ?? []).map(o => ({
      value: o.id, label: o.name, hint: o.hint,
      group: o.mine ? 'Ваши РОПы' : o.role === 'director' ? 'Директора отделов' : 'РОПы',
    }));
  }, [optsQ.data, who]);
  // РОП по умолчанию (встреча 21.12, «исполнителя предложить»): если «ваш» РОП ровно один (вы директор одного отдела) —
  // подставляем его; поле остаётся редактируемым. Несколько своих или ни одного — выбираете сами.
  const mineOnly = who === 'rop' ? (optsQ.data?.options ?? []).filter(o => o.mine) : [];
  const defaultRop = mineOnly.length === 1 ? mineOnly[0].id : '';
  useEffect(() => { if (!ropId && defaultRop) setRopId(defaultRop); }, [defaultRop]); // eslint-disable-line react-hooks/exhaustive-deps
  // Цифры строки отчёта — пока выбрана та же группа, что в строке.
  const reportFigures = product?.figures && metricId === product.metricId ? product.figures : null;

  // Шаблоны — служебная тема «Задачи РОПу» в «Задачник → Шаблоны» (как у задач по сделке); первый — по умолчанию.
  // «Задача по товару» — свой раздел (миграция 334); пока он пуст — варианты «Задачи РОПу».
  const ropTplQ = useQuery({ queryKey: ['tasker', 'templates', TASKER_ROP_TOPIC_ID], queryFn: () => fetchTemplates(TASKER_ROP_TOPIC_ID), staleTime: 5 * 60_000, retry: false });
  const productTplQ = useQuery({ queryKey: ['tasker', 'templates', TASKER_PRODUCT_TASK_TOPIC_ID], queryFn: () => fetchTemplates(TASKER_PRODUCT_TASK_TOPIC_ID), staleTime: 5 * 60_000, retry: false, enabled: productMode });
  const productTpl = productTplQ.data?.templates ?? [];
  const templates = useMemo(() => (productMode && productTpl.length ? productTpl : ropTplQ.data?.templates ?? []), [productMode, productTpl, ropTplQ.data]);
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
  if (!ropId) problems.push(who === 'logist' ? 'выберите логиста' : who === 'director' ? 'выберите директора' : 'выберите РОПа');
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
            <p className="text-[13px] text-[var(--color-text-secondary)]">
              {who === 'logist' ? 'Логист' : who === 'director' ? 'Директор' : 'РОП'} сдаёт её с отчётом «Что сделано», принимаете вы. Задача — во вкладке «{who === 'logist' ? 'Логистика' : 'РОПы'}».
            </p>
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

        {productMode && (
          <Field label="Кому задача по товару">
            <div role="radiogroup" aria-label="Кому задача по товару" className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
              {RECIPIENTS.map(r => (
                <button key={r} type="button" role="radio" aria-checked={who === r} onClick={() => { if (r !== who) { setRecipient(r); setRopId(''); } }}
                  className={`min-h-11 rounded-lg border px-3 text-sm font-medium ${who === r
                    ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-text-inverse)]'
                    : 'border-[var(--color-border)] bg-[var(--color-bg-surface)] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`}>
                  {ROP_RECIPIENT_LABELS[r]}
                </button>
              ))}
            </div>
          </Field>
        )}

        <Field label={PERSON_LABEL[who]} hint={who === 'logist' ? 'Руководители логистики — первыми. Задача — во вкладке «Логистика», постановщик — вы'
          : who === 'director' ? 'Роль «Директор» и директора из настроек Задачника. Задача — во вкладке «РОПы», постановщик — вы'
          : 'Задача — на него: исполнитель РОП, постановщик — вы. Менеджеров выбирать не нужно'}>
          <SearchSelect key={who} searchable options={ropOptions} value={ropId} onChange={setRopId}
            placeholder={optsQ.isLoading ? 'Загрузка…' : who === 'logist' ? 'Выберите логиста' : who === 'director' ? 'Выберите директора' : 'Выберите РОПа'}
            ariaLabel={PERSON_LABEL[who]} className="w-full sm:max-w-[calc(50%-8px)]" disabled={optsQ.isLoading} />
        </Field>

        <Field label="Что сделать" hint={`Вариант текста и ваше дополнение уходят в задачу Битрикса и первым сообщением в её чат. Варианты правят в «Задачник → Шаблоны» → «${productMode && productTpl.length ? 'Задача по товару' : 'Задача РОПу'}»`}>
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
          <TemplatesButton onInsert={t => setExtra((extra.trim() ? `${extra.trimEnd()}\n${t}` : t))} />
          <textarea value={extra} rows={template ? 3 : 5} onChange={e => setExtra(e.target.value)}
            aria-label={template ? 'Дописать своё' : 'Что сделать'}
            placeholder={template ? 'Дописать своё (необязательно)…' : productMode ? 'Например: продажи группы упали на 20 % — проверьте цены и наличие, пришлите план' : 'Например: продажи газобетона в отделе упали на 20 % — разберитесь с менеджерами и пришлите план'}
            className={`${INPUT} ${template ? 'min-h-[80px]' : 'min-h-[110px]'} resize-y py-2 leading-snug`} />
        </Field>

        <Field label={productMode ? 'Товарная группа' : 'Показатель или товарная группа (необязательно)'}
          hint={reportFigures ? 'Цифры из строки отчёта (ниже) уйдут в описание задачи. Без замера и вердикта'
            : metricId && who === 'rop' ? `Цифры отдела РОПа за ${fmtPeriod(periodFrom)} – ${fmtPeriod(periodTo)} (итог отдела и по менеджерам) уйдут в описание задачи. Без замера и вердикта`
            : metricId ? 'Группа попадёт в заголовок и теги задачи. Без замера и вердикта'
            : 'Выберите товарную группу — появится «Кому»: РОПу, логисту или директору по продажам. Показатель — его цифры по отделу РОПа попадут в описание'}>
          <SearchSelect searchable options={topicOptions} value={metricId} onChange={v => { setMetricId(v); if (!v) { setRecipient('rop'); setRopId(''); } }}
            allLabel="Без показателя" ariaLabel="Показатель" className="w-full sm:max-w-[calc(50%-8px)]" />
        </Field>
        {reportFigures && (
          <div className="min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-hover)]/40 p-3 text-[13px]">
            <p className="mb-1 font-semibold text-[var(--color-text)]">Цифры из отчёта{reportFigures.source ? ` · ${reportFigures.source}` : ''}</p>
            <ul className="flex flex-col gap-0.5 text-[var(--color-text-secondary)]">
              {reportFigures.rows.map(r => <li key={r.label} className="flex min-w-0 justify-between gap-3"><span className="min-w-0 truncate">{r.label}</span><span className="shrink-0 font-medium tabular-nums text-[var(--color-text)]">{r.value}</span></li>)}
            </ul>
          </div>
        )}
        {metricId && who === 'rop' && !reportFigures && (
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
              ropBitrixId: ropId, recipient: who, reportFigures, body: body.trim(), templateId: template?.id ?? null,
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
