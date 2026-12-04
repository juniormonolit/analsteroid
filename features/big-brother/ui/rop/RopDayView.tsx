'use client';
// «Большой брат» → «РОПы» → «День РОПа» (собрание 26.11): «что сделал Руденко сегодня» за два клика — вкладка «РОПы»
// открывается на этом виде со списком руководителей за сегодня, клик по человеку — его день: итог одной строкой
// (каждое число — фильтр списка), события по времени со ссылками на задачу / сделку, команда за день, лента по минутам.
// GET /api/big-brother/rop/day?date&id → RopDayResponse. Состояние — в URL (?date, ?rop, ?ev), «назад» возвращает к списку.
// Собрание 30.11: «прочих действий в канбанах N» с подсказкой, из чего они; переключатель «События: по времени / по сделкам».
// Собрание 03.12: однотипные события подряд склеены в одну строку с раскрытием (foldRuns), автозадачи робота — отдельным
// серым числом, «не продано / брак» — отдельно от «проверил», собрания — отдельно от разборов, с опросом «ответили N из M».
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ExternalLink, Info } from 'lucide-react';
import { Popover } from '@/components/ui/Popover';
import { SearchSelect } from '@/components/ui/SearchSelect';
import { stringParam, useUrlState } from '@/lib/hooks/useUrlState';
import type { PeopleResponse, PersonDayResponse } from '../../engine/daily/types';
import type { RopDayDeal, RopDayItem, RopDayKind, RopDayPerson, RopDayResponse, RopDaySummary } from '../../engine/rop/types';
import { fmtMoney } from './format';
import { foldRuns, type FoldedItem } from '../../engine/rop/merge';
import { DateBar } from '../people/DateBar';
import { DayTimeline } from '../people/DayTimeline';
import { CARD, callsOf, dealsOf, fmtDateLong, fmtMin, fmtTime, tasksOf, todayMsk } from '../people/shared';
import { LightBadge, PollDetails } from '@/features/tasker/meetings/polls/ui/MeetingPollsBlock';
import type { PollOrganizerStats } from '@/features/tasker/meetings/polls/types';

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
  return j as T;
}

const KIND_DOT: Record<RopDayKind, string> = {
  task_set: 'bg-violet-500', training: 'bg-fuchsia-500', task_done: 'bg-slate-400', task_accept: 'bg-emerald-500',
  task_return: 'bg-orange-500', task_lost: 'bg-rose-500', meeting: 'bg-sky-500', gathering: 'bg-cyan-600',
  auto: 'bg-[var(--color-border-strong)]', kanban: 'bg-amber-400', calls: 'bg-teal-500',
};

/** Части итога дня: [ключ фильтра, текст]. Нулевые не показываются. */
function summaryParts(s: RopDaySummary): [RopDayKind, string][] {
  const out: [RopDayKind, string][] = [];
  if (s.set - s.training) out.push(['task_set', `поставил ${s.set - s.training}`]);
  if (s.training) out.push(['training', `на обучение ${s.training}`]);
  if (s.accepted) out.push(['task_accept', `проверил ${s.accepted}`]);
  if (s.done) out.push(['task_done', `закрыл ${s.done}`]);
  if (s.returned) out.push(['task_return', `вернул ${s.returned}`]);
  if (s.lost) out.push(['task_lost', `не продано / брак ${s.lost}`]);
  if (s.meetings) out.push(['meeting', `провёл ${s.meetings} ${plural(s.meetings, 'разбор', 'разбора', 'разборов')}${s.meetingMin ? ` (${fmtMin(s.meetingMin)})` : ''}`]);
  if (s.gatherings) out.push(['gathering', `${s.gatherings} ${plural(s.gatherings, 'собрание', 'собрания', 'собраний')}${s.gatheringMin ? ` (${fmtMin(s.gatheringMin)})` : ''}${s.pollAsked ? `, опрос: ответили ${s.pollAnswered} из ${s.pollAsked}` : ''}`]);
  if (s.calls) out.push(['calls', `${s.calls} ${plural(s.calls, 'звонок', 'звонка', 'звонков')}, ${fmtMin(s.callMin)}`]);
  if (s.kanban) out.push(['kanban', `прочих действий в канбанах ${s.kanban}`]);
  if (s.auto) out.push(['auto', `автозадачи робота ${s.auto}`]);
  return out;
}

function plural(n: number, one: string, few: string, many: string): string {
  const a = n % 100, b = n % 10;
  if (a >= 11 && a <= 14) return many;
  return b === 1 ? one : b >= 2 && b <= 4 ? few : many;
}

const weight = (s: RopDaySummary) => s.set + s.accepted + s.done + s.returned + s.lost + s.meetings * 2 + s.gatherings * 2 + s.kanban;

export function RopDayView() {
  const [dateRaw, setDate] = useUrlState('date', stringParam(''));
  const [rop, setRop] = useUrlState('rop', { ...stringParam(''), mode: 'push' });
  const date = dateRaw || todayMsk();
  const q = useQuery<RopDayResponse, Error>({
    queryKey: ['big-brother-rop-day', date, rop],
    queryFn: () => getJson(`/api/big-brother/rop/day?date=${date}${rop ? `&id=${rop}` : ''}`),
    staleTime: 60_000,
    placeholderData: prev => (prev?.date === date ? { ...prev, detail: prev.detail?.person.id === rop ? prev.detail : null } : undefined),
  });
  const d = q.data;
  const options = useMemo(() => (d?.rops ?? []).map(p => ({
    value: p.id, label: p.name, hint: [p.role, ...p.deptNames].filter(Boolean).join(' · '),
  })), [d]);

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {rop && (
          <button type="button" onClick={() => setRop('')}
            className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-[var(--color-border)] px-3 text-sm text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]">
            <ArrowLeft size={16} /> Все
          </button>
        )}
        <DateBar date={date} onChange={setDate} />
        <SearchSelect ariaLabel="Руководитель" options={options} value={rop} onChange={setRop} allLabel="Все руководители"
          searchable className="min-h-11 w-full max-w-full sm:w-72" />
      </div>
      {q.error && <div className={`${CARD} p-4 text-sm text-[var(--color-negative)]`}>{q.error.message}</div>}
      {q.isLoading && !d && <div className={`${CARD} p-4 text-sm text-[var(--color-text-muted)]`}>Собираю день руководителей…</div>}
      {d && d.failed.length > 0 && (
        <p className="text-xs text-[var(--color-negative)]">Не прочитались: {d.failed.join(', ')} — картина дня неполная.</p>
      )}
      {d && (rop
        ? (d.detail ? <RopDetail person={d.detail.person} items={d.detail.items} deals={d.detail.deals ?? []} date={date} notes={d.notes} pollStats={d.detail.pollStats ?? null} /> : q.isFetching
          ? <div className={`${CARD} p-4 text-sm text-[var(--color-text-muted)]`}>Собираю день…</div>
          : <div className={`${CARD} p-4 text-sm text-[var(--color-text-muted)]`}>Руководитель не найден.</div>)
        : <RopList rops={d.rops} date={date} onOpen={setRop} />)}
    </div>
  );
}

function RopList({ rops, date, onOpen }: { rops: RopDayPerson[]; date: string; onOpen: (id: string) => void }) {
  const sorted = useMemo(() => [...rops].sort((a, b) => weight(b.summary) - weight(a.summary) || b.summary.calls - a.summary.calls
    || a.name.localeCompare(b.name, 'ru')), [rops]);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="text-xs text-[var(--color-text-muted)]">
        {fmtDateLong(date)} Нажмите на руководителя — что он сделал за день, по времени, со ссылками на задачи и сделки.
      </p>
      <ul className={`${CARD} min-w-0`}>
        {sorted.map(p => {
          const parts = summaryParts(p.summary);
          return (
            <li key={p.id} className="border-t border-[var(--color-border)] first:border-t-0">
              <button type="button" onClick={() => onOpen(p.id)}
                className="flex min-h-11 w-full min-w-0 flex-col items-start gap-0.5 px-3 py-2 text-left hover:bg-[var(--color-bg-hover)]">
                <span className="flex w-full min-w-0 flex-wrap items-baseline gap-x-2">
                  <span className="font-medium text-[var(--color-accent)]">{p.name}</span>
                  <span className="min-w-0 truncate text-xs text-[var(--color-text-muted)]">
                    {[p.role, p.deptNames.join(', '), p.teamSize ? `команда ${p.teamSize}` : null].filter(Boolean).join(' · ')}
                  </span>
                  {p.firstAt && <span className="ml-auto text-xs tabular-nums text-[var(--color-text-muted)]">{fmtTime(p.firstAt)}–{fmtTime(p.lastAt)}</span>}
                </span>
                <span title={kanbanHint(p.summary) ?? undefined}
                  className={`text-sm ${parts.length ? 'text-[var(--color-text)]' : 'text-[var(--color-text-muted)]'}`}>
                  {parts.length ? parts.map(x => x[1]).join(', ') : 'ничего не видно: ни задач, ни разборов, ни звонков'}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Подсказка к «поставил» (собрание 30.11). */
const SET_HINT = 'Поставил — создал задачу (Задачник, канбан повторки, прямо в Битриксе) или назначил исполнителя в канбане больших '
  + 'или прямо в Битриксе; раздача карточки из «Новых» переносом — с 01.12. Одна задача за день — одно «поставил». '
  + 'Автозадачи робота Битрикса от его имени сюда не входят.';
const KIND_HINT: Partial<Record<RopDayKind, string>> = {
  task_set: SET_HINT,
  auto: 'Задачи, которые робот Битрикса поставил от его имени пачкой (три и больше за секунды) — не его действие, в «поставил» не входят.',
  task_lost: 'Закрыл задачу кнопкой «Не продано → завершить» или перенёс карточку в «Не продано» в канбане больших.',
  task_return: 'Вернул на доработку в канбане или прямо в Битриксе (из «ждёт контроля» обратно в работу), возобновил закрытую задачу.',
  gathering: 'Регулярное собрание Задачника, где он организатор; опрос — сколько участников ответили на вопросы после встречи.',
};

/** Подсказка к «прочим действиям в канбанах»: из чего число. */
function kanbanHint(s: RopDaySummary): string | null {
  if (!s.kanban) return null;
  return `Прочие действия в канбанах — без «поставил / проверил / вернул»: ${(s.kanbanParts ?? []).map(p => `${p.label} ${p.n}`).join(', ')}`;
}

type EvView = 'time' | 'deals';

function RopDetail({ person, items, deals, date, notes, pollStats }: {
  person: RopDayPerson; items: RopDayItem[]; deals: RopDayDeal[]; date: string; notes: string[];
  pollStats: { week: PollOrganizerStats; month: PollOrganizerStats } | null;
}) {
  const [only, setOnly] = useState<RopDayKind | null>(null);
  const [evRaw, setEv] = useUrlState('ev', stringParam(''));
  const ev: EvView = evRaw === 'deals' ? 'deals' : 'time';
  const parts = summaryParts(person.summary);
  const shown = only ? items.filter(i => i.kind === only) : items;
  const nowIso = new Date().toISOString();
  const s = person.summary;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="min-w-0">
        <h2 className="text-lg font-semibold text-[var(--color-text)]">{person.name}</h2>
        <p className="text-sm text-[var(--color-text-secondary)]">
          {[person.role, person.deptNames.join(', '), person.teamSize ? `команда ${person.teamSize}` : null].filter(Boolean).join(' · ')}
        </p>
        <p className="text-xs text-[var(--color-text-muted)]">
          {fmtDateLong(date)}{person.firstAt ? ` · первое действие ${fmtTime(person.firstAt)}, последнее ${fmtTime(person.lastAt)}` : ''}
        </p>
        {pollStats && (
          <p className="text-xs text-[var(--color-text-secondary)]" title="Опросы менеджеров после его регулярных собраний: доля 🟢 среди встреч, где кто-то ответил">
            Планёрки по опросам: {pollLine(pollStats.week, 'за неделю')} · {pollLine(pollStats.month, 'за месяц')}
          </p>
        )}
      </div>

      <div className={`${CARD} min-w-0 p-3`}>
        <div className="mb-1 text-xs text-[var(--color-text-secondary)]">Итог дня — нажмите на число, чтобы оставить в списке только это</div>
        {parts.length ? (
          <div className="flex min-w-0 flex-wrap gap-1.5">
            {parts.map(([k, text]) => (
              <button key={k} type="button" aria-pressed={only === k} onClick={() => setOnly(o => (o === k ? null : k))}
                title={k === 'kanban' ? kanbanHint(s) ?? undefined : KIND_HINT[k]}
                className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 text-sm ${only === k
                  ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-text-inverse)]'
                  : `border-[var(--color-border)] hover:bg-[var(--color-bg-hover)] ${k === 'auto' ? 'text-[var(--color-text-muted)]' : 'text-[var(--color-text)]'}`}`}>
                <span aria-hidden className={`inline-block h-2 w-2 rounded-full ${KIND_DOT[k]}`} />{text}
              </button>
            ))}
            {s.kanban > 0 && (
              <Popover align="end" className="w-72 max-w-[calc(100vw-16px)] p-3"
                trigger={(
                  <button type="button" aria-label="Что входит в прочие действия в канбанах"
                    className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]">
                    <Info size={16} aria-hidden />
                  </button>
                )}>
                <p className="mb-2 text-xs text-[var(--color-text-secondary)]">
                  Прочие действия в канбанах — всё, что не вошло в «поставил / проверил / вернул». Комментарий, написанный
                  вместе с действием (в пределах 2 минут), сюда не входит — он внутри строки действия. Раздача карточек из
                  «Новых» с назначением исполнителя считается в «поставил» с 01.12; более ранние переносы — здесь.
                </p>
                <ul className="space-y-0.5 text-sm text-[var(--color-text)]">
                  {(s.kanbanParts ?? []).map(p => (
                    <li key={p.label} className="flex justify-between gap-3"><span className="min-w-0">{p.label}</span><span className="tabular-nums">{p.n}</span></li>
                  ))}
                </ul>
              </Popover>
            )}
            {only && (
              <button type="button" onClick={() => setOnly(null)} className="min-h-11 rounded-lg px-3 text-sm text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]">
                Показать всё
              </button>
            )}
          </div>
        ) : <p className="text-sm text-[var(--color-text-muted)]">За день не видно ни задач, ни разборов, ни звонков.</p>}
      </div>

      {shown.length > 0 && (
        <section className={`${CARD} min-w-0`}>
          <div className="flex min-w-0 flex-wrap items-center gap-2 px-3 pt-3">
            <h3 className="text-sm font-semibold text-[var(--color-text)]">События</h3>
            <div role="group" aria-label="Как показать события" className="inline-flex rounded-lg border border-[var(--color-border)] p-0.5">
              {([['time', 'по времени'], ['deals', 'по сделкам']] as const).map(([k, label]) => (
                <button key={k} type="button" aria-pressed={ev === k} onClick={() => setEv(k === 'time' ? '' : k)}
                  className={`min-h-11 rounded-md px-3 text-sm sm:min-h-9 ${ev === k
                    ? 'bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          {ev === 'time'
            ? <ul className="mt-2">{foldRuns(shown).map(it => <EventRow key={it.key} it={it} nowIso={nowIso} />)}</ul>
            : <ByDeals items={shown} deals={deals} nowIso={nowIso} />}
        </section>
      )}

      <TeamDay ropId={person.id} date={date} />
      <MinuteLine id={person.id} date={date} />

      <details className="text-xs text-[var(--color-text-muted)]">
        <summary className="min-h-11 cursor-pointer py-2 text-sm text-[var(--color-accent)]">Что и откуда здесь считается</summary>
        <ul className="list-disc space-y-1 pl-5">{notes.map(n => <li key={n}>{n}</li>)}</ul>
      </details>
    </div>
  );
}

function pollLine(s: PollOrganizerStats, label: string): string {
  if (!s.total) return `${label} опросов нет`;
  return `${label} 🟢 ${s.green} из ${s.total - s.none}${s.greenPct != null ? ` (${s.greenPct} %)` : ''}${s.none ? `, без ответов ${s.none}` : ''}`;
}

/** Строка события: время, точка вида, что сделал → кому, подробности, ссылки. Склеенная пачка (runOf) — «×N · с–по»
 *  и список событий пачки под «показать». */
function EventRow({ it, nowIso }: { it: FoldedItem; nowIso: string }) {
  if (it.runOf) return <RunRow it={it} run={it.runOf} nowIso={nowIso} />;
  return (
    <li className={`flex min-w-0 gap-2 border-t border-[var(--color-border)] px-3 py-2 ${it.at > nowIso ? 'opacity-60' : ''}`}>
      <span className="w-11 shrink-0 pt-0.5 text-sm tabular-nums text-[var(--color-text-secondary)]">{fmtTime(it.at)}</span>
      <span aria-hidden className={`mt-2 inline-block h-2 w-2 shrink-0 rounded-full ${KIND_DOT[it.kind]}`} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm text-[var(--color-text)]">
          {it.poll && <><LightBadge v={it.poll} compact />{' '}</>}
          {it.title}{it.who && <span className="text-[var(--color-text-secondary)]"> → {it.who}</span>}
        </span>
        {it.detail && <span className="break-words text-xs text-[var(--color-text-muted)]">{it.detail}</span>}
        {it.poll && (
          <>
            {it.poll.texts.map((t, i) => (
              <span key={i} className="break-words text-xs text-[var(--color-text-secondary)]">«{t.text}» — {t.name.split(/\s+/).slice(0, 2).join(' ')}</span>
            ))}
            <details className="min-w-0">
              <summary className="inline-flex min-h-11 cursor-pointer items-center text-xs text-[var(--color-accent)] sm:min-h-0 sm:py-0.5">кого спросили и что ответили</summary>
              <div className="pt-1"><PollDetails p={it.poll} /></div>
            </details>
          </>
        )}
        {it.links.length > 0 && (
          <span className="flex flex-wrap gap-x-3">
            {it.links.map(l => {
              const ext = /^https?:/.test(l.href);
              return (
                <a key={l.href} href={l.href} target={ext ? '_blank' : undefined} rel={ext ? 'noopener noreferrer' : undefined}
                  className="inline-flex min-h-11 items-center gap-1 text-xs text-[var(--color-accent)] hover:underline sm:min-h-0 sm:py-0.5">
                  {l.label}{ext && <ExternalLink size={11} aria-hidden />}
                </a>
              );
            })}
          </span>
        )}
      </div>
    </li>
  );
}

/** Пачка однотипных событий подряд (собрание 03.12, пп. 1 и 4): одна строка, раскрытие — все события. */
function RunRow({ it, run, nowIso }: { it: RopDayItem; run: RopDayItem[]; nowIso: string }) {
  const last = run[run.length - 1];
  const sameTask = run.every(x => x.taskId && x.taskId === run[0].taskId);
  const whos = [...new Set(run.map(x => x.who).filter((v): v is string => !!v))];
  const from = fmtTime(it.at), to = fmtTime(last.at);
  return (
    <li className={`flex min-w-0 gap-2 border-t border-[var(--color-border)] px-3 py-2 ${it.at > nowIso ? 'opacity-60' : ''}`}>
      <span className="w-11 shrink-0 pt-0.5 text-sm tabular-nums text-[var(--color-text-secondary)]">{from}</span>
      <span aria-hidden className={`mt-2 inline-block h-2 w-2 shrink-0 rounded-full ${KIND_DOT[it.kind]}`} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm text-[var(--color-text)]">
          {it.title}
          <span className="ml-1 rounded bg-[var(--color-bg-hover)] px-1.5 text-xs tabular-nums text-[var(--color-text-secondary)]">
            {sameTask ? `${run.length} ${plural(run.length, 'раз', 'раза', 'раз')}` : `×${run.length}`}{from !== to ? ` · ${from}–${to}` : ''}
          </span>
          {whos.length > 0 && <span className="text-[var(--color-text-secondary)]"> → {whos.length > 3 ? `${whos.slice(0, 3).join(', ')} и ещё ${whos.length - 3}` : whos.join(', ')}</span>}
        </span>
        {sameTask && it.detail && <span className="break-words text-xs text-[var(--color-text-muted)]">{it.detail}</span>}
        <details className="min-w-0">
          <summary className="inline-flex min-h-11 cursor-pointer items-center text-xs text-[var(--color-accent)] sm:min-h-0 sm:py-0.5">
            показать {run.length} {plural(run.length, 'событие', 'события', 'событий')}
          </summary>
          <ul className="mt-1 rounded-lg border border-[var(--color-border)]">
            {run.map(x => <EventRow key={x.key} it={x} nowIso={nowIso} />)}
          </ul>
        </details>
      </div>
    </li>
  );
}

/** «По сделкам»: сделка (название, сумма, стадия, ссылка) и под ней — что руководитель с ней сделал, по времени.
 *  Порядок сделок — по первому событию; события без сделки (разборы, звонки, задачи без сделки) — в конце. */
function ByDeals({ items, deals, nowIso }: { items: RopDayItem[]; deals: RopDayDeal[]; nowIso: string }) {
  const groups = useMemo(() => {
    const byId = new Map(deals.map(d => [d.id, d]));
    const m = new Map<string, RopDayItem[]>();
    for (const it of items) {
      const k = it.dealId ?? '';
      const a = m.get(k) ?? [];
      a.push(it);
      m.set(k, a);
    }
    const withDeal = [...m].filter(([k]) => k).map(([k, list]) => ({ id: k, deal: byId.get(k) ?? null, list }));
    return { withDeal, rest: m.get('') ?? [] };
  }, [items, deals]);
  return (
    <div className="mt-2">
      {groups.withDeal.length === 0 && <p className="px-3 pb-3 text-sm text-[var(--color-text-muted)]">Ни одно событие не привязано к сделке.</p>}
      {groups.withDeal.map(g => (
        <div key={g.id} className="border-t border-[var(--color-border)]">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 bg-[var(--color-bg-hover)] px-3 py-2">
            {g.deal ? (
              <a href={g.deal.url} target="_blank" rel="noopener noreferrer"
                className="inline-flex min-h-11 min-w-0 items-center gap-1 break-words text-sm font-medium text-[var(--color-accent)] hover:underline sm:min-h-0">
                {g.deal.title || `Сделка ${g.id}`}<ExternalLink size={11} aria-hidden className="shrink-0" />
              </a>
            ) : <span className="text-sm font-medium text-[var(--color-text)]">Сделка {g.id}</span>}
            <span className="text-xs text-[var(--color-text-muted)]">
              {[`№ ${g.id}`, g.deal?.amount != null ? `${fmtMoney(g.deal.amount)} ₽` : null, g.deal?.stage].filter(Boolean).join(' · ')}
              {` · ${g.list.length} ${plural(g.list.length, 'действие', 'действия', 'действий')}`}
            </span>
          </div>
          <ul>{g.list.map(it => <EventRow key={it.key} it={it} nowIso={nowIso} />)}</ul>
        </div>
      ))}
      {groups.rest.length > 0 && (
        <div className="border-t border-[var(--color-border)]">
          <div className="bg-[var(--color-bg-hover)] px-3 py-2 text-sm font-medium text-[var(--color-text-secondary)]">Без сделки · {groups.rest.length}</div>
          <ul>{groups.rest.map(it => <EventRow key={it.key} it={it} nowIso={nowIso} />)}</ul>
        </div>
      )}
    </div>
  );
}

/** Команда РОПа за день — из агрегата «Людей» (/api/big-brother/people), без нового источника. */
function TeamDay({ ropId, date }: { ropId: string; date: string }) {
  const q = useQuery<PeopleResponse, Error>({
    queryKey: ['big-brother-people', date],
    queryFn: () => getJson(`/api/big-brother/people?date=${date}`),
    staleTime: 60_000,
  });
  const team = (q.data?.people ?? []).filter(p => p.ropId === ropId && p.id !== ropId)
    .sort((a, b) => Number(!!b.day?.inWork) - Number(!!a.day?.inWork) || a.name.localeCompare(b.name, 'ru'));
  if (q.isLoading) return null;
  if (q.error) return <p className="text-xs text-[var(--color-negative)]">Команда: {q.error.message}</p>;
  if (!team.length) return null;
  const inWork = team.filter(p => p.day?.inWork).length;
  return (
    <section className={`${CARD} min-w-0`}>
      <h3 className="px-3 pt-3 text-sm font-semibold text-[var(--color-text)]">Команда за день <span className="font-normal text-[var(--color-text-muted)]">· в работе {inWork} из {team.length}</span></h3>
      <div className="scroll-x mt-2">
        <table className="w-full min-w-[520px] text-sm">
          <thead>
            <tr className="text-left text-[var(--color-text-secondary)]">
              <th className="px-3 py-2 font-medium">Менеджер</th>
              <th className="px-3 py-2 font-medium">Первый — последний</th>
              <th className="px-3 py-2 text-right font-medium">Звонки</th>
              <th className="px-3 py-2 text-right font-medium">Сделки</th>
              <th className="px-3 py-2 text-right font-medium">Задачи</th>
            </tr>
          </thead>
          <tbody>
            {team.map(p => (
              <tr key={p.id} className="border-t border-[var(--color-border)]">
                <td className="px-3 py-1">
                  <a href={`/big-brother/people?id=${p.id}&date=${date}`} className="flex min-h-11 items-center gap-1.5 text-[var(--color-accent)] hover:underline">
                    <span aria-hidden className={`inline-block h-2 w-2 shrink-0 rounded-full ${p.day?.inWork ? 'bg-emerald-500' : 'bg-[var(--color-border-strong)]'}`} />
                    {p.name}
                  </a>
                </td>
                <td className="px-3 py-1 tabular-nums text-[var(--color-text)]">
                  {p.day?.inWork ? `${fmtTime(p.day.firstSignalAt)} — ${fmtTime(p.day.lastSignalAt)}` : <span className="text-[var(--color-text-muted)]">нет сигнала</span>}
                </td>
                <td className="px-3 py-1 text-right tabular-nums text-[var(--color-text)]">{callsOf(p.day?.counts)}</td>
                <td className="px-3 py-1 text-right tabular-nums text-[var(--color-text)]">{dealsOf(p.day?.counts)}</td>
                <td className="px-3 py-1 text-right tabular-nums text-[var(--color-text)]">{tasksOf(p.day?.counts)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Лента по минутам — тот же DayTimeline, что на «Людях»; грузится, только когда раскрыли. */
function MinuteLine({ id, date }: { id: string; date: string }) {
  const [open, setOpen] = useState(false);
  const q = useQuery<PersonDayResponse, Error>({
    queryKey: ['big-brother-person-day', id, date],
    queryFn: () => getJson(`/api/big-brother/people/${id}/day?date=${date}`),
    staleTime: 60_000,
    enabled: open,
  });
  return (
    <details className={`${CARD} min-w-0 px-3`} onToggle={e => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold text-[var(--color-text)]">Лента дня по минутам (звонки, сделки, Монолитика)</summary>
      <div className="pb-3">
        {q.isLoading && <p className="text-sm text-[var(--color-text-muted)]">Собираю ленту…</p>}
        {q.error && <p className="text-sm text-[var(--color-negative)]">{q.error.message}</p>}
        {q.data && <DayTimeline data={q.data} />}
      </div>
    </details>
  );
}
