'use client';
// «Мои задачи» 2.0 — вид «День» (концепция, раздел 4; итерация 1 — только чтение):
//   плитки «горит / сегодня / ждут меня / сделано сегодня / за неделю (спарклайн 14 дней) / в срок %»;
//   неделя полоской: у каждого дня мини-загрузка (тепловая полоска), выбранный день — ?day=YYYY-MM-DD;
//   полоса загрузки дня: встречи + задачи × 30 мин (решение владельца №3) против 8 рабочих часов;
//   слева «План дня» — задачи дня по порядку «Фокуса» (сначала горящие), справа «Повестка» 08–20 по часам:
//   встречи (календарь Битрикса на чтение + собрания, сессии, обучения, слоты Задачника — availability.ts) и задачи
//   со сроком в этот час. Телефон — всё одной лентой.
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock, ExternalLink } from 'lucide-react';
import type { BoardItem, DoneTiles } from '../engine/board';
import { dayLoad, dayTasks, fmtMin, meetingMinutes, mskDayStart, mskWeekStart, mskYmd, type DayLoad } from '../engine/board';
import type { DayResponse } from '../engine/types';
import { useBxTarget } from './shared';

const DAY = 86_400_000;
const MSK = 3 * 3600_000;
const hm = (ms: number) => new Date(ms + MSK).toISOString().slice(11, 16);
const WD = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error ?? `Ошибка ${r.status}`);
  return j as T;
}

const TONE: Record<DayLoad['tone'], string> = {
  ok: 'bg-[var(--color-positive)]', warn: 'bg-[var(--color-warning)]', over: 'bg-[var(--color-negative)]',
};

export function DayView({ items, tiles, person, day, onDay, onOpen, now }: {
  items: BoardItem[];
  tiles: DoneTiles;
  person: string | null;
  day: string | null;
  onDay: (ymd: string | null) => void;
  onOpen: (id: number) => void;
  now: number;
}) {
  const today0 = mskDayStart(now);
  const parsed = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00+03:00`) : NaN;
  const day0 = Number.isFinite(parsed) ? parsed : today0;
  const week0 = mskWeekStart(day0);
  const isToday = day0 === today0;
  const q = useQuery<DayResponse>({
    queryKey: ['my-tasks', 'day', person ?? 'me', mskYmd(week0)],
    queryFn: () => getJson(`/api/my-tasks/day?week=${mskYmd(week0)}${person ? `&person=${encodeURIComponent(person)}` : ''}`),
    staleTime: 150_000,
  });
  const busy = useMemo(() => q.data?.busy ?? [], [q.data]);

  const week = useMemo(() => Array.from({ length: 7 }, (_, i) => {
    const d0 = week0 + i * DAY;
    const n = dayTasks(items, d0, now).length;
    const meet = meetingMinutes(busy.filter(b => Date.parse(b.start) < d0 + DAY && Date.parse(b.end) > d0), d0);
    return { d0, load: dayLoad(n, meet), n };
  }), [items, busy, week0, now]);

  const tasks = useMemo(() => dayTasks(items, day0, now), [items, day0, now]);
  const dayBusy = useMemo(() => busy.filter(b => Date.parse(b.start) < day0 + DAY && Date.parse(b.end) > day0)
    .sort((a, b) => a.start.localeCompare(b.start)), [busy, day0]);
  const load = dayLoad(tasks.length, meetingMinutes(dayBusy, day0));

  const mine = (col: string) => items.filter(b => b.col === col && b.group === 'mine').length;
  return (
    <div className="flex min-w-0 flex-col gap-4 px-4 pb-6 sm:px-6">
      {/* Плитки */}
      <div className="grid min-w-0 grid-cols-3 gap-1.5 sm:gap-2 lg:grid-cols-6">
        <Tile label="Горит" value={mine('burning')} tone={mine('burning') ? 'neg' : undefined} hint="Ваши задачи с прошедшим сроком (до 30 дней)" />
        <Tile label="Сегодня" value={mine('today')} hint="Срок сегодня" />
        <Tile label="Ждут меня" value={items.filter(b => b.col === 'waiting').length} hint="Приёмка и непринятые новые" />
        <Tile label="Сделано" value={tiles.today} tone={tiles.today ? 'pos' : undefined} />
        <Tile label="За неделю" value={tiles.week} hint="Сделано сегодня — закрыто сегодня. За неделю — с понедельника; линия — по дням за 14 дней" spark={tiles.spark} />
        <Tile label="В срок" value={tiles.onTimePct == null ? '—' : `${tiles.onTimePct}%`}
          hint={`Закрыто не позже срока за 30 дней (${tiles.onTimeBase} задач со сроком)`} />
      </div>

      {/* Неделя */}
      <div className="grid min-w-0 grid-cols-7 gap-1" role="tablist" aria-label="День недели">
        {week.map((w, i) => {
          const on = w.d0 === day0;
          const past = w.d0 < today0;
          return (
            <button key={w.d0} type="button" role="tab" aria-selected={on} onClick={() => onDay(w.d0 === today0 ? null : mskYmd(w.d0))}
              title={`${WD[i]} ${mskYmd(w.d0).slice(8)}.${mskYmd(w.d0).slice(5, 7)}: ${fmtMin(w.load.totalMin)} из ${fmtMin(w.load.capacityMin)} (${w.n} задач)`}
              className={`flex min-h-11 min-w-0 flex-col items-center gap-1 rounded-lg border px-1 py-1.5 text-xs ${on ? 'border-[var(--color-accent)] bg-[var(--color-accent-soft)] text-[var(--color-accent)]' : 'border-[var(--color-border)] bg-[var(--color-bg-surface)] hover:bg-[var(--color-bg-hover)]'} ${past && !on ? 'opacity-60' : ''}`}>
              <span className="font-medium">{WD[i]}<span className="hidden sm:inline"> {mskYmd(w.d0).slice(8)}</span></span>
              <span className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--color-bg-hover)]">
                <span className={`block h-full ${TONE[w.load.tone]}`} style={{ width: `${Math.min(100, w.load.pct)}%` }} />
              </span>
              {w.d0 === today0 && <span className="text-[10px] leading-none">сегодня</span>}
            </button>
          );
        })}
      </div>

      {/* Полоса загрузки дня */}
      <div className="min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-3">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
          <span className="font-semibold">Загрузка {isToday ? 'сегодня' : `${WD[(new Date(day0 + MSK).getUTCDay() + 6) % 7]} ${mskYmd(day0).slice(8)}.${mskYmd(day0).slice(5, 7)}`}:</span>
          <span className={load.tone === 'over' ? 'font-semibold text-[var(--color-negative)]' : ''}>{fmtMin(load.totalMin)} из {fmtMin(load.capacityMin)}</span>
          <span className="text-xs text-[var(--color-text-muted)]">встречи {fmtMin(load.meetingMin)} · задачи {tasks.length} × 30 мин</span>
        </div>
        <div className="mt-2 flex h-2.5 w-full overflow-hidden rounded-full bg-[var(--color-bg-hover)]" aria-hidden>
          <span className="h-full bg-[var(--color-text-muted)]/60" style={{ width: `${Math.min(100, (load.meetingMin / load.capacityMin) * 100)}%` }} />
          <span className={`h-full ${TONE[load.tone]}`} style={{ width: `${Math.max(0, Math.min(100 - (load.meetingMin / load.capacityMin) * 100, (load.taskMin / load.capacityMin) * 100))}%` }} />
        </div>
        {load.tone === 'over' && <p className="mt-1.5 text-xs text-[var(--color-negative)]">Не влезает в день — часть задач честнее перенести (с причиной) или отдать.</p>}
        {q.data && !q.data.bitrixChecked && <p className="mt-1.5 text-xs text-[var(--color-text-muted)]">Календарь Битрикса не ответил — встречи только из Монолитики.</p>}
        {q.error && <p className="mt-1.5 text-xs text-[var(--color-negative)]">Встречи не загрузились: {(q.error as Error).message}</p>}
      </div>

      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <section className="min-w-0">
          <h2 className="mb-2 text-sm font-semibold">План дня <span className="font-normal text-[var(--color-text-muted)]">· {tasks.length}</span></h2>
          {!tasks.length && <p className="rounded-lg bg-[var(--color-bg-surface)] p-4 text-sm text-[var(--color-text-muted)]">{isToday ? 'На сегодня задач со сроком нет.' : 'На этот день задач со сроком нет.'}</p>}
          <ul className="flex min-w-0 flex-col gap-1.5">
            {tasks.map(b => <PlanRow key={b.task.id} b={b} onOpen={onOpen} />)}
          </ul>
        </section>
        <Agenda day0={day0} tasks={tasks} busy={dayBusy} now={now} onOpen={onOpen} loading={q.isLoading} />
      </div>
    </div>
  );
}

function Tile({ label, value, hint, tone, spark }: { label: string; value: number | string; hint?: string; tone?: 'neg' | 'pos'; spark?: number[] }) {
  return (
    <div className="min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-2 py-1.5 sm:px-3 sm:py-2" title={hint}>
      <div className="truncate text-[11px] text-[var(--color-text-muted)] sm:text-xs">{label}</div>
      <div className="flex min-w-0 items-end justify-between gap-2">
        <span className={`text-xl font-semibold tabular-nums sm:text-2xl ${tone === 'neg' ? 'text-[var(--color-negative)]' : tone === 'pos' ? 'text-[var(--color-positive)]' : ''}`}>{value}</span>
        {spark && <span className="hidden sm:block"><Spark v={spark} /></span>}
      </div>
    </div>
  );
}

function Spark({ v }: { v: number[] }) {
  const max = Math.max(1, ...v);
  const w = 64, h = 20;
  const pts = v.map((x, i) => `${(i / (v.length - 1)) * w},${h - (x / max) * (h - 2) - 1}`).join(' ');
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="shrink-0 text-[var(--color-accent)]" aria-hidden>
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

function PlanRow({ b, onOpen }: { b: BoardItem; onOpen: (id: number) => void }) {
  const t = b.task;
  return (
    <li className="min-w-0">
      <button type="button" onClick={() => onOpen(t.id)}
        className={`flex min-h-11 w-full min-w-0 items-start gap-2 rounded-lg border bg-[var(--color-bg)] px-3 py-2 text-left hover:border-[var(--color-border-strong)] ${b.overdueDays ? 'border-[var(--color-negative)]/50' : 'border-[var(--color-border)]'}`}>
        <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${b.overdueDays ? 'bg-[var(--color-negative)]' : 'bg-[var(--color-accent)]'}`} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block break-words text-sm font-medium leading-snug">{t.title}</span>
          <span className="mt-0.5 flex min-w-0 flex-wrap gap-x-2 text-xs text-[var(--color-text-muted)]">
            {b.overdueDays ? <span className="font-medium text-[var(--color-negative)]">{b.reason}</span>
              : t.deadline && <span>до {hm(Date.parse(t.deadline))}</span>}
            {t.groupName && <span className="truncate">{t.groupName}</span>}
            <span>~30 мин</span>
          </span>
        </span>
        <span className="shrink-0 rounded-md bg-[var(--color-accent-soft)] px-2 py-1 text-xs font-medium text-[var(--color-accent)]">{b.action}</span>
      </button>
    </li>
  );
}

function Agenda({ day0, tasks, busy, now, onOpen, loading }: {
  day0: number; tasks: BoardItem[]; busy: DayResponse['busy']; now: number; onOpen: (id: number) => void; loading: boolean;
}) {
  const target = useBxTarget();
  const allDay = busy.filter(b => b.allDay);
  type Ev = { at: number; end?: number; kind: 'meet' | 'task'; title: string; url?: string | null; id?: number; overdue?: boolean };
  const evs: Ev[] = [
    ...busy.filter(b => !b.allDay).map(b => ({ at: Math.max(day0, Date.parse(b.start)), end: Date.parse(b.end), kind: 'meet' as const, title: b.title, url: b.url })),
    ...tasks.filter(b => b.task.deadline && Date.parse(b.task.deadline) >= day0).map(b => ({ at: Date.parse(b.task.deadline!), kind: 'task' as const, title: b.task.title, id: b.task.id })),
  ].sort((a, b) => a.at - b.at);
  const hours = Array.from({ length: 12 }, (_, i) => 8 + i);
  const hourOf = (ms: number) => Math.min(19, Math.max(8, Number(hm(ms).slice(0, 2))));
  const nowHour = now >= day0 && now < day0 + DAY ? Number(hm(now).slice(0, 2)) : -1;
  return (
    <section className="min-w-0">
      <h2 className="mb-2 flex items-center gap-1.5 text-sm font-semibold"><CalendarClock size={15} aria-hidden /> Повестка 08–20</h2>
      {allDay.map((b, i) => (
        <p key={i} className="mb-1.5 rounded-md bg-[var(--color-bg-hover)] px-2 py-1 text-xs">Весь день: {b.title}</p>
      ))}
      <ol className="min-w-0 overflow-hidden rounded-lg border border-[var(--color-border)]">
        {hours.map(h => {
          const here = evs.filter(e => hourOf(e.at) === h);
          return (
            <li key={h} className={`flex min-h-10 min-w-0 gap-2 border-t border-[var(--color-border)] first:border-t-0 ${h === nowHour ? 'bg-[var(--color-accent-soft)]/50' : ''}`}>
              <span className={`w-12 shrink-0 px-2 py-2 text-right text-xs tabular-nums ${h === nowHour ? 'font-semibold text-[var(--color-accent)]' : 'text-[var(--color-text-muted)]'}`}>{String(h).padStart(2, '0')}:00</span>
              <div className="flex min-w-0 flex-1 flex-col gap-1 py-1 pr-1">
                {here.map((e, i) => e.kind === 'meet' ? (
                  <div key={i} className="flex min-w-0 items-center gap-2 rounded-md bg-[var(--color-bg-hover)] px-2 py-1 text-xs">
                    <span className="shrink-0 tabular-nums text-[var(--color-text-muted)]">{hm(e.at)}–{hm(e.end!)}</span>
                    <span className="min-w-0 flex-1 truncate">{e.title}</span>
                    {e.url && <a href={e.url} target={target} rel="noreferrer" className="tap-target shrink-0 text-[var(--color-accent)]" aria-label="Открыть событие"><ExternalLink size={12} /></a>}
                  </div>
                ) : (
                  <button key={i} type="button" onClick={() => onOpen(e.id!)}
                    className={`flex min-h-8 min-w-0 items-center gap-2 rounded-md border bg-[var(--color-bg)] px-2 py-1 text-left text-xs hover:bg-[var(--color-accent-soft)] ${e.at < now ? 'border-[var(--color-negative)]/50' : 'border-[var(--color-accent)]/40'}`}>
                    <span className={`shrink-0 tabular-nums ${e.at < now ? 'text-[var(--color-negative)]' : 'text-[var(--color-accent)]'}`}>до {hm(e.at)}</span>
                    <span className="min-w-0 flex-1 truncate">{e.title}</span>
                  </button>
                ))}
              </div>
            </li>
          );
        })}
      </ol>
      {loading && <p className="mt-1.5 text-xs text-[var(--color-text-muted)]">Загружаю встречи…</p>}
    </section>
  );
}
