'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Ban, ChevronLeft, ChevronRight, History, Lock, Plus, Users, X } from 'lucide-react';
import { Drawer } from '@/components/ui/Drawer';
import { Modal } from '@/components/ui/Modal';
import { useIsTouch } from '@/lib/hooks/useMediaQuery';
import { canDragEvent, dropVerdict, movedEnough, type DropVerdict } from '../dragRules';
import type { TrainingClosure, TrainingEvent, TrainingQueueResponse, TrainingSlot, TrainingSlotsResponse, TrainingsResponse } from '../types';
import { CLOSURES_KEY, QUEUE_KEY, SLOTS_KEY, TRAININGS_KEY, fetchClosures, getJson, updateTraining } from './api';
import { ClosureEditDrawer, ClosureForm, ClosureList, closuresAt } from './Closures';
import { addDaysKey, ddmm, endOf, isoWeekday, mskDateKey, mskTime, plural, surname, weekStart, WEEKDAYS_SHORT } from './format';
import type { TrainingFormPreset } from './TrainingForm';
import { SlotAssemble, type SlotPick } from './SlotAssemble';

/**
 * Сетка недели тренера (по образцу его Excel): строки — слоты времени, колонки — Пн–Пт (Сб/Вс — если есть).
 * Правила (аудит 23.11, ai_docs/fresh_docs/TASKER_UX_AUDIT.md):
 * - подпись слота («Нулевой цикл · Питер · НЦ · очно») — один раз в заголовке строки, если она одинакова во все дни;
 *   иначе в ячейке маленький чип-закрепление («Москва»), а не текст на всю ячейку;
 * - занятие — заметная карточка: тема, отдел, места X/Y, фамилии;
 * - свободный будущий слот у тренера — видимая (и на таче) кнопка «Собрать занятие» → люди из очереди «Теория»;
 * - прошедшие слоты приглушены и без действий, сегодня — подписанная акцентная колонка;
 * - над сеткой — полоса «что делать»: сколько ждут в очереди / пустая неделя.
 * lg+ — таблица; уже — карточки по дням (на 768 с сайдбаром 5 колонок не читаются).
 * - перенос перетаскиванием (17.12): в таблице, мышью — зажать карточку и бросить в слот; подтверждение и тот же PATCH,
 *   что у «Изменить». На таче и в ленте дней — нет (долгое нажатие спорит со скроллом), там «Изменить».
 */
export function WeekGrid({ canManage, canEnroll, onOpen, onCreate, onOpenQueue, onOpenSettings, onCreateTask }: {
  canManage: boolean;
  /** Чип закрепления слота (напр. «Москва») у тренера ведёт в «Настройки» — там его меняют (Будковский 30.11). */
  onOpenSettings?: () => void;
  canEnroll: boolean;
  onOpen: (id: number) => void;
  onCreate: (preset: TrainingFormPreset) => void;
  onOpenQueue: () => void;
  /** РОП: тап по свободному окну — постановка задачи «Теория» (как на «Доске») с этим временем (правка 07.12). */
  onCreateTask?: (slot: string, durationMin: number) => void;
}) {
  const today = mskDateKey(new Date());
  const [monday, setMonday] = useState(() => weekStart(today));
  const [pick, setPick] = useState<SlotPick | null>(null);
  // Режим «тема выбрана»: свободные слоты подсвечены, клик — сборка с людьми этой темы.
  const [focusTheme, setFocusTheme] = useState<string | null>(null);
  // Телефон: показываем один день (лента дней сверху).
  const [phoneDay, setPhoneDay] = useState<string | null>(null);
  // Сетка ↔ лента дней — по ширине КОНТЕЙНЕРА, а не вьюпорта: при 1024 с сайдбаром контенту остаётся ~760px и
  // колонки по 110px рвали названия по слогам (прод 24.11). Таблица — только если колонка дня ≥ DAY_MIN.
  const boxRef = useRef<HTMLElement>(null);
  const [boxW, setBoxW] = useState(0);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setBoxW(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const sunday = addDaysKey(monday, 6);
  const slotsQ = useQuery({ queryKey: SLOTS_KEY, queryFn: () => getJson<TrainingSlotsResponse>('/api/tasker/trainings/slots') });
  const evQ = useQuery({
    queryKey: [...TRAININGS_KEY, 'week', monday],
    queryFn: () => getJson<TrainingsResponse>(`/api/tasker/trainings?from=${monday}&to=${sunday}`),
  });
  // Закрытое тренером время (299): серым «Закрыто: причина», без «Собрать занятие».
  const closQ = useQuery({ queryKey: [...CLOSURES_KEY, 'week', monday], queryFn: () => fetchClosures(monday, sunday), retry: false });
  const closures = closQ.data?.closures ?? [];
  const [closing, setClosing] = useState(false);
  const [editClosure, setEditClosure] = useState<TrainingClosure | null>(null);
  const queueQ = useQuery({
    queryKey: QUEUE_KEY,
    queryFn: () => getJson<TrainingQueueResponse>('/api/tasker/trainings/queue'),
    enabled: canManage || canEnroll,
  });

  const slots = useMemo(() => (slotsQ.data?.slots ?? []).filter(s => s.active), [slotsQ.data]);
  // Отменённые в сетке не показываем — это расписание, а не журнал.
  const events = useMemo(() => (evQ.data?.events ?? []).filter(e => !e.cancelledAt), [evQ.data]);

  const grid = useMemo(() => {
    const days = Array.from({ length: 7 }, (_, i) => addDaysKey(monday, i));
    const used = new Set<number>([1, 2, 3, 4, 5]);
    for (const s of slots) used.add(s.weekday);
    for (const e of events) used.add(isoWeekday(mskDateKey(e.startsAt)));
    const cols = days.filter(d => used.has(isoWeekday(d)));
    const slotAt = new Map<string, TrainingSlot>(slots.map(s => [`${s.weekday}|${s.startTime}`, s]));
    // Занятие не ровно по сетке («Теория» со своим временем РОПа — 11:10 при слоте 11:15) рисуется в ячейке слота,
    // который оно перекрывает, с подписью своего времени, — а не отдельной строкой рядом с пустым слотом.
    const rowOf = (e: TrainingEvent) => {
      const day = mskDateKey(e.startsAt);
      const own = mskTime(e.startsAt);
      const wd = isoWeekday(day);
      if (slotAt.has(`${wd}|${own}`)) return own;
      const st = Date.parse(e.startsAt);
      const en = st + e.durationMin * 60_000;
      const hit = slots.find(s => s.weekday === wd && Date.parse(`${day}T${s.startTime}:00+03:00`) < en
        && st < Date.parse(`${day}T${s.startTime}:00+03:00`) + s.durationMin * 60_000);
      return hit ? hit.startTime : own;
    };
    const times = new Set<string>(slots.map(s => s.startTime));
    for (const e of events) times.add(rowOf(e));
    const rows = [...times].sort();
    const evAt = new Map<string, TrainingEvent[]>();
    for (const e of events) {
      const k = `${mskDateKey(e.startsAt)}|${rowOf(e)}`;
      evAt.set(k, [...(evAt.get(k) ?? []), e]);
    }
    // Заголовок строки: длительность и подпись, общая для всех слотов этого времени (если одинакова).
    const rowInfo = new Map<string, { duration: number | null; meta: string; uniform: boolean }>();
    for (const t of rows) {
      const ss = cols.map(d => slotAt.get(`${isoWeekday(d)}|${t}`)).filter((s): s is TrainingSlot => !!s);
      const metas = new Set(ss.map(slotMeta));
      const uniform = ss.length === cols.length && metas.size === 1;
      rowInfo.set(t, { duration: ss[0]?.durationMin ?? null, meta: uniform ? [...metas][0] : '', uniform });
    }
    return { cols, rows, slotAt, evAt, rowInfo };
  }, [monday, slots, events]);

  const loading = slotsQ.isLoading || evQ.isLoading;
  const asTable = boxW >= SLOT_COL + grid.cols.length * DAY_MIN;
  const error = (slotsQ.error ?? evQ.error) as Error | null;
  const nowMs = Date.now();
  const startMsOf = (day: string, time: string) => Date.parse(`${day}T${time}:00+03:00`);

  // ── Перенос перетаскиванием (только таблица и мышь) ──
  const qc = useQueryClient();
  const isTouch = useIsTouch();
  const dragOn = asTable && !isTouch;
  const [drag, setDrag] = useState<{ e: TrainingEvent; x: number; y: number; target: { day: string; time: string } | null } | null>(null);
  const [confirm, setConfirm] = useState<{ e: TrainingEvent; day: string; time: string; startsAt: string; durationMin: number } | null>(null);
  const [moving, setMoving] = useState(false);
  const [moveErr, setMoveErr] = useState<string | null>(null);
  const [dropNote, setDropNote] = useState<string | null>(null);
  // Клик после перетаскивания не должен открывать детали.
  const suppressClickUntil = useRef(0);
  const verdictAt = (e: TrainingEvent, day: string, time: string): DropVerdict => {
    const slot = grid.slotAt.get(`${isoWeekday(day)}|${time}`) ?? null;
    const st = startMsOf(day, time);
    const cl = slot ? closuresAt(closures, st, st + slot.durationMin * 60_000) : [];
    return dropVerdict({
      event: e, day, time, slot,
      occupants: (grid.evAt.get(`${day}|${time}`) ?? []).map(o => ({ id: o.id, title: o.title })),
      closed: cl.length ? cl.map(c => c.reason).filter(Boolean).join('; ') : null,
      nowMs: Date.now(),
    });
  };
  const startDrag = (e: TrainingEvent, pe: React.PointerEvent) => {
    if (pe.button !== 0 || !pe.isPrimary) return;
    pe.preventDefault(); // без выделения текста и нативного drag; клик (детали) всё равно придёт
    const sx = pe.clientX, sy = pe.clientY;
    let started = false;
    let target: { day: string; time: string } | null = null;
    const move = (m: PointerEvent) => {
      if (!started) {
        if (!movedEnough(m.clientX - sx, m.clientY - sy)) return;
        started = true;
        setDropNote(null);
        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'grabbing';
      }
      const td = (document.elementFromPoint(m.clientX, m.clientY) as HTMLElement | null)?.closest<HTMLElement>('td[data-drop-day]');
      target = td ? { day: td.dataset.dropDay!, time: td.dataset.dropTime! } : null;
      setDrag({ e, x: m.clientX, y: m.clientY, target });
    };
    const finish = (drop: boolean) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', esc);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      if (!started) return;
      suppressClickUntil.current = Date.now() + 300;
      setDrag(null);
      if (!drop || !target) return;
      const v = verdictAt(e, target.day, target.time);
      if (v.ok) { setMoveErr(null); setConfirm({ e, day: target.day, time: target.time, startsAt: v.startsAt, durationMin: v.durationMin }); }
      else if (!v.same) setDropNote(`«${e.title}» не перенесено: ${v.reason.charAt(0).toLowerCase()}${v.reason.slice(1)}.`);
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    const esc = (k: KeyboardEvent) => { if (k.key === 'Escape') finish(false); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', esc);
  };
  const doMove = async () => {
    if (!confirm) return;
    setMoving(true); setMoveErr(null);
    try {
      // Тот же PATCH, что у «Изменить»: сервер проверит сетку и права, перенесёт задачи участников, напоминалку, календарь.
      await updateTraining(confirm.e.id, { startsAt: confirm.startsAt, durationMin: confirm.durationMin });
      setConfirm(null);
      qc.invalidateQueries({ queryKey: TRAININGS_KEY });
      qc.invalidateQueries({ queryKey: QUEUE_KEY });
    } catch (err) {
      setMoveErr(err instanceof Error ? err.message : String(err)); // карточка осталась на месте
    } finally {
      setMoving(false);
    }
  };
  const dropState = (day: string, time: string): 'ok' | 'bad' | null => {
    if (!drag?.target || drag.target.day !== day || drag.target.time !== time) return null;
    const v = verdictAt(drag.e, day, time);
    return v.ok ? 'ok' : v.same ? null : 'bad';
  };
  const ghostVerdict = drag?.target ? verdictAt(drag.e, drag.target.day, drag.target.time) : null;

  const freeFuture = grid.cols.reduce((n, d) => n + grid.rows.filter(t => {
    const slot = grid.slotAt.get(`${isoWeekday(d)}|${t}`);
    return slot && !grid.evAt.has(`${d}|${t}`) && startMsOf(d, t) > nowMs
      && !closuresAt(closures, startMsOf(d, t), startMsOf(d, t) + slot.durationMin * 60_000).length;
  }).length, 0);

  const queue = queueQ.data;
  const waitingGroups = (queue?.groups ?? [])
    .map(g => ({ id: g.metricId, label: g.label, items: g.items.filter(i => !i.event && !i.ownSlot) }))
    .filter(g => g.items.length > 0);
  const waiting = waitingGroups.reduce((s, g) => s + g.items.length, 0);
  const theme = waitingGroups.find(g => g.id === focusTheme) ?? null;

  const openSlot = (day: string, time: string, slot: TrainingSlot) => setPick({
    meta: slotMeta(slot),
    // Тема выбрана — первые по давности из неё (до «обычно берём»).
    preselect: theme ? theme.items.slice(0, queue?.group.target ?? 4).map(i => i.taskId) : undefined,
    preset: {
      startsAt: new Date(startMsOf(day, time)).toISOString(), durationMin: slot.durationMin, place: slot.place,
      slotId: slot.id, departmentLabel: slot.departmentLabel,
    },
  });

  /** Содержимое ячейки (одинаково для таблицы и списка по дням). */
  const cell = (day: string, time: string, showMeta: boolean) => {
    const evs = grid.evAt.get(`${day}|${time}`) ?? [];
    const slot = grid.slotAt.get(`${isoWeekday(day)}|${time}`) ?? null;
    const pending = confirm && confirm.day === day && confirm.time === time ? (
      <span key="pending" className="flex min-h-11 w-full min-w-0 items-center gap-1 rounded-lg border-2 border-dashed border-[var(--color-accent)] px-2 text-[12px] text-[var(--color-accent)]">
        <ArrowRight size={13} className="shrink-0" /><span className="min-w-0 truncate">сюда: {confirm.e.title}</span>
      </span>
    ) : null;
    if (evs.length) return [...evs.map(e => {
      const draggable = dragOn && canDragEvent(e, nowMs);
      return <EventCard key={e.id} e={e} compact={!showMeta} past={endOf(e.startsAt, e.durationMin).getTime() < nowMs}
        onOpen={() => { if (Date.now() < suppressClickUntil.current) return; onOpen(e.id); }}
        onDragStart={draggable ? pe => startDrag(e, pe) : undefined} dragging={drag?.e.id === e.id || confirm?.e.id === e.id}
        offTime={mskTime(e.startsAt) !== time ? `${mskTime(e.startsAt)}–${mskTime(endOf(e.startsAt, e.durationMin))}` : null} />;
    }), pending];
    if (pending) return pending;
    if (!slot) return null;
    const past = startMsOf(day, time) <= nowMs;
    const closed = past ? [] : closuresAt(closures, startMsOf(day, time), startMsOf(day, time) + slot.durationMin * 60_000);
    if (closed.length) {
      const why = closed.map(c => c.reason).filter(Boolean).join('; ');
      const cls = 'inline-flex min-h-11 w-full min-w-0 items-center gap-1 rounded-lg bg-[var(--color-bg-hover)] px-2 text-[12px] text-[var(--color-text-muted)]';
      const body = <><Ban size={12} className="shrink-0" /><span className="min-w-0 truncate">Закрыто{why ? `: ${why}` : ''}</span></>;
      // Тренеру — кнопка: клик открывает правку (23.12). Закрытий в ячейке несколько — остальные в списке над сеткой.
      return canManage ? (
        <button type="button" onClick={() => setEditClosure(closed[0])} title={`${why ? `Закрыто: ${why}` : 'Запись закрыта'} — нажмите, чтобы изменить`}
          className={`${cls} text-left hover:text-[var(--color-text)] hover:ring-1 hover:ring-[var(--color-border-strong)]`}>{body}</button>
      ) : <span title={why ? `Закрыто: ${why}` : 'Тренер закрыл запись'} className={cls}>{body}</span>;
    }
    // Подпись, которой нет в заголовке строки, — чипом (закрепление за отделом и т.п.).
    const tag = showMeta || !grid.rowInfo.get(time)?.uniform ? (slot.departmentLabel || slot.label) : null;
    if (past) {
      // Прошедший слот: тренер оформляет занятие задним числом («обучение было», Будковский 01.12) —
      // без календаря Битрикса, участники в карточке добавляются сразу с отметкой «был».
      if (!canManage) return <span title="Слот прошёл" className="px-1 text-[12px] text-[var(--color-text-muted)]">—</span>;
      return (
        <button type="button" title="Занятие было, но не заведено — оформить задним числом"
          onClick={() => onCreate({ startsAt: new Date(startMsOf(day, time)).toISOString(), durationMin: slot.durationMin, place: slot.place, slotId: slot.id, departmentLabel: slot.departmentLabel })}
          aria-label={`Оформить прошедшее занятие: ${WEEKDAYS_SHORT[isoWeekday(day)]} ${ddmm(day)}, ${time}`}
          className="inline-flex min-h-11 w-full min-w-0 items-center justify-center gap-1 rounded-lg px-2 text-[12px] text-[var(--color-text-muted)] outline-none hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-accent)] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]">
          <span className="hover-reveal inline-flex min-w-0 items-center gap-1">
            <History size={13} className="shrink-0" /><span className="hidden truncate pointer-fine:inline">задним числом</span>
          </span>
        </button>
      );
    }
    return (
      <div className="flex min-w-0 flex-col gap-1">
        {tag && (canManage && onOpenSettings ? (
          <button type="button" onClick={onOpenSettings} title={`Слот закреплён: ${tag}. Убрать или поменять — в «Настройках» (сетка слотов)`}
            className="inline-flex min-h-7 min-w-0 max-w-full items-center gap-1 self-start rounded bg-[var(--color-bg-hover)] px-1.5 py-0.5 text-[11px] text-[var(--color-text-secondary)] hover:text-[var(--color-accent)]">
            <Lock size={10} className="shrink-0" /><span className="truncate">{tag}</span>
          </button>
        ) : (
          <span title="Слот закреплён" className="inline-flex min-w-0 max-w-full items-center gap-1 self-start rounded bg-[var(--color-bg-hover)] px-1.5 py-0.5 text-[11px] text-[var(--color-text-secondary)]">
            <Lock size={10} className="shrink-0" /><span className="truncate">{tag}</span>
          </span>
        ))}
        {canManage ? (
          // Свободный слот визуально пустой (20 одинаковых кнопок — шум): на мыши «+ Собрать занятие» проявляется
          // по наведению/фокусу ячейки (hover-reveal), на таче виден только бледный «+», тап по ячейке — сборка.
          // В режиме выбранной темы — подсвечен всегда.
          <button type="button" onClick={() => openSlot(day, time, slot)}
            aria-label={`Собрать занятие: ${WEEKDAYS_SHORT[isoWeekday(day)]} ${ddmm(day)}, ${time}${theme ? ` · ${theme.label}` : ''}`}
            className={`group inline-flex min-h-11 w-full min-w-0 cursor-pointer items-center justify-center gap-1 rounded-lg px-2 text-[12.5px] text-[var(--color-accent)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${theme ? 'border border-dashed border-[var(--color-accent)] bg-[var(--color-bg)]' : 'hover:bg-[var(--color-bg-hover)]'}`}>
            <span className={`inline-flex min-w-0 items-center gap-1 ${theme ? '' : 'hover-reveal'}`}>
              <Plus size={14} className="shrink-0 opacity-70" />
              <span className={`truncate ${theme ? '' : 'hidden pointer-fine:inline'}`}>{theme ? 'Собрать сюда' : 'Собрать занятие'}</span>
            </span>
          </button>
        ) : canEnroll && onCreateTask ? (
          // РОП ставит задачу прямо из расписания (правка владельца 07.12): та же форма, что на «Доске», время — этот слот.
          <button type="button" onClick={() => onCreateTask(`${day}T${time}`, slot.durationMin)}
            aria-label={`Поставить задачу на обучение: ${WEEKDAYS_SHORT[isoWeekday(day)]} ${ddmm(day)}, ${time}`}
            className="group inline-flex min-h-11 w-full min-w-0 cursor-pointer items-center justify-center gap-1 rounded-lg px-2 text-[12.5px] text-[var(--color-accent)] outline-none hover:bg-[var(--color-bg-hover)] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]">
            <span className="hover-reveal inline-flex min-w-0 items-center gap-1">
              <Plus size={14} className="shrink-0 opacity-70" />
              <span className="hidden truncate pointer-fine:inline">Поставить задачу</span>
            </span>
          </button>
        ) : (
          <span className="text-[12px] text-[var(--color-text-muted)]">свободно</span>
        )}
      </div>
    );
  };

  // Полоса «что делать» над сеткой.
  const banner = !loading && !error && grid.rows.length > 0 && (
    theme ? (
      <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-xl border border-[var(--color-accent)] bg-[var(--color-accent-soft)] px-3 py-2 text-[13px]">
        <span className="min-w-0 flex-1"><b>{theme.label}</b> — ждут {theme.items.length}. Выберите подсвеченный свободный слот: люди подставятся.</span>
        <button type="button" onClick={() => setFocusTheme(null)} className="inline-flex min-h-11 items-center gap-1 rounded-lg px-3 text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]">
          <X size={14} /> Отменить
        </button>
      </div>
    ) : waiting > 0 ? (
      <div className="flex min-w-0 flex-col gap-2 rounded-xl border border-[var(--color-accent)]/30 bg-[var(--color-accent-soft)] px-3 py-2.5 text-[13px] sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1.5">
          <span><b>В очереди {waiting} {plural(waiting, 'человек', 'человека', 'человек')}</b>
            {canManage ? ' — выберите тему, затем свободный слот:' : ` по ${waitingGroups.length} ${plural(waitingGroups.length, 'теме', 'темам', 'темам')}.`}</span>
          <div className="flex min-w-0 flex-wrap gap-1.5">
            {waitingGroups.map(g => canManage ? (
              <button key={g.id} type="button" onClick={() => setFocusTheme(g.id)}
                className="inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-full border border-[var(--color-accent)]/40 bg-[var(--color-bg)] px-3 text-[12.5px] hover:border-[var(--color-accent)]">
                <span className="truncate">{g.label}</span><span className="tabular-nums text-[var(--color-accent)]">{g.items.length}</span>
              </button>
            ) : (
              <span key={g.id} className="max-w-full truncate rounded-full bg-[var(--color-bg)] px-3 py-1 text-[12.5px]">{g.label} · {g.items.length}</span>
            ))}
          </div>
        </div>
        <button type="button" onClick={onOpenQueue} className="min-h-11 shrink-0 self-start rounded-lg border border-[var(--color-accent)]/40 bg-[var(--color-bg)] px-3 font-medium text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)] sm:self-auto">
          Открыть очередь
        </button>
      </div>
    ) : events.length === 0 ? (
      <div className="min-w-0 rounded-xl border border-dashed border-[var(--color-border)] px-3 py-2.5 text-[13px] text-[var(--color-text-secondary)]">
        <b className="text-[var(--color-text)]">На этой неделе занятий нет.</b>{' '}
        {canManage
          ? `Очередь тренера пуста: люди попадают туда, когда РОП ставит задачу «Теория». Занятие можно собрать и вручную — нажмите на любой из ${freeFuture} свободных слотов.`
          : canEnroll
            ? 'Записать менеджера на обучение — задачей с типом «Теория» (попадёт в очередь тренера) или в карточке занятия во вкладке «Ближайшие».'
            : 'Когда тренер назначит занятие, оно появится здесь.'}
      </div>
    ) : null
  );

  const shownPhone = phoneDay && grid.cols.includes(phoneDay) ? phoneDay : grid.cols.includes(today) ? today : grid.cols[0];

  const dayHead = (d: string) => {
    const isToday = d === today;
    const past = d < today;
    return (
      // Перенос вместо наезда: «сегодня» встаёт под дату, если колонке не хватает ширины.
      <span className={`inline-flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 ${past ? 'text-[var(--color-text-muted)]' : ''}`}>
        <span className="whitespace-nowrap"><span className="font-semibold">{WEEKDAYS_SHORT[isoWeekday(d)]}</span> <span className="tabular-nums">{ddmm(d)}</span></span>
        {isToday && <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--color-accent)] px-2 py-px text-[11px] font-medium text-[var(--color-text-inverse)]">сегодня</span>}
      </span>
    );
  };

  return (
    <section ref={boxRef} className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="flex min-w-0 items-center gap-1">
          <button type="button" aria-label="Предыдущая неделя" onClick={() => setMonday(addDaysKey(monday, -7))}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] hover:bg-[var(--color-bg-hover)]">
            <ChevronLeft size={16} />
          </button>
          <span className="min-w-0 px-2 text-sm font-medium tabular-nums">{ddmm(monday)}–{ddmm(addDaysKey(monday, grid.cols.length > 5 ? 6 : 4))}</span>
          <button type="button" aria-label="Следующая неделя" onClick={() => setMonday(addDaysKey(monday, 7))}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] hover:bg-[var(--color-bg-hover)]">
            <ChevronRight size={16} />
          </button>
        </div>
        {monday !== weekStart(today) && (
          <button type="button" onClick={() => setMonday(weekStart(today))}
            className="min-h-11 rounded-lg px-3 text-sm text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]">К текущей неделе</button>
        )}
        {canManage && (
          <button type="button" onClick={() => setClosing(true)}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--color-border)] px-3 text-sm hover:bg-[var(--color-bg-hover)]">
            <Ban size={14} /> Закрыть время
          </button>
        )}
        {!loading && !error && (
          <span className="ml-auto min-w-0 text-[12.5px] text-[var(--color-text-muted)]">
            {events.length} {plural(events.length, 'занятие', 'занятия', 'занятий')} · свободно {freeFuture}
            {slotsQ.data?.trainer ? ` · тренер ${slotsQ.data.trainer.name}` : ''}
          </span>
        )}
      </div>

      {banner}

      {dropNote && (
        <div role="status" className="flex min-w-0 items-start gap-2 rounded-xl bg-[var(--color-negative-soft)] px-3 py-2 text-[13px] text-[var(--color-negative)]">
          <span className="min-w-0 flex-1 break-words">{dropNote}</span>
          <button type="button" aria-label="Скрыть" onClick={() => setDropNote(null)} className="tap-target shrink-0"><X size={14} /></button>
        </div>
      )}
      {dragOn && !drag && events.some(e => canDragEvent(e, nowMs)) && (
        <p className="-mt-1 text-[12px] text-[var(--color-text-muted)]">Перенести занятие — зажмите карточку и перетащите в другой слот.</p>
      )}

      {closures.length > 0 && (
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="text-[12.5px] text-[var(--color-text-secondary)]">Запись закрыта на этой неделе:</span>
          <ClosureList closures={closures} canManage={canManage} />
        </div>
      )}

      {loading ? (
        <div className="flex min-w-0 flex-col gap-2" aria-busy>
          {[0, 1, 2, 3].map(i => <div key={i} className="h-14 animate-pulse rounded-lg bg-[var(--color-bg-surface)]" />)}
        </div>
      ) : error ? (
        <div className="rounded-xl bg-[var(--color-bg-surface)] p-4 text-sm text-[var(--color-negative)]">
          {error.message}
          <button type="button" onClick={() => { slotsQ.refetch(); evQ.refetch(); }} className="ml-2 underline">Повторить</button>
        </div>
      ) : grid.rows.length === 0 ? (
        <div className="flex min-w-0 flex-col items-center gap-2 rounded-xl border border-dashed border-[var(--color-border)] px-4 py-8 text-center text-sm text-[var(--color-text-muted)]">
          <span>{canManage ? 'Сетка слотов пуста: задайте дни и время занятий во вкладке «Настройки».' : 'На этой неделе обучений нет.'}</span>
        </div>
      ) : (
        <>
          {/* Широкий контейнер — таблица как у тренера */}
          {asTable && (
          <div className="scroll-x rounded-xl bg-[var(--color-bg-surface)]">
            <table className="w-full table-fixed border-collapse text-[12.5px]">
              <thead>
                <tr>
                  <th style={{ width: SLOT_COL }} className="border-b border-[var(--color-border)] px-3 py-2.5 text-left text-[12px] font-medium text-[var(--color-text-muted)]">Слот</th>
                  {grid.cols.map(d => (
                    <th key={d} className={`border-b border-l border-[var(--color-border)] px-2 py-2.5 text-left font-normal ${d === today ? 'border-t-2 border-t-[var(--color-accent)] bg-[var(--color-accent-soft)]' : ''}`}>
                      {dayHead(d)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {grid.rows.map(t => {
                  const info = grid.rowInfo.get(t)!;
                  return (
                    <tr key={t} className="align-top">
                      <th scope="row" className="border-b border-[var(--color-border)] px-3 py-2 text-left font-normal">
                        <span className="block text-[13px] font-semibold tabular-nums">{t}{info.duration ? `–${mskTime(endOf(`${today}T${t}:00+03:00`, info.duration))}` : ''}</span>
                        {/* Подпись слота видна всем, кто видит сетку (Будковский 02.12: РОП не замечал серую мелочь). */}
                        {info.meta && <span className="mt-1 inline-flex max-w-full items-start gap-1 rounded bg-[var(--color-bg-hover)] px-1.5 py-0.5 text-[12px] font-medium leading-snug text-[var(--color-text-secondary)]"><Lock size={11} className="mt-0.5 shrink-0" /><span className="min-w-0 break-words">{info.meta}</span></span>}
                      </th>
                      {grid.cols.map(d => (
                        <td key={d} data-drop-day={dragOn ? d : undefined} data-drop-time={dragOn ? t : undefined}
                          className={`border-b border-l border-[var(--color-border)] p-1.5 ${(() => {
                            const st = dropState(d, t);
                            return st === 'ok' ? 'bg-[var(--color-accent-soft)] outline outline-2 -outline-offset-2 outline-[var(--color-accent)]'
                              : st === 'bad' ? 'bg-[var(--color-negative-soft)] outline outline-2 -outline-offset-2 outline-[var(--color-negative)]'
                                : d === today ? 'bg-[var(--color-accent-soft)]' : '';
                          })()}`}>
                          <div className="flex min-w-0 flex-col gap-1">{cell(d, t, false)}</div>
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          )}

          {/* Узкий контейнер (телефон, планшет, 1024 с сайдбаром) — лента дней (без скролла: 5–7 равных ячеек) и один день.
              Раньше на планшете дни шли сеткой в 2 колонки разной высоты — рваная раскладка с дырами (аудит, раунд 2). */}
          {!asTable && (<>
          <div className="grid min-w-0 gap-1" style={{ gridTemplateColumns: `repeat(${grid.cols.length}, minmax(0, 1fr))` }} role="tablist" aria-label="День недели">
            {grid.cols.map(d => {
              const on = d === shownPhone;
              const n = events.filter(e => mskDateKey(e.startsAt) === d).length;
              return (
                <button key={d} type="button" role="tab" aria-selected={on} onClick={() => setPhoneDay(d)}
                  className={`flex min-h-12 min-w-0 flex-col items-center justify-center rounded-lg text-[12px] ${on ? 'bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : d === today ? 'text-[var(--color-accent)] ring-1 ring-[var(--color-accent)]' : d < today ? 'text-[var(--color-text-muted)]' : 'bg-[var(--color-bg-surface)]'}`}>
                  <span className="font-semibold">{WEEKDAYS_SHORT[isoWeekday(d)]}</span>
                  <span className="tabular-nums">{d.slice(8)}</span>
                  <span aria-label={`${n} занятий`} className="flex h-1.5 gap-0.5">
                    {Array.from({ length: Math.min(n, 3) }, (_, i) => <span key={i} className={`size-1.5 rounded-full ${on ? 'bg-[var(--color-text-inverse)]' : 'bg-[var(--color-accent)]'}`} />)}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Выбранный день */}
          <div className="grid min-w-0 grid-cols-1 gap-3">
            {grid.cols.map(d => {
              const dayRows = grid.rows.filter(t => grid.evAt.has(`${d}|${t}`) || grid.slotAt.has(`${isoWeekday(d)}|${t}`));
              const shown = dayRows.filter(t => grid.evAt.has(`${d}|${t}`) || startMsOf(d, t) > nowMs);
              const hiddenPast = dayRows.length - shown.length;
              return (
                <div key={d} className={`${d === shownPhone ? 'flex' : 'hidden'} min-w-0 flex-col gap-1.5 rounded-xl bg-[var(--color-bg-surface)] p-2.5`}>
                  <h3 className="text-[13px]">{dayHead(d)}</h3>
                  {shown.length === 0 && (
                    <p className="text-[12.5px] text-[var(--color-text-muted)]">{d < today || hiddenPast ? 'Занятий не было' : 'Слотов нет'}</p>
                  )}
                  {shown.map(t => (
                    <div key={t} className="flex min-w-0 items-start gap-2 border-t border-[var(--color-border)] pt-1.5">
                      <span className="w-12 shrink-0 pt-1 text-[12.5px] font-semibold tabular-nums">{t}</span>
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        {/* Подпись слота — и когда в нём уже стоит занятие (чип в пустой ячейке её не покажет). */}
                        {(() => { const sl = grid.slotAt.get(`${isoWeekday(d)}|${t}`); const m = sl ? slotMeta(sl) : ''; return m && (grid.evAt.get(`${d}|${t}`)?.length ?? 0) > 0
                          ? <span className="inline-flex min-w-0 max-w-full items-center gap-1 self-start rounded bg-[var(--color-bg-hover)] px-1.5 py-0.5 text-[11.5px] font-medium text-[var(--color-text-secondary)]"><Lock size={10} className="shrink-0" /><span className="truncate">{m}</span></span>
                          : null; })()}
                        {cell(d, t, true)}
                      </div>
                    </div>
                  ))}
                  {hiddenPast > 0 && shown.length > 0 && (
                    <p className="border-t border-[var(--color-border)] pt-1.5 text-[11.5px] text-[var(--color-text-muted)]">
                      {hiddenPast} {plural(hiddenPast, 'слот', 'слота', 'слотов')} уже прошли
                    </p>
                  )}
                </div>
              );
            })}
          </div>
          </>)}
        </>
      )}

      {/* Тянущаяся карточка: следует за указателем, под ней — куда встанет или почему нельзя. */}
      {drag && (
        <div aria-hidden style={{ left: drag.x + 14, top: drag.y + 14 }}
          className="pointer-events-none fixed z-[90] flex max-w-[min(260px,calc(100vw-16px))] flex-col gap-0.5 rounded-lg border border-[var(--color-border)] border-l-[3px] border-l-[var(--color-accent)] bg-[var(--color-bg)] px-2 py-1.5 text-[12.5px] shadow-lg">
          <span className="line-clamp-2 font-semibold">{drag.e.title}</span>
          {drag.target && ghostVerdict ? (
            ghostVerdict.ok ? (
              <span className="text-[12px] text-[var(--color-accent)]">→ {WEEKDAYS_SHORT[isoWeekday(drag.target.day)]} {ddmm(drag.target.day)}, {drag.target.time}</span>
            ) : !ghostVerdict.same && <span className="text-[12px] text-[var(--color-negative)]">{ghostVerdict.reason}</span>
          ) : <span className="text-[12px] text-[var(--color-text-muted)]">наведите на слот</span>}
        </div>
      )}

      <Modal open={confirm !== null} onOpenChange={o => { if (!o && !moving) { setConfirm(null); setMoveErr(null); } }} title="Перенести занятие?">
        {confirm && (
          <div className="flex min-w-0 flex-col gap-3 text-sm">
            <p className="break-words">
              Перенести «{confirm.e.title}» на <b>{WEEKDAYS_SHORT[isoWeekday(confirm.day)].toLowerCase()} {ddmm(confirm.day)}, {confirm.time}</b>?
              <span className="block text-[12.5px] text-[var(--color-text-muted)]">
                Сейчас: {WEEKDAYS_SHORT[isoWeekday(mskDateKey(confirm.e.startsAt))].toLowerCase()} {ddmm(mskDateKey(confirm.e.startsAt))}, {mskTime(confirm.e.startsAt)}.
                Задачи участников, напоминание и календарь тренера в Битриксе перенесутся следом.
              </span>
            </p>
            {moveErr && <p role="alert" className="break-words rounded-lg bg-[var(--color-negative-soft)] px-3 py-2 text-[var(--color-negative)]">Не перенесено: {moveErr}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" disabled={moving} onClick={() => { setConfirm(null); setMoveErr(null); }}
                className="min-h-11 rounded-lg border border-[var(--color-border)] px-4 hover:bg-[var(--color-bg-hover)] disabled:opacity-50">Отмена</button>
              <button type="button" disabled={moving} onClick={doMove} autoFocus
                className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 font-medium text-[var(--color-text-inverse)] hover:opacity-90 disabled:opacity-60">
                {moving ? 'Переношу…' : 'Перенести'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      <ClosureEditDrawer closure={editClosure} onClose={() => setEditClosure(null)} />
      <Drawer open={closing} onOpenChange={setClosing} title="Закрыть запись">
        {closing && <ClosureForm initialDate={!asTable ? shownPhone : undefined} onDone={() => setClosing(false)} />}
      </Drawer>

      <Drawer open={pick !== null} onOpenChange={o => { if (!o) setPick(null); }} title="Собрать занятие">
        {pick && (
          <SlotAssemble key={pick.preset.startsAt} pick={pick}
            onDone={id => { setPick(null); setFocusTheme(null); onOpen(id); }}
            onManual={() => { const p = pick.preset; setPick(null); onCreate(p); }}
            onCancel={() => setPick(null)} />
        )}
      </Drawer>
    </section>
  );
}

/** «Нулевой цикл · Питер · НЦ · очно» */
function slotMeta(s: TrainingSlot): string {
  return [s.label, s.departmentLabel, s.isOffline ? 'очно' : null].filter(Boolean).join(' · ');
}

/** Ширина колонки «Слот» и минимум колонки дня в таблице, px. */
const SLOT_COL = 128;
const DAY_MIN = 150;

/** compact — ячейка таблицы: название без разрыва слов (2 строки + «…», полное — в title), одна фамилия «+N». */
function EventCard({ e, past, compact, onOpen, offTime, onDragStart, dragging }: {
  e: TrainingEvent; past: boolean; compact?: boolean; onOpen: () => void; offTime?: string | null;
  /** Есть — карточку можно тащить (мышь, таблица, право «Изменить», будущее). */
  onDragStart?: (pe: React.PointerEvent) => void;
  dragging?: boolean;
}) {
  const names = e.attendees.map(a => surname(a.manager.name));
  const shown = names.slice(0, compact ? 1 : 3);
  const more = e.enrolledCount - shown.length;
  const cap = e.capacity;
  const full = cap != null && e.enrolledCount >= cap;
  const small = cap != null && e.enrolledCount < 3;
  return (
    <button type="button" onClick={onOpen} onPointerDown={onDragStart} onDragStart={ev => ev.preventDefault()}
      title={[e.title, e.departmentLabel, names.join(', '), onDragStart ? 'Перенести — зажмите и перетащите в другой слот' : ''].filter(Boolean).join('\n')}
      className={`flex w-full min-w-0 flex-col gap-0.5 overflow-hidden rounded-lg border border-[var(--color-border)] border-l-[3px] bg-[var(--color-bg)] px-2 py-1.5 text-left shadow-sm hover:shadow ${onDragStart ? 'cursor-grab touch-none select-none' : ''} ${dragging ? 'opacity-40' : ''} ${past ? 'border-l-[var(--color-text-muted)] opacity-75' : small ? 'border-l-[var(--color-warning)]' : 'border-l-[var(--color-accent)]'}`}>
      {/* Без break-words: слово не рвётся по слогам; не влезает — обрезается многоточием строки (полное — в title). */}
      {offTime && <span title="Время занятия не совпадает со слотом" className="min-w-0 truncate text-[11.5px] font-medium tabular-nums text-[var(--color-warning)]">{offTime}</span>}
      <span className="line-clamp-2 min-w-0 text-[12.5px] font-semibold leading-snug [hyphens:none] [overflow-wrap:normal]">{e.title}</span>
      {e.departmentLabel && <span className="min-w-0 truncate text-[11.5px] text-[var(--color-text-secondary)]">{e.departmentLabel}</span>}
      <span className={`inline-flex min-w-0 items-center gap-1 whitespace-nowrap text-[11.5px] tabular-nums ${full ? 'text-[var(--color-negative)]' : 'text-[var(--color-text-secondary)]'}`}>
        <Users size={12} className="shrink-0" />{e.enrolledCount}{cap != null ? ` / ${cap}` : ''}
        {compact ? '' : past ? ' · прошло' : small ? ' · набирается' : ''}
      </span>
      <span className={`min-w-0 text-[11.5px] text-[var(--color-text-muted)] ${compact ? 'truncate' : 'break-words'}`}>
        {shown.length ? shown.join(', ') : e.enrolledCount ? '' : 'никто не записан'}{more > 0 ? ` +${more}` : ''}
      </span>
    </button>
  );
}
