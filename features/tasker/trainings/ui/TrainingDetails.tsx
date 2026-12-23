'use client';
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock, CalendarCheck, CalendarX, MapPin, Pencil, RefreshCw, UserPlus, Users, X, Ban, ExternalLink, Target, BadgeCheck, Repeat, CheckCheck, Merge } from 'lucide-react';
import { SearchSelect } from '@/components/ui/SearchSelect';
import { SearchMultiSelect } from '@/components/ui/SearchMultiSelect';
import type { TaskerMetric } from '../../types';
import type { TrainingEvent, TrainingManagersResponse, TrainingsResponse } from '../types';
import { AttendanceBadge, EffectSummaryLine, MetricChips, OutcomeBadge, ResultLines } from './EffectBits';
import { getJson } from './api';
import { AvailabilityWarning } from '../../ui/shared/AvailabilityWarning';
import { durationLabel, endOf, isUrl, mskDateKey, mskDayLabel, mskTime, mskToIso, plural } from './format';
import { SlotTimePicker } from './SlotTimePicker';
import { TrainingTestBlock } from '../../tests/ui/TrainingTestBlock';

/**
 * Содержимое карточки обучения (в Drawer): детали, показатели и сводка эффективности, записанные (цель, посещение,
 * замер), запись с целью / отписка, действия тренера (правка, отмена, посещаемость, календарь).
 */
export function TrainingDetails({
  event,
  canManage,
  canEnroll,
  busy,
  error,
  onEnroll,
  onUnenroll,
  onEdit,
  onCancelEvent,
  onResync,
  onAttendance,
  onFeedback,
  metrics,
  onApprove,
  onRepeat,
  onHeld,
  heldNote,
  onMerge,
}: {
  event: TrainingEvent;
  canManage: boolean;
  canEnroll: boolean;
  busy: boolean;
  error: string | null;
  onEnroll: (managerId: number, goalMetricIds: string[], goalNote: string) => void;
  onAttendance: (managerId: number, attended: boolean | null) => void;
  /** Комментарий тренера по менеджеру ('' — удалить). */
  onFeedback?: (managerId: number, text: string) => void;
  metrics: TaskerMetric[];
  onUnenroll: (managerId: number) => void;
  onEdit: () => void;
  onCancelEvent: () => void;
  onResync: () => void;
  /** «Утвердить состав и тему» — сообщение бота всем записанным (собрание 26.11, п.7). */
  onApprove?: () => void;
  /** «Повторить занятие» — тот же состав и тема в новое время. */
  onRepeat?: (startsAt: string, managerIds: number[]) => void;
  /** «Проведено» (правка 07.12): задачи отмеченных «был» закрываются, неотмеченные → «не был». */
  onHeld?: () => void;
  /** Итог последнего «Проведено» (сколько закрыто/вернулось в очередь). */
  heldNote?: string | null;
  /** «Объединить»: присоединить к этому занятие sourceId того же тренера. */
  onMerge?: (sourceId: number) => void;
}) {
  const [repeatOpen, setRepeatOpen] = useState(false);
  const [repeatDate, setRepeatDate] = useState('');
  const [repeatTime, setRepeatTime] = useState('');
  // Повтор — только в слот сетки тренера (Будковский 02.12); длительность сервер берёт у слота.
  const repeatAt = repeatDate && repeatTime ? mskToIso(repeatDate, repeatTime) : '';
  const [repeatWho, setRepeatWho] = useState<string[]>(() => event.attendees.map(a => String(a.manager.id)));
  const [pick, setPick] = useState('');
  const [goals, setGoals] = useState<string[]>(event.metricIds);
  const [note, setNote] = useState('');
  const metricMap = useMemo(() => new Map(metrics.map(m => [m.id, m])), [metrics]);
  const metricOptions = useMemo(() => metrics.map(m => ({ value: m.id, label: m.label })), [metrics]);
  const started = new Date(event.startsAt).getTime() <= Date.now();
  const ended = endOf(event.startsAt, event.durationMin).getTime() <= Date.now();
  const cancelled = !!event.cancelledAt;
  const full = event.capacity != null && event.enrolledCount >= event.capacity;
  const open = !cancelled && !ended;
  // Прошедшее занятие: тренер добавляет участников задним числом — сразу «был» (Будковский 01.12).
  const retro = canManage && ended && !cancelled;
  const canAdd = (canEnroll && open) || retro;
  // Прошедшее и в Битриксе его нет (создано задним числом) — календарь не синхронизируем, это не ошибка.
  const noCalendar = ended && !cancelled && event.calendar.state !== 'synced' && !event.calendar.eventId;

  const managers = useQuery({
    queryKey: ['tasker-trainings-managers'],
    queryFn: () => getJson<TrainingManagersResponse>('/api/tasker/trainings/managers'),
    enabled: canAdd,
    staleTime: 5 * 60_000,
  });
  const enrolledIds = new Set(event.attendees.map(a => a.manager.id));
  const options = (managers.data?.managers ?? [])
    .filter(m => !enrolledIds.has(m.id))
    .map(m => ({ value: String(m.id), label: m.name, hint: m.departmentName }));
  const hidden = event.enrolledCount - event.attendees.length;
  const held = !!event.heldAt;
  const [confirmHeld, setConfirmHeld] = useState(false);
  const [mergePick, setMergePick] = useState('');
  // «Объединить»: другие занятия того же тренера в этот день (разные РОПы поставили отдельно на одно время/тему).
  const day = mskDateKey(event.startsAt);
  const canMerge = canManage && !cancelled && !held && !!onMerge;
  const sameDay = useQuery({
    queryKey: ['tasker-trainings', 'merge-candidates', day],
    queryFn: () => getJson<TrainingsResponse>(`/api/tasker/trainings?from=${day}&to=${day}`),
    enabled: canMerge,
    staleTime: 30_000,
  });
  const mergeOptions = (sameDay.data?.events ?? [])
    .filter(e => e.id !== event.id && !e.cancelledAt && !e.heldAt && (e.trainer?.id ?? null) === (event.trainer?.id ?? null))
    .map(e => ({ value: String(e.id), label: `${mskTime(e.startsAt)} · ${e.title}`, hint: `${e.enrolledCount} ${plural(e.enrolledCount, 'участник', 'участника', 'участников')}` }));
  const unmarkedNames = event.attendees.filter(a => a.attended === null).map(a => a.manager.name);

  return (
    <div className="flex min-w-0 flex-col gap-4 text-sm">
      {cancelled && <p className="rounded-lg border border-[var(--color-negative)] px-3 py-2 text-[var(--color-negative)]">Обучение отменено</p>}
      {canManage && ended && !cancelled && event.effect.unmarked > 0 && (
        <p className="rounded-lg border border-[var(--color-warning)]/50 bg-[var(--color-warning)]/10 px-3 py-2 text-[13px] text-[var(--color-text)]">
          Отметьте участников: у {event.effect.unmarked} не стоит «был / не был». Ниже по каждому — отметка и комментарий: как прошло, что на доработку.
          РОП и директор видят это в карточке задачи менеджера.
        </p>
      )}
      {canManage && started && !cancelled && onHeld && event.enrolledCount > 0 && (
        <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-[var(--color-border)] px-3 py-2 text-[13px]">
          {held ? (
            <p className="flex min-w-0 items-start gap-2">
              <CheckCheck size={16} className="mt-0.5 shrink-0 text-[var(--color-positive)]" />
              <span className="min-w-0 break-words">
                Проведено {mskDayLabel(event.heldAt!).toLowerCase()}{event.heldBy ? ` (${event.heldBy})` : ''}. Задачи отмеченных «был» закрыты успешно;
                у «не был» задача не закрыта — менеджер снова в очереди тренера. Поправили отметку — задача человека обновится сама.
              </span>
            </p>
          ) : (
            <p className="text-[var(--color-text-secondary)]">
              {event.attendees.some(a => a.attended !== null) && <b className="text-[var(--color-text)]">Отметки стоят, но задачи ещё открыты. </b>}
              Отметьте, кто был, и нажмите «Проведено»: задачи всех отмеченных закроются успешно — от всех РОПов, кто ставил.
              Кого не отметили — станут «не был», их задачи не закроются и вернутся в очередь тренера.
            </p>
          )}
          {heldNote && <p className="text-[var(--color-text)]">{heldNote}</p>}
          {!confirmHeld ? (
            <button type="button" disabled={busy} onClick={() => (held || unmarkedNames.length === 0 ? onHeld() : setConfirmHeld(true))}
              className={`inline-flex min-h-11 w-fit items-center gap-1.5 rounded-lg px-3 font-medium disabled:opacity-50 ${held
                ? 'border border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]'
                : 'bg-[var(--color-accent)] text-[var(--color-text-inverse)]'}`}>
              <CheckCheck size={14} /> {held ? 'Проверить задачи ещё раз' : 'Проведено'}
            </button>
          ) : (
            <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-[var(--color-warning)]/50 bg-[var(--color-warning)]/10 px-3 py-2">
              <p className="break-words">
                Не отмечены: <b>{unmarkedNames.join(', ')}</b>. Они станут «не был» — их задачи не закроются и вернутся в очередь тренера.
              </p>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => setConfirmHeld(false)}
                  className="min-h-11 rounded-lg border border-[var(--color-border)] px-3 hover:bg-[var(--color-bg-hover)]">Вернуться к отметкам</button>
                <button type="button" disabled={busy} onClick={() => { setConfirmHeld(false); onHeld(); }}
                  className="min-h-11 rounded-lg bg-[var(--color-accent)] px-3 font-medium text-[var(--color-text-inverse)] disabled:opacity-50">Да, провести</button>
              </div>
            </div>
          )}
        </div>
      )}
      {canMerge && mergeOptions.length > 0 && (
        <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-dashed border-[var(--color-border)] px-3 py-2 text-[13px]">
          <p className="text-[var(--color-text-secondary)]">
            В этот день у тренера есть ещё {mergeOptions.length} {plural(mergeOptions.length, 'занятие', 'занятия', 'занятий')} — если это одно обучение (разные РОПы поставили отдельно),
            объедините: участники и их задачи переедут сюда, второе занятие отменится.
          </p>
          <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
            <div className="min-w-0 flex-1">
              <SearchSelect value={mergePick} onChange={setMergePick} options={mergeOptions} placeholder="Какое занятие присоединить" className="w-full" />
            </div>
            <button type="button" disabled={!mergePick || busy} onClick={() => { onMerge!(Number(mergePick)); setMergePick(''); }}
              className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-[var(--color-border)] px-3 hover:bg-[var(--color-bg-hover)] disabled:opacity-50">
              <Merge size={14} /> Объединить
            </button>
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-col gap-1.5">
        <h2 className={`text-base font-semibold ${cancelled ? 'line-through opacity-70' : ''}`}>{event.title}</h2>
        <p className="flex items-start gap-2 text-[var(--color-text-secondary)]">
          <CalendarClock size={16} className="mt-0.5 shrink-0" />
          <span>{mskDayLabel(event.startsAt)}, {mskTime(event.startsAt)}–{mskTime(endOf(event.startsAt, event.durationMin))} МСК · {durationLabel(event.durationMin)}</span>
        </p>
        {event.place && (
          <p className="flex min-w-0 items-start gap-2 text-[var(--color-text-secondary)]">
            <MapPin size={16} className="mt-0.5 shrink-0" />
            {isUrl(event.place)
              ? <a href={event.place.trim()} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 items-center gap-1 break-all text-[var(--color-accent)] underline">{event.place}<ExternalLink size={12} className="shrink-0" /></a>
              : <span className="min-w-0 break-words">{event.place}</span>}
          </p>
        )}
        {event.trainer && <p className="text-[var(--color-text-secondary)]">Тренер: <b className="text-[var(--color-text)]">{event.trainer.name}</b></p>}
      </div>

      {event.description && <p className="whitespace-pre-wrap break-words rounded-lg bg-[var(--color-bg-hover)] px-3 py-2 leading-relaxed">{event.description}</p>}

      {(event.metricIds.length > 0 || (started && !cancelled)) && (
        <section className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-[var(--color-border)] px-3 py-2">
          <h3 className="flex items-center gap-2 text-[13px] font-semibold"><Target size={15} /> Эффективность</h3>
          {event.metricIds.length > 0
            ? <p className="flex min-w-0 flex-wrap items-center gap-1.5 text-[12.5px] text-[var(--color-text-secondary)]">Показатели: <MetricChips ids={event.metricIds} metrics={metricMap} /></p>
            : <p className="text-[12.5px] text-[var(--color-text-muted)]">Показатели не привязаны — замеряются только цели записанных.</p>}
          <p className="text-[12px] text-[var(--color-text-muted)]">
            Замер: {event.measureBeforeDays} дн. до обучения против {event.measureAfterDays} дн. после; считается только у тех, кто был.
          </p>
          {!cancelled && <EffectSummaryLine s={event.effect} started={started} />}
        </section>
      )}

      <TrainingTestBlock eventId={event.id} canManage={canManage} cancelled={cancelled} />

      {canManage && noCalendar && (
        <p className="flex min-w-0 items-center gap-2 rounded-lg border border-[var(--color-border)] px-3 py-2 text-[13px] text-[var(--color-text-secondary)]">
          <CalendarX size={15} className="shrink-0" /> Прошедшее занятие — в календарь Битрикса не ставится, сообщений участникам не уходит.
        </p>
      )}
      {canManage && !noCalendar && (
        <div className={`flex min-w-0 flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-[13px] ${event.calendar.state === 'failed' ? 'border-[var(--color-negative)]' : 'border-[var(--color-border)]'}`}>
          {event.calendar.state === 'synced' ? <CalendarCheck size={15} className="shrink-0 text-[var(--color-positive)]" /> : <CalendarX size={15} className="shrink-0" />}
          <span className="min-w-[12rem] flex-1 break-words">
            {event.calendar.state === 'synced'
              ? cancelled ? 'Убрано из календаря Битрикса' : 'В календаре тренера в Битриксе, записанные — участники'
              : event.calendar.state === 'pending' ? 'Календарь Битрикса: синхронизируется…'
              : <>Календарь Битрикса: не синхронизировано{event.calendar.error ? <span className="text-[var(--color-text-muted)]"> — {event.calendar.error}</span> : null}. Повторим автоматически.</>}
          </span>
          {event.calendar.state !== 'synced' && (
            <button type="button" onClick={onResync} disabled={busy}
              className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--color-border)] px-3 hover:bg-[var(--color-bg-hover)]">
              <RefreshCw size={14} /> Повторить
            </button>
          )}
        </div>
      )}

      {canManage && open && onApprove && event.enrolledCount > 0 && (
        <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-[var(--color-accent)] px-3 py-2 sm:flex-row sm:items-center">
          <span className="min-w-0 flex-1 text-[13px] leading-snug">
            {event.approvedAt
              ? <>Утверждено {mskDayLabel(event.approvedAt)}, {mskTime(event.approvedAt)}{event.approvedBy ? ` (${event.approvedBy})` : ''} — записанным ушло сообщение. Поменяли тему или людей — разошлите ещё раз.</>
              : <>Тема и состав готовы? Утвердите — каждому записанному придёт сообщение бота с темой и временем. Тему меняйте кнопкой «Изменить» (поле «Тема»).</>}
          </span>
          <button type="button" onClick={onApprove} disabled={busy}
            className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-3 font-medium text-[var(--color-text-inverse)] disabled:opacity-50">
            <BadgeCheck size={15} /> {event.approvedAt ? 'Разослать ещё раз' : 'Утвердить состав и тему'}
          </button>
        </div>
      )}

      {/* «Изменить» — тренеру и тем, кому сервер разрешил (event.canEdit: админ; РОП/директор, если все записанные —
          его менеджеры). Повтор и отмена — только тренер. */}
      {!cancelled && (canManage || event.canEdit) && (
        <div className="flex flex-wrap gap-2">
          {canManage && onRepeat && event.attendees.length > 0 && (
            <button type="button" onClick={() => setRepeatOpen(o => !o)} disabled={busy} aria-expanded={repeatOpen}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--color-border)] px-3 hover:bg-[var(--color-bg-hover)]"><Repeat size={14} /> Повторить занятие</button>
          )}
          {event.canEdit && (
            <button type="button" onClick={onEdit} disabled={busy}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--color-border)] px-3 hover:bg-[var(--color-bg-hover)]"><Pencil size={14} /> Изменить</button>
          )}
          {canManage && (
            <button type="button" onClick={onCancelEvent} disabled={busy}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--color-border)] px-3 text-[var(--color-negative)] hover:bg-[var(--color-bg-hover)]"><Ban size={14} /> Отменить обучение</button>
          )}
        </div>
      )}

      {canManage && repeatOpen && onRepeat && (
        <div className="flex min-w-0 flex-col gap-2 rounded-lg bg-[var(--color-bg-hover)] p-3">
          <span className="text-[13px] font-semibold">Повтор: та же тема «{event.title}», тот же состав</span>
          <SlotTimePicker date={repeatDate} time={repeatTime} onDate={setRepeatDate} onTime={t => setRepeatTime(t)} minDate={mskDateKey(new Date())} dateLabel="Когда" />
          <label className="flex min-w-0 flex-col gap-1 text-[12.5px] text-[var(--color-text-secondary)]">
            Кого позвать
            <SearchMultiSelect options={event.attendees.map(a => ({ value: String(a.manager.id), label: a.manager.name, hint: a.departmentName }))}
              value={repeatWho} onChange={setRepeatWho} allLabel="Никого" unitLabel="менеджеров" ariaLabel="Кого позвать на повтор" className="min-h-11 w-full min-w-0" />
          </label>
          {repeatAt && repeatWho.length > 0 && (
            <AvailabilityWarning req={{
              bitrixIds: [...repeatWho.map(Number), ...(event.trainer ? [event.trainer.id] : [])],
              slots: [{ start: repeatAt, end: endOf(repeatAt, event.durationMin).toISOString() }],
            }} />
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={() => setRepeatOpen(false)} className="min-h-11 rounded-lg border border-[var(--color-border)] px-3 hover:bg-[var(--color-bg)]">Отмена</button>
            <button type="button" disabled={busy || !repeatAt || repeatWho.length === 0}
              onClick={() => { onRepeat(repeatAt, repeatWho.map(Number)); setRepeatOpen(false); }}
              className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 font-medium text-[var(--color-text-inverse)] disabled:opacity-50">Поставить повтор</button>
          </div>
        </div>
      )}

      <section className="flex min-w-0 flex-col gap-2">
        <h3 className="flex items-center gap-2 text-[13px] font-semibold">
          <Users size={15} /> Записаны: {event.enrolledCount}{event.capacity != null ? ` из ${event.capacity}` : ''}
          {full && open && <span className="rounded-full bg-[var(--color-bg-hover)] px-2 py-0.5 text-[11px] font-normal">мест нет</span>}
        </h3>

        {canAdd && (
          <div className="flex min-w-0 flex-col gap-2">
          {retro && <p className="text-[12.5px] text-[var(--color-text-muted)]">Занятие прошло. Добавьте тех, кто на нём был, — отметка «был» встанет сразу, без календаря и уведомлений.</p>}
          <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
            <SearchSelect
              options={options}
              value={pick}
              onChange={setPick}
              placeholder={managers.isLoading ? 'Загружаю менеджеров…' : options.length ? 'Выберите менеджера' : 'Некого записать'}
              searchPlaceholder="Поиск по имени или отделу"
              searchable
              ariaLabel="Менеджер для записи"
              disabled={(full && !retro) || busy || options.length === 0}
              className="min-h-11 min-w-0 flex-1"
            />
            <button type="button" disabled={!pick || (full && !retro) || busy}
              onClick={() => { onEnroll(Number(pick), goals, note); setPick(''); setNote(''); setGoals(event.metricIds); }}
              className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-4 font-medium text-[var(--color-text-inverse)] disabled:opacity-50">
              <UserPlus size={15} /> {retro ? 'Добавить — был' : 'Записать менеджера'}
            </button>
          </div>
          {pick && !retro && (
            <AvailabilityWarning req={{
              bitrixIds: [Number(pick)],
              slots: [{ start: event.startsAt, end: endOf(event.startsAt, event.durationMin).toISOString() }],
              exclude: { trainingEventId: event.id },
            }} />
          )}
          {pick && (
            <div className="flex min-w-0 flex-col gap-2 rounded-lg bg-[var(--color-bg-hover)] p-2">
              <label className="flex min-w-0 flex-col gap-1 text-[12.5px] text-[var(--color-text-secondary)]">
                Цель — какие показатели подтянуть
                <SearchMultiSelect options={metricOptions} value={goals} onChange={setGoals} allLabel="Без показателя"
                  unitLabel="показателя" searchPlaceholder="Поиск показателя" ariaLabel="Показатели цели" className="min-h-11 w-full min-w-0" />
              </label>
              <label className="flex min-w-0 flex-col gap-1 text-[12.5px] text-[var(--color-text-secondary)]">
                Зачем отправляете
                <textarea value={note} onChange={e => setNote(e.target.value)} rows={2} maxLength={2000}
                  placeholder="Например: просел CR ППП, теряет клиентов после КП"
                  className="min-h-11 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-base sm:text-sm outline-none focus:border-[var(--color-accent)]" />
              </label>
            </div>
          )}
          </div>
        )}
        {error && <p className="text-[13px] text-[var(--color-negative)]">{error}</p>}

        {event.attendees.length === 0 && hidden <= 0 ? (
          <p className="text-[13px] text-[var(--color-text-muted)]">Пока никто не записан.</p>
        ) : (
          <ul className="flex min-w-0 flex-col divide-y divide-[var(--color-border)] rounded-lg border border-[var(--color-border)]">
            {event.attendees.map(a => (
              <li key={a.manager.id} className={`flex min-w-0 items-start justify-between gap-2 px-3 py-2 ${started && !cancelled && a.attended === false ? 'bg-[var(--color-negative)]/5' : ''}`}>
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="min-w-0 truncate font-medium">{a.manager.name}</span>
                    {started && !cancelled && <AttendanceBadge attended={a.attended} />}
                    {a.outcome && <OutcomeBadge outcome={a.outcome} />}
                  </span>
                  {held && a.attended === false && a.taskerTaskId && (
                    <span className="text-[12px] text-[var(--color-negative)]">Не был — задача не закрыта, снова в очереди тренера. Не нужна — РОП снимает её.</span>
                  )}
                  <span className="block truncate text-[12px] text-[var(--color-text-muted)]">
                    {[a.departmentName, a.enrolledBy ? `записал(а) ${a.enrolledBy}` : null, a.taskerTaskId ? 'из задачи' : null].filter(Boolean).join(' · ')}
                  </span>
                  {(a.goalMetricIds.length > 0 || a.goalNote) && (
                    <span className="flex min-w-0 flex-col gap-0.5 text-[12px] text-[var(--color-text-secondary)]">
                      {a.goalMetricIds.length > 0 && <span className="flex min-w-0 flex-wrap items-center gap-1">Цель: <MetricChips ids={a.goalMetricIds} metrics={metricMap} /></span>}
                      {a.goalNote && <span className="break-words">«{a.goalNote}»</span>}
                    </span>
                  )}
                  {canManage && started && !cancelled && (
                    <span className="flex flex-wrap gap-1.5" role="group" aria-label={`Посещение: ${a.manager.name}`}>
                      {([true, false] as const).map(v => (
                        <button key={String(v)} type="button" disabled={busy} aria-pressed={a.attended === v}
                          onClick={() => onAttendance(a.manager.id, a.attended === v ? null : v)}
                          className={`min-h-11 rounded-lg border px-3 text-[13px] ${a.attended === v
                            ? v ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'border-[var(--color-negative)] text-[var(--color-negative)]'
                            : 'border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]'}`}>
                          {v ? 'Был' : 'Не был'}
                        </button>
                      ))}
                    </span>
                  )}
                  {canManage && onFeedback
                    ? <FeedbackEditor key={`${a.manager.id}|${a.feedback ?? ''}`} name={a.manager.name} value={a.feedback} busy={busy}
                        onSave={t => onFeedback(a.manager.id, t)} />
                    : a.feedback && <span className="break-words rounded-md bg-[var(--color-bg-hover)] px-2 py-1 text-[12.5px] text-[var(--color-text-secondary)]">Тренер: {a.feedback}</span>}
                  <ResultLines results={a.results} metrics={metricMap} />
                </span>
                {a.canUnenroll && (open || retro) && (
                  <button type="button" aria-label={`Отписать ${a.manager.name}`} title="Отписать" disabled={busy}
                    onClick={() => onUnenroll(a.manager.id)}
                    className="tap-target flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-lg text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-negative)]">
                    <X size={16} />
                  </button>
                )}
              </li>
            ))}
            {hidden > 0 && (
              <li className="px-3 py-2 text-[12.5px] text-[var(--color-text-muted)]">
                и ещё {hidden} {plural(hidden, 'менеджер', 'менеджера', 'менеджеров')} из других отделов
              </li>
            )}
          </ul>
        )}
      </section>
    </div>
  );
}

/** Комментарий тренера по менеджеру (Будковский 30.11): свёрнут в ссылку, пока пусто; видят тренер и РОП. */
function FeedbackEditor({ name, value, busy, onSave }: { name: string; value: string | null; busy: boolean; onSave: (text: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value ?? '');
  if (!editing) {
    return value ? (
      <button type="button" onClick={() => setEditing(true)} title="Изменить комментарий"
        className="min-h-9 self-start whitespace-pre-wrap break-words rounded-md bg-[var(--color-bg-hover)] px-2 py-1 text-left text-[12.5px] text-[var(--color-text-secondary)]">
        {value}
      </button>
    ) : (
      <button type="button" onClick={() => setEditing(true)}
        className="min-h-9 self-start text-[12.5px] font-medium text-[var(--color-accent)] hover:underline">
        + Комментарий по менеджеру
      </button>
    );
  }
  return (
    <span className="flex min-w-0 flex-col gap-1.5">
      <textarea value={text} onChange={e => setText(e.target.value)} rows={3} maxLength={4000} autoFocus
        aria-label={`Комментарий по менеджеру: ${name}`} placeholder="Как прошло, что подтянуть, на что обратить внимание РОПу"
        className="min-h-11 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-base outline-none focus:border-[var(--color-accent)] sm:text-sm" />
      <span className="flex flex-wrap gap-1.5">
        <button type="button" disabled={busy} onClick={() => { onSave(text.trim()); setEditing(false); }}
          className="min-h-11 rounded-lg bg-[var(--color-accent)] px-3 text-[13px] font-medium text-[var(--color-text-inverse)] disabled:opacity-60">Сохранить</button>
        <button type="button" onClick={() => { setText(value ?? ''); setEditing(false); }}
          className="min-h-11 rounded-lg border border-[var(--color-border)] px-3 text-[13px] hover:bg-[var(--color-bg-hover)]">Отмена</button>
        {value && (
          <button type="button" disabled={busy} onClick={() => { onSave(''); setEditing(false); }}
            className="min-h-11 rounded-lg px-3 text-[13px] text-[var(--color-negative)] hover:bg-[var(--color-bg-hover)]">Удалить</button>
        )}
      </span>
    </span>
  );
}
