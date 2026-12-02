'use client';
import { useQuery } from '@tanstack/react-query';
import { SearchSelect } from '@/components/ui/SearchSelect';
import type { TrainingSlot, TrainingSlotsResponse } from '../types';
import { SLOTS_KEY, getJson } from './api';
import { isoWeekday, WEEKDAYS_SHORT } from './format';

const INPUT = 'min-h-11 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 text-base sm:text-sm outline-none focus:border-[var(--color-accent)]';
const LABEL = 'flex min-w-0 flex-col gap-1 text-[13px] text-[var(--color-text-secondary)]';

const plusMin = (hhmm: string, min: number) => {
  const [h, m] = hhmm.split(':').map(Number);
  const t = h * 60 + m + min;
  return `${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};
export const slotRange = (s: Pick<TrainingSlot, 'startTime' | 'durationMin'>) => `${s.startTime}–${plusMin(s.startTime, s.durationMin)}`;
export const slotMetaText = (s: TrainingSlot) => [s.label, s.departmentLabel, s.isOffline ? 'очно' : null].filter(Boolean).join(' · ');

/** Активные слоты сетки тренера (те же, что в недельной сетке). */
export function useTrainerSlots() {
  const q = useQuery({ queryKey: SLOTS_KEY, queryFn: () => getJson<TrainingSlotsResponse>('/api/tasker/trainings/slots'), staleTime: 5 * 60_000 });
  return { slots: (q.data?.slots ?? []).filter(s => s.active), loading: q.isLoading, ready: q.isSuccess };
}

/**
 * Дата + слот сетки тренера вместо произвольного времени (Будковский 02.12: «слоты жёстко по времени»).
 * Значение — 'YYYY-MM-DD' и 'HH:MM' (МСК); onChange отдаёт и сам слот (его длительность — длительность занятия).
 * Сетки нет вовсе (тренер не заводил) — обычное поле времени. Текущее время вне сетки (старое занятие) —
 * остаётся вариантом «вне сетки», чтобы правка темы не требовала двигать занятие.
 */
export function SlotTimePicker({ date, time, onDate, onTime, minDate, maxDate, dateLabel = 'Дата', timeLabel = 'Слот (МСК)', keepTime }: {
  date: string; time: string;
  onDate: (d: string) => void;
  onTime: (t: string, slot: TrainingSlot | null) => void;
  minDate?: string; maxDate?: string;
  dateLabel?: string; timeLabel?: string;
  /** Время, которое надо оставить выбираемым, даже если его нет в сетке (правка существующего занятия). */
  keepTime?: string | null;
}) {
  const { slots, loading } = useTrainerSlots();
  const wd = date ? isoWeekday(date) : null;
  const day = wd ? slots.filter(s => s.weekday === wd).sort((a, b) => a.startTime.localeCompare(b.startTime)) : [];
  const noGrid = !loading && slots.length === 0;
  const options = day.map(s => ({ value: s.startTime, label: slotRange(s), hint: slotMetaText(s) || null }));
  if (keepTime && date && !day.some(s => s.startTime === keepTime)) options.unshift({ value: keepTime, label: `${keepTime} (вне сетки)`, hint: 'как сейчас' });
  const pickDate = (d: string) => {
    onDate(d);
    // Слот с тем же временем есть и в новый день — оставляем, иначе сбрасываем.
    const nwd = d ? isoWeekday(d) : null;
    const same = nwd ? slots.find(s => s.weekday === nwd && s.startTime === time) ?? null : null;
    if (!same && time !== keepTime) onTime('', null);
    else onTime(time, same);
  };

  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
      <label className={LABEL}>
        {dateLabel}
        <input type="date" className={INPUT} value={date} min={minDate} max={maxDate} onChange={e => pickDate(e.target.value)} />
      </label>
      {noGrid ? (
        <label className={LABEL}>
          Начало (МСК)
          <input type="time" className={INPUT} value={time} step={300} onChange={e => onTime(e.target.value, null)} />
        </label>
      ) : (
        <div className={LABEL}>
          <span>{timeLabel}</span>
          <SearchSelect options={options} value={time} onChange={v => onTime(v, day.find(s => s.startTime === v) ?? null)}
            placeholder={loading ? 'Загружаю сетку…' : !date ? 'Сначала дата' : options.length ? 'Выберите слот' : `В ${WEEKDAYS_SHORT[wd ?? 0] ?? ''} слотов нет`}
            ariaLabel={timeLabel} disabled={!date || options.length === 0} className="min-h-11 w-full min-w-0" />
        </div>
      )}
    </div>
  );
}
