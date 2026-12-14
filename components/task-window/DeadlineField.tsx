'use client';
// Общий пикер срока задачи (БЧ, Задачник — ТЗ единого канбана 08.12; по образцу пикера ПП в TaskDecision).
// Всё ПО МОСКВЕ, независимо от часового пояса браузера (Осипов 19.11: браузер в UTC, «до 16:00» уходило как 19:00 МСК).
// Нативный datetime-local не используем («неудобно выставлять, нет кнопки ОК»): день — кнопками
// «Сегодня / Завтра / +3 дня / +7 дней» или календарём даты, время — кнопками или списком по 15 минут; итог — словами.
// Правила быстрых кнопок (без «через час») — в ./deadline.ts.
// allowPast (только ПП, «Вернуть» ту же задачу — ТЗ 03.12 п. 6, Осипов: «люблю сразу просрочку»): кнопка
// «Срок — сейчас (сразу в просрочку)», срок в прошлом не ошибка, а предупреждение. В БЧ/Задачнике не включать.
// extraDays — дополнительные кнопки дня своего канбана (ПП: «До конца окна»), время — как у быстрых.
// Значение — строка «YYYY-MM-DDTHH:mm» = московское время; в ISO для API — mskInputToIso.
import { SearchSelect } from '@/components/ui/SearchSelect';
import {
  END_OF_DAY, MIN_LEAD_MIN, dayForTime, enoughLead, fieldMs, hm, humanDeadline, nowDeadline, quickButtons, quickDeadline, relativeDeadline, todayMsk,
} from './deadline';

export { mskInputToIso, quickDeadline, defaultDeadline } from './deadline';

const QUICK_TIMES = ['10:00', '12:00', '14:00', '16:00', END_OF_DAY];
const SLOTS = Array.from({ length: (22 - 7) * 4 + 1 }, (_, i) => hm(7 * 60 + i * 15));

const CHIP = 'inline-flex min-h-11 items-center justify-center gap-1 rounded-lg border px-2 text-sm tabular-nums';
const chip = (on: boolean, disabled = false) => `${CHIP} ${disabled
  ? 'cursor-not-allowed border-dashed border-[var(--color-border)] text-[var(--color-text-muted)] opacity-60'
  : on
    ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-text-inverse)]'
    : 'border-[var(--color-border)] bg-[var(--color-bg-surface)] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`;

export function DeadlineField({ label, value, onChange, now: nowProp, allowPast = false, extraDays = [] }: {
  label: string; value: string; onChange: (v: string) => void;
  /** «Сейчас» для проверок и превью; по умолчанию — Date.now(). */
  now?: number;
  /** Срок в прошлом допустим (задача сразу просрочена) + кнопка «Срок — сейчас». Только ПП, возврат той же задачи. */
  allowPast?: boolean;
  /** Дополнительные кнопки дня (день «YYYY-MM-DD»), например «До конца окна» в ПП. */
  extraDays?: { key: string; label: string; day: string }[];
}) {
  const now = nowProp ?? Date.now();
  const today = todayMsk(now);
  const day = value.slice(0, 10);
  const time = value.slice(11, 16);
  const past = !!value && fieldMs(value) < now;
  const short = !!value && !past && !enoughLead(value, now);
  // Быстрые кнопки берут уже выбранное время, иначе — конец рабочего дня.
  const quickTime = time || END_OF_DAY;
  const todayOff = quickDeadline('today', now, quickTime) === null;
  const setTime = (t: string) => onChange(`${day || dayForTime(t, now, allowPast)}T${t}`);
  const setDay = (d: string) => onChange(`${d}T${quickTime}`);
  const timeOptions = (time && !SLOTS.includes(time) ? [time, ...SLOTS] : SLOTS).map(t => ({ value: t, label: t }));
  const customTime = !!time && !QUICK_TIMES.includes(time);

  return (
    <div className="flex min-w-0 flex-col gap-1.5 text-[12px] text-[var(--color-text-muted)]">
      <span>{label} <span className="opacity-80">· время московское</span></span>
      <div className={`grid grid-cols-2 gap-2 ${extraDays.length ? 'sm:grid-cols-5' : 'sm:grid-cols-4'}`}>
        {extraDays.map(x => {
          const v = `${x.day}T${quickTime}`;
          const on = value === v;
          return (
            <button key={x.key} type="button" aria-pressed={on} onClick={() => onChange(on ? '' : v)} className={`${chip(on)} col-span-2 sm:col-span-1`}>
              {x.label} <span className="opacity-75">· {x.day.slice(8, 10)}.{x.day.slice(5, 7)}</span>
            </button>
          );
        })}
        {quickButtons(now, quickTime, extraDays.map(x => x.day)).map(q => {
          const v = q.value;
          const on = !!v && value === v;
          return (
            <button key={q.key} type="button" disabled={!v} aria-pressed={on} onClick={() => v && onChange(on ? '' : v)}
              title={v ? q.hint : `До ${quickTime} осталось меньше ${MIN_LEAD_MIN / 60} часов — выберите следующий день`}
              className={chip(on, !v)}>
              {q.label} {v && <span className="opacity-75">· {v.slice(8, 10)}.{v.slice(5, 7)}</span>}
            </button>
          );
        })}
      </div>
      {todayOff && (
        <span className="text-[12px]">«Сегодня» недоступно: до {quickTime} меньше {MIN_LEAD_MIN / 60} часов — выберите следующий день (или другое время).</span>
      )}
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-[repeat(5,minmax(0,1fr))_minmax(6.5rem,auto)]">
        {QUICK_TIMES.map(t => (
          <button key={t} type="button" onClick={() => setTime(t)} aria-pressed={time === t} className={chip(time === t)}>{t}</button>
        ))}
        <SearchSelect options={timeOptions} value={customTime ? time : ''} onChange={v => v && setTime(v)} searchable
          placeholder="Другое" searchPlaceholder="16:30" ariaLabel="Другое время"
          className={`min-h-11 w-full justify-center ${customTime ? '!border-[var(--color-accent)] !bg-[var(--color-accent)] !text-[var(--color-text-inverse)]' : ''}`} />
      </div>
      <label className="flex flex-wrap items-center gap-1.5">
        <span>Другой день:</span>
        {/* Только дата: календарь закрывается по клику на день, кнопка «ОК» не нужна. */}
        <input type="date" value={day} min={today} onChange={e => e.target.value && setDay(e.target.value)}
          className="min-h-11 min-w-0 rounded-md border border-[var(--color-border)] bg-transparent px-2.5 text-base text-[var(--color-text)] sm:text-sm" />
      </label>
      {allowPast && (
        <button type="button" onClick={() => onChange(nowDeadline(now))}
          className="inline-flex min-h-11 items-center self-start rounded-lg border border-[var(--color-negative)] px-3 text-[13px] font-medium text-[var(--color-negative)] hover:bg-[var(--color-negative-soft)]">
          Срок — сейчас (сразу в просрочку)
        </button>
      )}
      {value && (
        <div className={`flex flex-wrap items-center gap-2 text-[13px] ${past ? 'text-[var(--color-negative)]' : 'text-[var(--color-text)]'}`}>
          <span>
            Срок: <b>{humanDeadline(value)}</b> (МСК) — {relativeDeadline(value, now)}
            {past ? (allowPast ? ' — задача сразу станет просроченной' : ', выберите позже') : short ? <span className="text-[var(--color-negative)]"> — мало времени на ответ</span> : ''}
          </span>
          <button type="button" onClick={() => onChange('')} className="tap-target text-[12px] text-[var(--color-text-muted)] underline">сбросить</button>
        </div>
      )}
    </div>
  );
}
