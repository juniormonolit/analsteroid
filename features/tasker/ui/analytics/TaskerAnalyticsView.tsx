'use client';
// Вкладка «Аналитика» Задачника (ТЗ 2026-12-08_unify-kanbans.md, «Решения владельца» п.2 — «кто сколько поставил задач,
// выполнил и какие показатели у кого выросли или не выросли»). GET /api/tasker/analytics → TaskerAnalyticsResponse.
// Самодостаточный компонент: свой период и фильтры (в URL с префиксом «a»), плитки-итоги, три среза; клик по числу —
// список задач, клик по задаче — ?task=<id> (или onOpenTask). Доступ — у кого право «ставить задачи» (useCanAssignTasks).
// Подключение: <TaskerAnalyticsView mock={mock} /> во вкладке «Аналитика» TaskerPage.
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowRight, ArrowUp, Minus } from 'lucide-react';
import { stringParam, useUrlState } from '@/lib/hooks/useUrlState';
import { SearchSelect } from '@/components/ui/SearchSelect';
import { SearchMultiSelect } from '@/components/ui/SearchMultiSelect';
import { Modal } from '@/components/ui/Modal';
import type {
  AnaEffectRow, AnaExecutorBy, AnaTaskBrief, TaskerAnalyticsResponse,
} from '../../analyticsTypes';
import { isMeasuredKind, TASKER_KIND_LABELS, TASKER_STATUS_LABELS, type TaskerMetric } from '../../types';
import { mockTaskerAnalytics } from './mock';

const FIELD = 'min-h-11 min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 text-base text-[var(--color-text)] outline-none focus:border-[var(--color-border-focus)] sm:text-sm';
const TZ = 'Europe/Moscow';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const mskYmd = (ms: number) => new Date(ms).toLocaleString('sv-SE', { timeZone: TZ }).slice(0, 10);
const nf = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const share = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');
const fmtD = (iso: string) => new Date(iso).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', timeZone: TZ });
function fmtValue(v: number | null, format: TaskerMetric['format']): string {
  if (v === null || !Number.isFinite(v)) return 'нет данных';
  if (format === 'percent') return `${nf.format(v)}%`;
  if (format === 'money') return `${Math.round(v).toLocaleString('ru-RU')} ₽`;
  return nf.format(v);
}
const fmtHours = (h: number | null) => (h === null ? 'нет данных' : h < 24 ? `${nf.format(h)} ч` : `${nf.format(h / 24)} дн`);
const shortName = (n: string) => { const [f, i] = n.trim().split(/\s+/); return i ? `${f} ${i[0]}.` : f; };
const csv = (v: string) => (v ? v.split(',').filter(Boolean) : []);

type ListReq = { title: string; ids: number[] };
type EffBy = 'manager' | 'topic' | 'kind';

export function TaskerAnalyticsView({ mock = false, onOpenTask }: { mock?: boolean; onOpenTask?: (id: number) => void }) {
  const def = useMemo(() => { const to = mskYmd(Date.now()); return { to, from: mskYmd(Date.now() - 29 * 86_400_000), from90: mskYmd(Date.now() - 89 * 86_400_000) }; }, []);
  const [fromRaw, setFrom] = useUrlState('afrom', stringParam(''));
  const [toRaw, setTo] = useUrlState('ato', stringParam(''));
  const [rop, setRop] = useUrlState('arop', stringParam(''));
  const [mgrRaw, setMgr] = useUrlState('amgr', stringParam(''));
  const [topicRaw, setTopic] = useUrlState('atopic', stringParam(''));
  const [kind, setKind] = useUrlState('akind', stringParam(''));
  const [byRaw, setBy] = useUrlState('aby', stringParam(''));
  const [effRaw, setEff] = useUrlState('aeff', stringParam(''));
  const [, setTaskParam] = useUrlState('task', { ...stringParam(''), mode: 'push' });
  const from = DAY.test(fromRaw) ? fromRaw : def.from;
  const to = DAY.test(toRaw) ? toRaw : def.to;
  const by: AnaExecutorBy = byRaw === 'executor' ? 'executor' : 'manager';
  const effBy: EffBy = effRaw === 'topic' || effRaw === 'kind' ? effRaw : 'manager';
  const managers = csv(mgrRaw);
  const topics = csv(topicRaw);
  const [list, setList] = useState<ListReq | null>(null);

  const qs = new URLSearchParams({ from, to });
  if (rop) qs.set('rop', rop);
  if (managers.length) qs.set('managers', managers.join(','));
  if (topics.length) qs.set('topics', topics.join(','));
  if (kind) qs.set('kind', kind);
  if (by === 'executor') qs.set('by', 'executor');
  const { data, error, isLoading, isFetching } = useQuery<TaskerAnalyticsResponse, Error>({
    queryKey: ['tasker-analytics', mock ? 'mock' : '', qs.toString()],
    queryFn: async () => {
      if (mock) return mockTaskerAnalytics({ from, to, rop, managers, topics, kind, by });
      const r = await fetch(`/api/tasker/analytics?${qs}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return j as TaskerAnalyticsResponse;
    },
    staleTime: 60_000,
    placeholderData: prev => prev,
  });

  const filtersActive = !!(rop || managers.length || topics.length || kind);
  const resetFilters = () => { setRop(''); setMgr(''); setTopic(''); setKind(''); };
  const open = (title: string, ids: number[]) => { if (ids.length) setList({ title, ids }); };
  const openTask = (id: number) => { setList(null); if (onOpenTask) onOpenTask(id); else setTaskParam(String(id)); };

  const opts = data?.options;
  const t = data?.totals;
  const eff = t?.effect;
  const effRows = data ? (effBy === 'topic' ? data.effect.byTopic : effBy === 'kind' ? data.effect.byKind : data.effect.byManager) : [];

  return (
    <div className="flex min-w-0 flex-col gap-4 px-4 pb-6 pt-3 sm:min-h-0 sm:flex-1 sm:overflow-y-auto sm:px-6">
      {/* ── период и фильтры */}
      <div className="flex min-w-0 flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-col gap-1 text-xs text-[var(--color-text-muted)]">Поставлена с
          <input type="date" value={from} max={to} onChange={e => setFrom(e.target.value)} className={`${FIELD} w-auto`} />
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-xs text-[var(--color-text-muted)]">по
          <input type="date" value={to} min={from} onChange={e => setTo(e.target.value)} className={`${FIELD} w-auto`} />
        </label>
        <div className="flex gap-1">
          <button type="button" onClick={() => { setFrom(''); setTo(''); }}
            className={`min-h-11 rounded-lg px-3 text-sm ${!fromRaw && !toRaw ? 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]' : 'text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]'}`}>30 дней</button>
          <button type="button" onClick={() => { setFrom(def.from90); setTo(''); }}
            className={`min-h-11 rounded-lg px-3 text-sm ${fromRaw === def.from90 && !toRaw ? 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]' : 'text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]'}`}>90 дней</button>
        </div>
        <div className="grid w-full min-w-0 grid-cols-2 gap-2 lg:flex lg:w-auto lg:flex-wrap">
          <SearchSelect ariaLabel="РОП" options={opts?.rops ?? []} value={rop} onChange={setRop} allLabel="Все РОПы" searchable className="w-full lg:w-52" />
          <SearchMultiSelect ariaLabel="Менеджеры" options={opts?.managers ?? []} value={managers} onChange={v => setMgr(v.join(','))} allLabel="Все менеджеры" className="w-full lg:w-56" />
          <SearchMultiSelect ariaLabel="Темы" options={opts?.topics ?? []} value={topics} onChange={v => setTopic(v.join(','))} allLabel="Все темы" className="w-full lg:w-56" />
          <SearchSelect ariaLabel="Тип задачи" options={opts?.kinds ?? []} value={kind} onChange={setKind} allLabel="Все типы" className="w-full lg:w-44" />
        </div>
        {filtersActive && (
          <button type="button" onClick={resetFilters} className="min-h-11 rounded-lg px-3 text-sm text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]">Сбросить</button>
        )}
        <p className="min-w-0 basis-full text-xs text-[var(--color-text-muted)]">
          Задачи, поставленные за период, в вашей зоне видимости. Клик по числу — список задач.
          {isFetching && data && ' Обновляю…'}
        </p>
      </div>

      {error && <div className="rounded-lg bg-[var(--color-bg-surface)] p-4 text-sm text-[var(--color-negative)]">{error.message}</div>}
      {isLoading && !data && !error && <div className="rounded-lg bg-[var(--color-bg-surface)] p-4 text-sm text-[var(--color-text-muted)]">Считаю…</div>}

      {data && t && eff && (t.created === 0 ? (
        <div className="rounded-lg bg-[var(--color-bg-surface)] p-4 text-sm text-[var(--color-text-muted)]">За период задач нет{filtersActive ? ' (с учётом фильтров)' : ''}.</div>
      ) : (
        <>
          {/* ── плитки-итоги */}
          <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-5">
            <Tile label="Поставлено" value={t.created} onClick={() => open('Поставлено', data.creators.flatMap(c => c.ids.created))} />
            <Tile label="Выполнено" value={t.done} hint={`${share(t.done, t.created)} от поставленных`} onClick={() => open('Выполнено', data.creators.flatMap(c => c.ids.done))} />
            <Tile label="В срок" value={t.onTime} hint={`${share(t.onTime, t.done)} выполненных`} onClick={() => open('Выполнено в срок', data.creators.flatMap(c => c.ids.onTime))} />
            <Tile label="Просрочено" value={t.overdue} tone={t.overdue ? 'neg' : undefined} onClick={() => open('Просрочено', data.creators.flatMap(c => c.ids.overdue))} />
            <Tile label="На доработку" value={t.returned} hint="задач возвращали" onClick={() => open('Возвращали на доработку', data.creators.flatMap(c => c.ids.returned))} />
            <Tile label="Без отчёта" value={t.noReport} tone={t.noReport ? 'neg' : undefined} onClick={() => open('Закрыто без отчёта', data.executors.flatMap(e => e.ids.noReport))} />
            <Tile label="Ср. приёмка" text={fmtHours(t.avgAcceptHours)} hint={t.accepted ? `по ${t.accepted} приёмкам` : 'сдано → принято'} onClick={t.accepted ? () => open('Принятые (время приёмки известно)', data.creators.flatMap(c => c.ids.accepted)) : undefined} />
            <Tile label="Показатель вырос" value={eff.up} tone={eff.up ? 'pos' : undefined} hint={`${share(eff.up, eff.up + eff.same + eff.down)} задач с данными`} onClick={() => open('Показатель вырос', eff.ids.up)} />
            <Tile label="Упал" value={eff.down} tone={eff.down ? 'neg' : undefined} hint={`не изменился — ${eff.same}`} onClick={() => open('Показатель упал', eff.ids.down)} />
            <Tile label="Цель достигнута" value={eff.goal} hint={`из ${eff.goal + eff.goalMissed} с целью и данными`} tone={eff.goal ? 'pos' : undefined} onClick={() => open('Цель достигнута', eff.ids.goal)} />
          </div>

          {/* ── постановщики */}
          <Section title="Постановщики" note="Кто ставит задачи и чем они заканчиваются. В срок — сдано не позже текущего срока задачи. Приёмка — от сдачи исполнителем до «Принять» (только задачи с контролем, где момент сдачи известен).">
            <div className="scroll-x rounded-xl border border-[var(--color-border)]">
              <table className="w-full min-w-[720px] text-sm">
                <thead className="bg-[var(--color-bg-surface)] text-xs text-[var(--color-text-muted)]">
                  <tr>
                    <Th first>Постановщик</Th><Th>Поставлено</Th><Th>Выполнено</Th><Th title="Доля — от выполненных">В срок</Th>
                    <Th title="Сдано после срока или не сдано, а срок прошёл">Просрочено</Th><Th title="Задач, которые возвращали; в скобках — всего возвратов">На доработку</Th><Th>Ср. приёмка</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.creators.map(c => {
                    const n = shortName(c.person.name);
                    return (
                      <tr key={c.person.id} className="border-t border-[var(--color-border)]">
                        <Td first>
                          <span className="block truncate" title={c.person.name}>{n}</span>
                          <span className="text-xs text-[var(--color-text-muted)]">{c.role === 'rop' ? 'РОП' : c.role === 'director' ? 'директор' : 'постановщик'}</span>
                        </Td>
                        <Td><Num v={c.created} onClick={() => open(`${n}: поставлено`, c.ids.created)} /></Td>
                        <Td><Num v={c.done} onClick={() => open(`${n}: выполнено`, c.ids.done)} /> <Pct a={c.done} b={c.created} /></Td>
                        <Td><Num v={c.onTime} onClick={() => open(`${n}: в срок`, c.ids.onTime)} /> <Pct a={c.onTime} b={c.done} /></Td>
                        <Td><Num v={c.overdue} neg onClick={() => open(`${n}: просрочено`, c.ids.overdue)} /></Td>
                        <Td><Num v={c.returned} onClick={() => open(`${n}: возвращали на доработку`, c.ids.returned)} />{c.returns > c.returned && <span className="text-xs text-[var(--color-text-muted)]"> ({c.returns})</span>}</Td>
                        <Td>{c.accepted
                          ? <button type="button" onClick={() => open(`${n}: принятые`, c.ids.accepted)} className="tap-target underline decoration-dotted underline-offset-2">{fmtHours(c.avgAcceptHours)}</button>
                          : <span className="text-xs text-[var(--color-text-muted)]">нет данных</span>}</Td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Section>

          {/* ── исполнители / менеджеры */}
          <Section
            title={by === 'executor' ? 'Исполнители' : 'Менеджеры'}
            note={by === 'executor' ? 'Кто делает задачу: РОП у практики, тренер у теории, менеджер у задачи по сделке.' : 'О ком задача — менеджер, чей показатель прокачивают.'}
            right={<Seg value={by} onChange={v => setBy(v === 'manager' ? '' : v)} items={[['manager', 'Менеджеры'], ['executor', 'Исполнители']]} label="Строки таблицы" />}>
            <div className="scroll-x rounded-xl border border-[var(--color-border)]">
              <table className="w-full min-w-[720px] text-sm">
                <thead className="bg-[var(--color-bg-surface)] text-xs text-[var(--color-text-muted)]">
                  <tr>
                    <Th first>{by === 'executor' ? 'Исполнитель' : 'Менеджер'}</Th><Th>Получено</Th><Th>Выполнено</Th><Th>В срок</Th>
                    <Th>Просрочено</Th><Th>На доработку</Th><Th title="Закрыто без отчёта «Что сделано» (задачи по сделке не считаются)">Без отчёта</Th><Th>Открыто</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.executors.map(e => {
                    const n = shortName(e.person.name);
                    return (
                      <tr key={e.person.id} className="border-t border-[var(--color-border)]">
                        <Td first><span className="block truncate" title={e.person.name}>{n}</span></Td>
                        <Td><Num v={e.received} onClick={() => open(`${n}: получено`, e.ids.received)} /></Td>
                        <Td><Num v={e.done} onClick={() => open(`${n}: выполнено`, e.ids.done)} /> <Pct a={e.done} b={e.received} /></Td>
                        <Td><Num v={e.onTime} onClick={() => open(`${n}: в срок`, e.ids.onTime)} /> <Pct a={e.onTime} b={e.done} /></Td>
                        <Td><Num v={e.overdue} neg onClick={() => open(`${n}: просрочено`, e.ids.overdue)} /></Td>
                        <Td><Num v={e.returned} onClick={() => open(`${n}: на доработку`, e.ids.returned)} /></Td>
                        <Td><Num v={e.noReport} neg onClick={() => open(`${n}: без отчёта`, e.ids.noReport)} /></Td>
                        <Td><Num v={e.open} onClick={() => open(`${n}: открыто`, e.ids.open)} /></Td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Section>

          {/* ── эффект */}
          <Section
            title="Эффект на показатель"
            note={`Задачи на показатель (теория и практика): «при постановке → сейчас» и цель. «Сейчас» — итог автозамера, если контрольная дата прошла (${eff.measured} из ${eff.tasks}), иначе текущее значение с дня постановки (предварительно). Изменение меньше 2 % — «не изменился», как у автозамера. «Нет данных» — значения при постановке или сейчас нет (мало данных или ещё не посчитано), это не ноль.`}
            right={<Seg value={effBy} onChange={v => setEff(v === 'manager' ? '' : v)} items={[['manager', 'Менеджер'], ['topic', 'Тема'], ['kind', 'Тип']]} label="Разбивка эффекта" />}>
            {eff.tasks === 0 ? (
              <div className="rounded-lg bg-[var(--color-bg-surface)] p-4 text-sm text-[var(--color-text-muted)]">Задач на показатель за период нет (только задачи по сделкам).</div>
            ) : (
              <div className="scroll-x rounded-xl border border-[var(--color-border)]">
                <table className="w-full min-w-[760px] text-sm">
                  <thead className="bg-[var(--color-bg-surface)] text-xs text-[var(--color-text-muted)]">
                    <tr>
                      <Th first>{effBy === 'topic' ? 'Тема' : effBy === 'kind' ? 'Тип' : 'Менеджер'}</Th><Th>Задач</Th>
                      <Th left>Доли (с данными)</Th><Th>Вырос</Th><Th>Не изм.</Th><Th>Упал</Th><Th>Нет данных</Th><Th title="Достигнута / из задач с целью и данными">Цель</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {effRows.map(r => <EffectTr key={r.key} r={r} name={effBy === 'manager' ? shortName(r.label) : r.label} open={open} />)}
                  </tbody>
                  <tfoot>
                    <EffectTr r={eff} name="Итого" open={open} total />
                  </tfoot>
                </table>
              </div>
            )}
          </Section>
        </>
      ))}

      <Modal open={!!list} onOpenChange={o => { if (!o) setList(null); }} title={list ? `${list.title} · ${list.ids.length}` : ''} desktopWidth="sm:max-w-2xl"
        bodyClassName="max-h-[70dvh] overflow-y-auto p-2 sm:p-3">
        {list && data && <TaskList ids={list.ids} tasks={data.tasks} onOpen={openTask} />}
      </Modal>
    </div>
  );
}

// ── мелкие куски ─────────────────────────────────────────────────────────────

function Section({ title, note, right, children }: { title: string; note?: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-[var(--color-text)]">{title}</h2>
        {right}
      </div>
      {note && <p className="text-xs text-[var(--color-text-muted)]">{note}</p>}
      {children}
    </section>
  );
}

function Seg<T extends string>({ value, onChange, items, label }: { value: T; onChange: (v: T) => void; items: [T, string][]; label: string }) {
  return (
    <div role="group" aria-label={label} className="flex max-w-full flex-wrap rounded-lg bg-[var(--color-bg-surface)] p-0.5">
      {items.map(([k, l]) => (
        <button key={k} type="button" aria-pressed={value === k} onClick={() => onChange(k)}
          className={`min-h-11 rounded-md px-3 text-sm ${value === k ? 'bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`}>{l}</button>
      ))}
    </div>
  );
}

function Tile({ label, value, text, hint, tone, onClick }: { label: string; value?: number; text?: string; hint?: string; tone?: 'pos' | 'neg'; onClick?: () => void }) {
  const color = tone === 'pos' ? 'text-[var(--color-positive)]' : tone === 'neg' ? 'text-[var(--color-negative)]' : 'text-[var(--color-text)]';
  const clickable = !!onClick && (value === undefined ? true : value > 0);
  const body = (
    <>
      <span className="text-xs text-[var(--color-text-muted)]">{label}</span>
      <span className={`text-2xl font-semibold tabular-nums ${color}`}>{text ?? value}</span>
      {hint && <span className="truncate text-xs text-[var(--color-text-muted)]">{hint}</span>}
    </>
  );
  const cls = 'flex min-h-11 min-w-0 flex-col items-start gap-0.5 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-3 text-left';
  return clickable
    ? <button type="button" onClick={onClick} className={`${cls} hover:border-[var(--color-border-strong)]`}>{body}</button>
    : <div className={cls}>{body}</div>;
}

function Th({ children, first, left, title }: { children: React.ReactNode; first?: boolean; left?: boolean; title?: string }) {
  return (
    <th scope="col" title={title} className={`whitespace-nowrap px-3 py-2 font-medium ${first ? 'sticky left-0 z-[1] bg-[var(--color-bg-surface)] text-left' : left ? 'text-left' : 'text-right'}`}>{children}</th>
  );
}

function Td({ children, first, total }: { children: React.ReactNode; first?: boolean; total?: boolean }) {
  return (
    <td className={`px-3 py-2 tabular-nums text-[var(--color-text)] ${first ? `sticky left-0 max-w-[11rem] text-left ${total ? 'bg-[var(--color-bg-surface)]' : 'bg-[var(--color-bg)]'}` : 'whitespace-nowrap text-right'}`}>{children}</td>
  );
}

function Num({ v, onClick, neg, pos }: { v: number; onClick: () => void; neg?: boolean; pos?: boolean }) {
  if (!v) return <span className="text-[var(--color-text-muted)]">0</span>;
  const color = neg ? 'text-[var(--color-negative)]' : pos ? 'text-[var(--color-positive)]' : '';
  return <button type="button" onClick={onClick} className={`tap-target tabular-nums underline decoration-dotted underline-offset-2 ${color}`}>{v}</button>;
}

const Pct = ({ a, b }: { a: number; b: number }) => (b && a ? <span className="text-xs text-[var(--color-text-muted)]">{share(a, b)}</span> : null);

function EffectTr({ r, name, open, total }: { r: AnaEffectRow; name: string; open: (title: string, ids: number[]) => void; total?: boolean }) {
  const known = r.up + r.same + r.down;
  const seg = (n: number, cls: string, title: string) => (n ? <span className={cls} style={{ width: `${(n / known) * 100}%` }} title={`${title}: ${n} (${share(n, known)})`} /> : null);
  return (
    <tr className={total ? 'border-t-2 border-[var(--color-border-strong)] bg-[var(--color-bg-surface)] font-semibold' : 'border-t border-[var(--color-border)]'}>
      <Td first total={total}><span className="block truncate" title={r.label}>{name}</span></Td>
      <Td><Num v={r.tasks} onClick={() => open(`${name}: задачи на показатель`, r.ids.tasks)} /></Td>
      <td className="px-3 py-2">
        {known ? (
          <div className="flex h-2.5 w-28 overflow-hidden rounded-full bg-[var(--color-border)]" aria-label={`Вырос ${share(r.up, known)}, не изменился ${share(r.same, known)}, упал ${share(r.down, known)}`}>
            {seg(r.up, 'bg-[var(--color-positive)]', 'Вырос')}
            {seg(r.same, 'bg-[var(--color-text-muted)] opacity-50', 'Не изменился')}
            {seg(r.down, 'bg-[var(--color-negative)]', 'Упал')}
          </div>
        ) : <span className="text-xs text-[var(--color-text-muted)]">нет данных</span>}
      </td>
      <Td><Num v={r.up} pos onClick={() => open(`${name}: вырос`, r.ids.up)} /> <Pct a={r.up} b={known} /></Td>
      <Td><Num v={r.same} onClick={() => open(`${name}: не изменился`, r.ids.same)} /> <Pct a={r.same} b={known} /></Td>
      <Td><Num v={r.down} neg onClick={() => open(`${name}: упал`, r.ids.down)} /> <Pct a={r.down} b={known} /></Td>
      <Td><Num v={r.nodata} onClick={() => open(`${name}: нет данных`, r.ids.nodata)} /></Td>
      <Td>{r.goal + r.goalMissed
        ? <><Num v={r.goal} pos onClick={() => open(`${name}: цель достигнута`, r.ids.goal)} /><span className="text-xs text-[var(--color-text-muted)]"> из </span><Num v={r.goal + r.goalMissed} onClick={() => open(`${name}: с целью и данными`, [...r.ids.goal, ...r.ids.goalMissed])} /></>
        : <span className="text-xs text-[var(--color-text-muted)]">нет данных</span>}</Td>
    </tr>
  );
}

const EFFECT_ICON = {
  up: <ArrowUp size={14} aria-label="вырос" className="text-[var(--color-positive)]" />,
  down: <ArrowDown size={14} aria-label="упал" className="text-[var(--color-negative)]" />,
  same: <Minus size={14} aria-label="не изменился" className="text-[var(--color-text-muted)]" />,
  nodata: null,
};

function TaskList({ ids, tasks, onOpen }: { ids: number[]; tasks: Record<string, AnaTaskBrief>; onOpen: (id: number) => void }) {
  const rows = [...new Set(ids)].map(id => tasks[String(id)]).filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <ul className="flex flex-col">
      {rows.map(t => (
        <li key={t.id} className="border-b border-[var(--color-border)] last:border-b-0">
          <button type="button" onClick={() => onOpen(t.id)} className="flex min-h-11 w-full min-w-0 flex-col gap-0.5 rounded-lg px-2 py-2 text-left hover:bg-[var(--color-bg-hover)]">
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--color-text)]">{t.title}</span>
              <span className="shrink-0 rounded bg-[var(--color-bg-surface)] px-1.5 py-0.5 text-xs text-[var(--color-text-muted)]">{TASKER_STATUS_LABELS[t.status] ?? t.status}</span>
            </span>
            <span className="min-w-0 truncate text-xs text-[var(--color-text-muted)]">
              {TASKER_KIND_LABELS[t.kind]} · {shortName(t.manager.name)} · поставил {shortName(t.creator.name)} {fmtD(t.createdAt)} · срок {fmtD(t.deadline)}
            </span>
            {isMeasuredKind(t.kind) && (
              <span className="flex min-w-0 flex-wrap items-center gap-1 text-xs tabular-nums text-[var(--color-text-secondary)]">
                {t.metricLabel}: {fmtValue(t.before, t.format)} <ArrowRight size={12} aria-hidden /> {fmtValue(t.now, t.format)}
                {t.nowSource === 'current' && <span className="text-[var(--color-text-muted)]">(сейчас)</span>}
                {t.effect && EFFECT_ICON[t.effect]}
                <span className="text-[var(--color-text-muted)]">· цель {t.target === null ? 'не задана' : fmtValue(t.target, t.format)}</span>
              </span>
            )}
          </button>
        </li>
      ))}
    </ul>
  );
}
