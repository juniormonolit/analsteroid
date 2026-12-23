'use client';
// Карточка заказчика на доске повторки (вынесена из RepeatKanbanPage.tsx, ТЗ 08.12 «единый канбан», этап 3).
// Корпус — общий components/kanban/KanbanCard (вариант «panel»: внутри карточки много ссылок и кнопок, поэтому сама
// карточка не кнопка — открывает её заголовок); здесь — только содержимое по зонам (спецификация Fable 23.10).
import { useState } from 'react';
import { CheckSquare, ExternalLink, Moon, Phone, PhoneCall, PhoneMissed, Plus, AlertTriangle } from 'lucide-react';
import { Popover } from '@/components/ui/Popover';
import { KanbanCard as CardShell, type CardSignal } from '@/components/kanban/KanbanCard';
import { CardNoteLine, NextActivityChip } from '@/components/kanban/CardChips';
import type { MenuItem } from '@/components/kanban/ColumnHeader';
import type { BigDealInfo } from '@/features/big-deals-kanban/engine/types';
import { CLIENT_TYPE_STYLE, CLIENT_TYPE_SHORT, taskUrl, TOUCHES, fmtHideUntil, LOST_STAGES, WON_STAGES, AI_CANDIDATE_MIN, type ColumnKey } from '../../engine/config';
import type { KanbanCard } from '../../engine/board';
import type { TaskNote } from '../../engine/taskNotes';
import type { TagDef } from '../../engine/tagColors';
import { TagChip } from '../TagsModal';
import { TASK_STATE, noReplyOf } from '../taskState';
import { VERDICT } from '../TaskCheck';
import { CARD_BTN, FOCUS, MERGE_SOURCE, canSelectCol, canTaskCol, cardName, daysAgo, dealUrl, fmtDT, fmtDay, fmtDayYear, fmtSec, keyLabel, moneyShort, plural, shortName } from './format';
import { useBoardExtras } from './context';

export interface CardHandlers {
  canManage: boolean; viewerId: string | null;
  /** Автобрак колонки: открыть окно фильтра; сколько скрыто правилом с авто. */
  onAutoBrak: ((key: string, title: string) => void) | null; brakHidden: Record<string, number>;
  /** Режим выбора карточек для массовой постановки задач. */
  select: { has: (clientKey: string) => boolean; toggle: (c: KanbanCard) => void; addAll: (cs: KanbanCard[]) => void } | null;
  onAct: (a: CardAction, c: KanbanCard) => void;
  /** Склейка заказчиков: РОП и старше, флаг customer_merge. */
  canMerge: boolean; onUnmerge: (c: KanbanCard, m: KanbanCard['members'][number]) => void;
  onOpen: (c: KanbanCard) => void; onTask: (c: KanbanCard) => void;
  onReview: (c: KanbanCard) => void; onUnbrak: (c: KanbanCard) => void;
}

export function CardFor({ c, h }: { c: KanbanCard; h: CardHandlers }) {
  const sel = h.select && canSelectCol(c.column) ? h.select : null;
  return (
    <Card c={c} col={c.column} canManage={h.canManage} canMerge={h.canMerge} onUnmerge={m => h.onUnmerge(c, m)}
      selected={sel ? sel.has(c.clientKey) : null} onSelect={sel ? () => sel.toggle(c) : undefined}
      onOpen={() => h.onOpen(c)} onTask={() => h.onTask(c)} onReview={() => h.onReview(c)} onUnbrak={() => h.onUnbrak(c)}
      isOwn={!!h.viewerId && c.managerId === h.viewerId} onAct={a => h.onAct(a, c)} />
  );
}

function TypeChip({ type }: { type: string | null }) {
  const key = type ?? 'none';
  const st = CLIENT_TYPE_STYLE[key] ?? CLIENT_TYPE_STYLE.none;
  return (
    <span className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold"
      style={{ background: st.bg, color: st.fg, border: `1px ${st.dashed ? 'dashed' : 'solid'} ${st.border}` }}
      title={type ? undefined : 'Тип клиента не указан — заполните в карточке клиента'}>
      {type ? CLIENT_TYPE_SHORT[type] ?? type : 'Тип?'}
    </span>
  );
}

/** Тревоги карточки — одна зона, максимум два чипа (аудит Fable 20.10). С 23.10 (Fable, «наведите красоту и порядок»)
 *  здесь только то, что требует действия и не видно в других зонах: просрочка и приёмка — в блоке задачи, окно — в строке
 *  отгрузки, «спит» — иконкой, «сделка без задачи» — самой кнопкой «+ Задача» (стояла на 80 % карточек — шум). */
function alertsOf(c: KanbanCard, col: ColumnKey): { text: string; red: boolean }[] {
  const a: { text: string; red: boolean }[] = [];
  const t = c.task;
  if (col === 'review' && c.lostEarly) a.push({ text: `Отказ после ${c.attempts?.count ?? 0} из ${TOUCHES} попыток`, red: true });
  if (col === 'review' && c.dozvonFail) a.push({ text: `${TOUCHES} попытки без дозвона`, red: true });
  if (c.returned) a.unshift({ text: `Вернулся сам: ${c.returned.missed ? 'пропущенный' : 'звонил'} ${fmtDT(c.returned.at)} — перезвоните`, red: true });
  if (c.openDealInBrak) a.unshift({ text: `Сделка #${c.openDealInBrak} открыта в Битриксе — закройте`, red: true });
  if (c.wrongFunnel) a.unshift({ text: `Сделка в «${c.wrongFunnel.funnelName ?? 'первичной'}» — не в повторной`, red: true });
  if (col === 'touch_3' && !c.attempts?.reached) a.push({ text: '3 попытки без дозвона', red: true });
  if (t?.state === 'unread') a.push({ text: 'Задача не просмотрена', red: true });
  const callAfter = t && c.calls.some(x => !x.missed && x.sec > 20 && x.at > t.createdAt);
  if (t && (t.state === 'control' || t.state === 'done') && !callAfter) a.push({ text: 'Выполнено без звонка', red: true });
  if (c.attempts?.reached && col.startsWith('touch')) a.push({ text: 'Дозвонились — переведите стадию', red: false });
  return a;
}

/** «433 дн.» → «1 г. 2 мес.» (Fable 23.10: в «Золотых рыбках» трёхзначные дни — шум). */
const ageLabel = (d: number) => (d > 365 ? `${Math.floor(d / 365)} г.${Math.floor((d % 365) / 30.4) ? ` ${Math.floor((d % 365) / 30.4)} мес.` : ''}` : `${d} дн.`);

export type CardAction = 'hide' | 'request_hide' | 'accept_hide' | 'decline_hide' | 'brak_now' | 'unhide' | 'merge' | 'tags' | 'accept_task' | 'open_task' | 'open_ai' | 'task_check' | 'new_task' | 'reschedule';

/** Теги на карточке (миграция 245) — плашки в цветах тегов, перенос строкой. */
function CardTags({ ids }: { ids: number[] }) {
  const defs = useBoardExtras().tagDefs;
  const tags = ids.map(id => defs.get(id)).filter((t): t is TagDef => !!t);
  if (!tags.length) return null;
  return <div className="flex min-w-0 flex-wrap gap-1">{tags.map(t => <TagChip key={t.id} tag={t} />)}</div>;
}

/** Значок разбора звонков (владелец 23.10): Монолитик, как на вкладке браузера; бледный — разбору больше
 *  14 дней; красный кружок — расшифрованные звонки после разбора (есть что доразобрать). Клик — карточка
 *  клиента сразу на вкладке «ИИ-анализ». Видят только РОПы (право ИИ-анализа). */
/** Запрос менеджера (26.10): синий «?» в углу значка + строка в подсказке. */
const requestTitle = (r: NonNullable<KanbanCard['aiRequest']>) => `\nЗапросил разбор: ${r.by}, ${fmtDay(r.at)}${r.comment ? ` — «${r.comment}»` : ''}`;
function RequestDot() {
  return <span className="absolute -bottom-1.5 -right-1.5 inline-flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-[#1155cc] px-[3px] text-[9.5px] font-bold leading-none text-white ring-2 ring-[var(--color-bg)]">?</span>;
}

function AiBadge({ ai, request, onClick }: { ai: NonNullable<KanbanCard['ai']>; request: KanbanCard['aiRequest'] | null; onClick: () => void }) {
  const title = `Разбор звонков от ${fmtDay(ai.at)}${ai.fresh ? '' : ' — старше 14 дней, памятка в задачу уже не подставится'}`
    + (ai.newCalls ? `\nПосле него ${ai.newCalls} ${plural(ai.newCalls, 'новый звонок', 'новых звонка', 'новых звонков')} с расшифровкой — можно запустить разбор заново` : '')
    + (request ? requestTitle(request) : '')
    + '\nНажмите — открыть разбор';
  return (
    <button type="button" onClick={onClick} title={title} aria-label={title}
      className={`${FOCUS} tap-target relative inline-flex h-5 w-5 shrink-0 items-center justify-center rounded transition hover:scale-110`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- фавикон 32px, оптимизация не нужна */}
      <img src="/icon.png" alt="" width={18} height={18} className={`h-[18px] w-[18px] rounded-[4px] ${ai.fresh ? '' : 'opacity-45 grayscale'}`} />
      {ai.newCalls > 0 && (
        <span className="absolute -right-1.5 -top-1.5 inline-flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-[#cc0000] px-[3px] text-[9.5px] font-bold leading-none text-white ring-2 ring-[var(--color-bg)]">
          {ai.newCalls > 99 ? '99+' : ai.newCalls}
        </span>
      )}
      {request && <RequestDot />}
    </button>
  );
}

/** Кандидат на разбор: разбора нет, а звонков с расшифровкой много — бледный Монолитик с пунктиром и числом звонков. */
function AiCandidate({ calls, request, onClick }: { calls: number; request: KanbanCard['aiRequest'] | null; onClick: () => void }) {
  const title = `Разбора звонков ещё не было${calls ? `, а звонков с расшифровкой — ${calls}. Кандидат на ИИ-разбор.` : '.'}${request ? requestTitle(request) : ''}\nНажмите — открыть вкладку «ИИ-анализ»`;
  return (
    <button type="button" onClick={onClick} title={title} aria-label={title}
      className={`${FOCUS} tap-target relative inline-flex h-5 shrink-0 items-center gap-0.5 rounded border border-dashed pl-0.5 pr-1 text-[10px] font-semibold tabular-nums transition hover:border-[var(--color-accent)] hover:text-[var(--color-accent)] ${request ? 'border-[#1155cc] text-[#1155cc]' : 'border-[var(--color-border-strong)] text-[var(--color-text-muted)]'}`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- фавикон 32px */}
      <img src="/icon.png" alt="" width={14} height={14} className={`h-[14px] w-[14px] rounded-[3px] ${request ? '' : 'opacity-45 grayscale'}`} />
      {calls ? (calls > 99 ? '99+' : calls) : ''}
      {request && <RequestDot />}
    </button>
  );
}

const OFFER_SOURCE: Record<string, string> = { request: 'просил сам', priority: 'приоритет «Что предложить»', chain: 'по ходу стройки', history: 'статистика: следующей покупкой' };
/** «Предложить: Окна и двери · Кровля +3» — топ-5 потенциальных групп, полный список с источником — по наведению/тапу. */
function OfferLine({ offer }: { offer: NonNullable<KanbanCard['offer']> }) {
  const text = offer.map((o, i) => `${i + 1}. ${o.group} — ${OFFER_SOURCE[o.source] ?? o.source}${o.after ? ` (после «${o.after}»)` : ''}`).join('\n');
  return (
    <div className="flex min-w-0 items-baseline gap-1 text-[11.5px]">
      <span className="shrink-0 text-[var(--color-text-muted)]">Предложить:</span>
      <TapTip label="Что можно предложить" text={text}>
        <span className="min-w-0 truncate text-left font-medium text-[var(--color-text)] decoration-dotted underline-offset-2 hover:underline">
          {offer.slice(0, 2).map(o => o.group).join(' · ')}
        </span>
        {offer.length > 2 && <span className="shrink-0 text-[var(--color-text-muted)]">+{offer.length - 2}</span>}
      </TapTip>
    </div>
  );
}

/** Пометка «есть звонок — проверить» / итог проверки (владелец 23.10: «есть уведомление»). Только РОПу. */
function TaskCheckChip({ taskId, onOpen }: { taskId: number; onOpen: () => void }) {
  const st = useBoardExtras().checks[String(taskId)];
  if (!st || (!st.hasCall && !st.check)) return null;
  const v = st.check?.status === 'done' && st.check.verdict ? VERDICT[st.check.verdict] : null;
  const pending = st.check && (st.check.status === 'queued' || st.check.status === 'running');
  return (
    <button type="button" onClick={onOpen}
      title={v ? 'Звонок проверен на соответствие задаче — нажмите, чтобы посмотреть' : 'После задачи был звонок с расшифровкой — проверьте, выполнил ли менеджер задачу'}
      className={`${FOCUS} inline-flex min-h-7 items-center gap-1 self-start rounded px-1.5 text-[11px] font-semibold transition hover:opacity-85 active:scale-[0.98]`}
      style={v ? { background: v.bg, color: v.fg } : { background: '#fce5cd', color: '#b45f06' }}>
      <PhoneCall size={11} />
      {v ? `Звонок: ${v.label}` : pending ? 'Звонок проверяется…' : (<><span className="relative mr-0.5 inline-flex h-1.5 w-1.5 rounded-full bg-[#cc0000]" />Есть звонок — проверить</>)}
    </button>
  );
}

/** Подсказка, которая работает и на таче (владелец 23.10: hover-only title на телефоне не увидеть):
 *  на компьютере — по наведению, на телефоне — по нажатию (как «потенциал»). */
export function TapTip({ label, text, children }: { label: string; text: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen} side="top" align="start" className="w-max max-w-[min(280px,calc(100vw-16px))] whitespace-pre-line p-2 text-[12px] leading-snug text-[var(--color-text)]"
      trigger={
        <button type="button" aria-label={label} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}
          onClick={e => { e.preventDefault(); setOpen(true); }}
          className={`${FOCUS} inline-flex min-w-0 max-w-full cursor-help items-center gap-1`}>
          {children}
        </button>
      }>
      {text}
    </Popover>
  );
}

/** Последний комментарий по задаче — внутри блока задачи: 3 строки, длинный — «Показать целиком». */
function NoteBlock({ note }: { note: TaskNote }) {
  const [full, setFull] = useState(false);
  const long = note.text.length > 140 || note.text.split('\n').length > 3;
  return (
    <div className="border-l-2 border-[var(--color-accent)] pl-2 text-[11.5px] leading-snug">
      <div className="text-[var(--color-text-muted)]">{note.isResult ? 'Результат · ' : ''}{shortName(note.author)} · {fmtDT(note.at)}</div>
      <div className={`${full ? '' : 'line-clamp-3'} whitespace-pre-line text-[var(--color-text)]`}>{note.text}</div>
      {long && (
        <button type="button" onClick={() => setFull(v => !v)} className={`${FOCUS} mt-0.5 text-[11px] text-[var(--color-accent)] hover:underline`}>
          {full ? 'Свернуть' : 'Показать целиком'}
        </button>
      )}
    </div>
  );
}

/** Пункты «⋯» карточки — на доске и в окне задачи (владелец 04.12: действия повторки в окне, как у больших). */
export function cardMenuItems(c: KanbanCard, col: ColumnKey, o: { canManage: boolean; isOwn: boolean; canMerge: boolean }): { label: string; act: CardAction; danger?: boolean }[] {
  const { canManage, isOwn, canMerge } = o;
  const t = c.task;
  const openTask = !!t && t.state !== 'done' && t.state !== 'deferred';
  const isStage = col.startsWith('st_');
  return [
              ...(canManage && openTask && t!.state !== 'control' ? [{ label: 'Перенести срок…', act: 'reschedule' as const }] : []),
              ...(canManage && openTask && canTaskCol(col) ? [{ label: 'Ещё задача…', act: 'new_task' as const }] : []),
              ...(col.startsWith('pool') && canManage ? [{ label: 'Скрыть из пула', act: 'hide' as const }] : []),
              // Менеджер — из любой колонки (26.10: «буду строиться весной» при открытой сделке), кроме скрытых/брака/«Продано».
              ...(!canManage && isOwn && !c.hideRequest && col !== 'hidden' && col !== 'brak' && col !== 'st_sold' ? [{ label: 'Предложить скрыть', act: 'request_hide' as const }] : []),
              ...(canManage || isOwn ? [{ label: 'Теги…', act: 'tags' as const }] : []),
              ...(canMerge ? [{ label: 'Объединить с…', act: 'merge' as const }] : []),
              ...(canManage && (col.startsWith('pool') || col.startsWith('touch') || (isStage && col !== 'st_sold')) ? [{ label: 'Сразу в брак', act: 'brak_now' as const, danger: true }] : []),
            ]
}

function Card({ c, col, canManage, canMerge, onUnmerge, isOwn, selected, onSelect, onOpen, onTask, onReview, onUnbrak, onAct }: {
  c: KanbanCard; col: ColumnKey; canManage: boolean;
  canMerge: boolean; onUnmerge: (m: KanbanCard['members'][number]) => void;
  /** null — не в режиме выбора (или карточку нельзя выбрать). */
  selected: boolean | null; onSelect?: () => void;
  /** Заказчик смотрящего менеджера: «Скрыть» — только РОП, менеджер ПРЕДЛАГАЕТ (владелец 21.10). */
  isOwn: boolean;
  onAct: (a: CardAction) => void;
  onOpen: () => void; onTask: () => void; onReview: () => void; onUnbrak: () => void;
}) {
  // Раскладка по зонам — спецификация Fable 23.10 (владелец: «наведите красоту и порядок»): шапка → признаки → факты
  // → сделка → контакт → задача → тревоги → ОДНА кнопка. Повторы и сигналы «есть у всех» убраны.
  const isPool = col.startsWith('pool') || col === 'brak' || col === 'hidden';
  const isStage = col.startsWith('st_');
  const good = c.calls.filter(x => !x.missed && x.sec > 20);
  const alerts = alertsOf(c, col);
  const shownAlerts = alerts.slice(0, 2);
  const old = c.lastDeliveredAt ? daysAgo(c.lastDeliveredAt) : null;
  const t = c.task;
  const openTask = !!t && t.state !== 'done' && t.state !== 'deferred';
  const dealLabel = c.deal ? 'Задача' : c.lastLost ? 'Вернуть сделку + задача' : 'Сделка + задача';
  const extras = useBoardExtras();
  const note = extras.notes[String(t?.id ?? '')];
  const notesReady = extras.notesReady;
  const cardNote = extras.cardNotes[String(t?.id ?? '')];
  // «Закрыта без ответа» (ТЗ 03.12, п. 5): сдана, а исполнитель после постановки ничего не написал.
  const noReply = noReplyOf(c, { note: note ?? null, loaded: notesReady }) === true;
  const now = Date.now();
  const taskLate = openTask && t!.state !== 'control' && t!.deadlineAt && new Date(t!.deadlineAt).getTime() < now;
  // Полоса слева (Fable): красная тревога — красная, задача ждёт приёмки — жёлтая (общий корпус KanbanCard — signal).
  const signal: CardSignal = alerts.some(a => a.red) || taskLate ? 'negative' : t?.state === 'control' ? 'warning' : null;
  const windowLeft = col === 'pool_hot' && c.freshDays !== null ? Math.max(0, 22 - c.freshDays) : null;
  const act = (a: CardAction) => (a === 'new_task' ? onTask() : onAct(a));

  const menu: MenuItem[] = cardMenuItems(c, col, { canManage, isOwn, canMerge }).map(i => ({ label: i.label, danger: i.danger, onClick: () => act(i.act) }));

  // Корпус — общий KanbanCard (ТЗ 08.12, этап 3): полоса-сигнал, галочка «Выбрать», «⋯»; вариант panel — внутри ссылки и кнопки.
  return (
    <CardShell variant="panel" id={c.clientKey} onOpen={onOpen} signal={signal} selected={selected} onSelect={onSelect} menu={menu}
      title={<span className="line-clamp-2 text-[13.5px] leading-tight" title={t ? 'Открыть окно задачи: чат, звонки, решение, клиент' : 'Открыть карточку клиента'}>{cardName(c)}</span>}
      badge={(
        <div className="flex shrink-0 items-center gap-1">
          {c.ai && <AiBadge ai={c.ai} request={c.aiRequest ?? null} onClick={() => onAct('open_ai')} />}
          {!c.ai && (c.aiRequest || (c.aiCalls ?? 0) >= AI_CANDIDATE_MIN) && <AiCandidate calls={c.aiCalls ?? 0} request={c.aiRequest ?? null} onClick={() => onAct('open_ai')} />}
          {c.sleeping && col.startsWith('pool') && <TapTip label="Спит" text="Спит: давно нет движений по заказчику"><Moon size={12} className="text-[var(--color-text-muted)]" /></TapTip>}
          {c.profileType ? <TypeChip type={c.profileType} /> : (
            <span className="shrink-0 rounded border border-dashed border-[var(--color-border-strong)] px-1 text-[10.5px] text-[var(--color-text-muted)]" title="Тип клиента не указан — заполните в карточке клиента">Тип?</span>
          )}
        </div>
      )}>
    <div className="flex min-w-0 flex-col gap-1.5 text-[12px] leading-snug tabular-nums">
      {/* A. Менеджер и номер заказчика (имя, разбор, тип, «спит», ⋯ — в шапке корпуса). Номер — идентификатор, не действие:
          цветом текста, ↗ по наведению (на таче виден всегда). */}
      <div className="flex min-w-0 items-baseline justify-between gap-2 text-[11.5px] text-[var(--color-text-muted)]">
        <span className="min-w-0 truncate" title={c.currentManager ? `Сделку сейчас ведёт ${c.currentManager.name}. Продал — ${c.managerName}: заказчик числится за продавцом` : undefined}>
          {c.currentManager ? c.currentManager.name : c.managerName}
        </span>
        <a href={c.clientType === 'company' ? `https://td.monolit-crm.ru/crm/company/details/${c.clientId}/` : `https://td.monolit-crm.ru/crm/contact/details/${c.clientId}/`}
          target="_blank" rel="noreferrer" className={`${FOCUS} inline-flex shrink-0 items-center gap-0.5 hover:text-[var(--color-text)] hover:underline`}
          title={`${c.clientType === 'company' ? 'Компания' : 'Контакт'} #${c.clientId} в Битриксе${c.members.length ? ` (склеен с ${c.members.map(m => `#${m.key.slice(1)}`).join(', ')})` : ''} — по этому номеру заказчик ищется в канбане`}>
          #{c.clientId}<ExternalLink size={10} className="hover-reveal shrink-0" />
        </a>
      </div>

      {/* B. Признаки — только если есть. */}
      {(c.tags?.length > 0 || c.members.length > 0 || c.queued) && (
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {c.tags?.length > 0 && <CardTags ids={c.tags} />}
          {c.members.length > 0 && <MembersBadge c={c} canMerge={canMerge} onUnmerge={onUnmerge} />}
          {c.queued && (
            <span className="rounded bg-[var(--color-bg-surface)] px-1.5 py-0.5 text-[11px] text-[var(--color-text-secondary)]"
              title={`Задача выдастся автоматически, когда у менеджера освободится место (вкладка «Очередь»)${c.queued.by ? `. Поставил ${c.queued.by}` : ''}`}>
              В очереди · {fmtDay(c.queued.at)}
            </span>
          )}
        </div>
      )}

      {/* C. Факты: деньги — главное число; последняя отгрузка; группа; что предложить. */}
      <div className="min-w-0">
        <div className="text-[13px] text-[var(--color-text)]">
          <b className="font-semibold">{c.purchases}</b> {plural(c.purchases, 'отгрузка', 'отгрузки', 'отгрузок')} · <b className="font-semibold">{moneyShort(c.sumDelivered)}</b>
        </div>
        {/* Фильтр или сортировка «Сумма отгрузок за период» включены — сумма за период. */}
        {c.periodShipSum !== undefined && (
          <div className="text-[11.5px] text-[var(--color-text-secondary)]">За период: <b className="font-semibold text-[var(--color-text)]">{c.periodShipSum ? moneyShort(c.periodShipSum) : '—'}</b></div>
        )}
        {/* «Продано», ждёт отгрузки (колонка и «Свежие продажи» в «Сегодня»): главное — сама продажа, не прошлая отгрузка
            (собрание 12.11: «показывают отгрузки, а должны показывать продажи»). */}
        {col === 'st_sold' && c.deal && (
          <div className="mt-0.5 flex min-w-0 flex-wrap gap-x-1 text-[11.5px] text-[var(--color-text)]">
            <a href={dealUrl(c.deal.dealId)} target="_blank" rel="noreferrer" className={`${FOCUS} font-semibold hover:text-[var(--color-accent)] hover:underline`} title={`Проданная сделка #${c.deal.dealId} в Битриксе`}>
              Продажа {fmtDayYear(c.deal.soldAt ?? c.deal.createdAt)}
            </a>
            {c.deal.amount ? <span>· {moneyShort(c.deal.amount)}</span> : null}
            {c.deal.group && <span className="min-w-0 truncate text-[var(--color-text-secondary)]">· {c.deal.group}</span>}
          </div>
        )}
        {col === 'st_sold' && c.deal ? null : c.lastDeliveredAt ? (
          <div className="mt-0.5 flex min-w-0 flex-wrap gap-x-1 text-[11.5px] text-[var(--color-text-secondary)]">
            {c.lastDeliveredDealId ? (
              <a href={dealUrl(c.lastDeliveredDealId)} target="_blank" rel="noreferrer" className={`${FOCUS} hover:text-[var(--color-accent)] hover:underline`} title={`Сделка последней отгрузки #${c.lastDeliveredDealId} в Битриксе`}>
                Отгрузка {fmtDayYear(c.lastDeliveredAt)}
              </a>
            ) : <span>Отгрузка {fmtDayYear(c.lastDeliveredAt)}</span>}
            {/* Старая отгрузка подсвечивается там, где это сигнал (пул «Срочно» и «1 отгрузка»), а не у всех «рыбок». */}
            <span style={old !== null && old > 120 && (col === 'pool_1' || col === 'pool_hot') ? { color: 'var(--color-warning)' } : undefined}>· {old !== null ? ageLabel(old) : ''}</span>
            {windowLeft !== null && (
              <span className={windowLeft <= 3 ? 'font-semibold text-[var(--color-negative)]' : 'text-[var(--color-warning)]'}>· окно {windowLeft} дн.</span>
            )}
          </div>
        ) : <div className="text-[11.5px] text-[var(--color-text-muted)]">Отгрузок не было</div>}
        {c.lastDeliveredGroup && !(col === 'st_sold' && c.deal) && <div className="truncate text-[11.5px] text-[var(--color-text-muted)]" title={c.lastDeliveredGroup}>{c.lastDeliveredGroup}</div>}
        {(isPool || col.startsWith('touch')) && c.offer?.length > 0 && <div className="mt-0.5"><OfferLine offer={c.offer} /></div>}
      </div>

      {/* D. Сделка: в пуле «нет активной» — норма, не пишем; в стадиях стадия = колонка, не повторяем. */}
      {c.wrongFunnel && !c.deal ? (
        <a href={dealUrl(c.wrongFunnel.dealId)} target="_blank" rel="noreferrer" title="Повторная сделка заведена в первичной воронке — перенесите её в «Повторные» в Битриксе, тогда канбан её увидит"
          className={`${FOCUS} inline-flex max-w-full items-center gap-1 text-[11.5px] font-semibold text-[var(--color-negative)] hover:underline`}>
          <span className="truncate">#{c.wrongFunnel.dealId} · {c.wrongFunnel.stageName ?? ''} · {c.wrongFunnel.funnelName ?? 'первичная воронка'}</span><ExternalLink size={10} className="shrink-0" />
        </a>
      ) : c.deal && col === 'st_sold' ? null /* продажа уже показана в блоке C */ : c.deal ? (
        <a href={dealUrl(c.deal.dealId)} target="_blank" rel="noreferrer" title="Сделка в Битриксе"
          className={`${FOCUS} inline-flex max-w-full items-center gap-1 text-[11.5px] text-[var(--color-accent)] hover:underline`}>
          <span className="truncate">
            {col === 'review' && c.deal.lostAt ? `Отказ ${fmtDay(c.deal.lostAt)} · ${c.deal.stageName ?? ''}`
              : isStage ? `Сделка #${c.deal.dealId}${c.deal.amount ? ` · ${moneyShort(c.deal.amount)}` : ''}`
              : `#${c.deal.dealId} · ${c.deal.stageName ?? c.deal.stageId}`}
          </span>
          <ExternalLink size={10} className="hover-reveal shrink-0" />
        </a>
      ) : c.lastLost ? (
        <a href={dealUrl(c.lastLost.dealId)} target="_blank" rel="noreferrer" title="Последняя отказная повторная сделка в Битриксе"
          className={`${FOCUS} inline-flex max-w-full items-center gap-1 text-[11.5px] text-[var(--color-text-muted)] hover:text-[var(--color-accent)] hover:underline`}>
          <span className="truncate">Отказ {fmtDay(c.lastLost.lostAt)} · {c.lastLost.stageName}</span><ExternalLink size={10} className="hover-reveal shrink-0" />
        </a>
      ) : null}

      {/* E. Контакт (дозвон, воронка, разбор): попытки ●●○, последний разговор, недозвоны. */}
      {!isPool && (c.attempts || good[0] || c.missedCalls > 0) && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-[var(--color-text-secondary)]">
          {c.attempts && (
            <TapTip label="Попытки связаться" text={c.attempts.days.map((d, i) => `${i + 1}-я попытка: ${d.split('-').reverse().slice(0, 2).join('.')}`).join('\n') || 'Попыток ещё не было'}>
              <span className="inline-flex gap-0.5">
                {[0, 1, 2].map(i => (
                  <span key={i} className={`inline-block h-2 w-2 rounded-full ${i < Math.min(c.attempts!.count, TOUCHES) ? (c.attempts!.reached ? 'bg-[var(--color-positive)]' : 'bg-[var(--color-accent)]') : 'border border-[var(--color-border-strong)]'}`} />
                ))}
              </span>
              <span>{Math.min(c.attempts.count, TOUCHES)}/{TOUCHES}</span>
              {c.attempts.reached && <span className="font-semibold text-[var(--color-positive)]">дозвон</span>}
            </TapTip>
          )}
          {/* После первого дозвона кружки — заново (собрание 07.12, п. 2); серия до дозвона — мелко. */}
          {c.attempts?.contactAt && (
            <span className="text-[10.5px] text-[var(--color-text-muted)]" title={`Дозвонились ${fmtDT(c.attempts.contactAt)} — дальше попытки считаются заново`}>
              после дозвона {fmtDT(c.attempts.contactAt).slice(0, 5)} · до: {'●'.repeat(Math.min(c.attempts.before?.count ?? 0, TOUCHES))}{'○'.repeat(TOUCHES - Math.min(c.attempts.before?.count ?? 0, TOUCHES))} {Math.min(c.attempts.before?.count ?? 0, TOUCHES)}/{TOUCHES}
            </span>
          )}
          {/* После возврата на доработку кружки — заново (ТЗ 03.12, п. 7); старая серия — мелко. */}
          {c.attempts?.returnedAt && (
            <span className="text-[10.5px] text-[var(--color-text-muted)]" title={`Вернули на доработку ${fmtDT(c.attempts.returnedAt)} — попытки считаются заново`}>
              до возврата: {'●'.repeat(Math.min(c.attempts.before?.count ?? 0, TOUCHES))}{'○'.repeat(TOUCHES - Math.min(c.attempts.before?.count ?? 0, TOUCHES))} {Math.min(c.attempts.before?.count ?? 0, TOUCHES)}/{TOUCHES}
            </span>
          )}
          {good[0] && <span className="inline-flex items-center gap-0.5" title="Последний разговор"><Phone size={11} /> {fmtDT(good[0].at)} · {fmtSec(good[0].sec)}</span>}
          {c.missedCalls > 0 && <span className="inline-flex items-center gap-0.5 text-[var(--color-text-muted)]" title={`${c.missedCalls} недозвонов`}><PhoneMissed size={11} /> {c.missedCalls}</span>}
        </div>
      )}

      {/* F. Задача — свой блок: статус и срок, кто → кому (целиком, без обрезки чипа), проверка звонка, комментарий. */}
      {t && (
        <div className="flex min-w-0 flex-col gap-1 rounded-md bg-[var(--color-bg-surface)] px-2 py-1.5">
          {/* Блок задачи открывает окно задачи (ТЗ 03.12, п. 1): чат, звонки, решение — без похода в Битрикс. */}
          <button type="button" onClick={() => onAct('open_task')} title="Открыть окно задачи: чат, звонки, решение"
            className={`${FOCUS} -mx-1 flex min-h-8 items-center gap-2 rounded px-1 text-left hover:bg-[var(--color-bg-hover)]`}>
            <span className="whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-semibold" style={{ background: TASK_STATE[t.state].bg, color: TASK_STATE[t.state].fg }}>{TASK_STATE[t.state].label}</span>
            {noReply && <span className="whitespace-nowrap rounded bg-[var(--color-negative)] px-1.5 py-0.5 text-[11px] font-bold text-[var(--color-text-inverse)]" title="Менеджер сдал задачу, не написав в чат ни слова — звони, спрашивай">без ответа</span>}
            <span className="ml-auto shrink-0 text-[11px]">
              {taskLate ? <span className="font-semibold text-[var(--color-negative)]">просрочена {daysAgo(t.deadlineAt!)} дн.</span>
                : t.state === 'control' ? <span className="text-[var(--color-warning)]">ждёт приёмки{t.changedAt && daysAgo(t.changedAt) >= 1 ? ` ${daysAgo(t.changedAt)} дн.` : ''}</span>
                : openTask && t.deadlineAt ? <span className="text-[var(--color-text-muted)]">до {fmtDay(t.deadlineAt)}</span> : null}
            </span>
          </button>
          <a href={taskUrl(t.id)} target="_blank" rel="noreferrer" className={`${FOCUS} group/task flex min-w-0 items-center gap-1 text-[11.5px] text-[var(--color-text-muted)]`}
            title={`Задача #${t.id} в Битриксе — от ${fmtDT(t.createdAt)}${t.deadlineAt ? `, срок ${fmtDay(t.deadlineAt)}` : ''}`}>
            <span className="min-w-0 truncate group-hover/task:text-[var(--color-accent)] group-hover/task:underline">{shortName(t.createdByName)} → {shortName(t.responsibleName)}</span>
            <ExternalLink size={10} className="hover-reveal shrink-0" />
          </a>
          {/* «Дело на» по сделке задачи (собрание 07.12, п. 9) — тот же чип, что у больших. */}
          {c.deal && c.deal.dealId === t.dealId && c.deal.nextActivity !== undefined && !LOST_STAGES.has(c.deal.stageId) && !WON_STAGES.has(c.deal.stageId) && (
            <span className="text-[11.5px]"><NextActivityChip deal={{ closed: null, nextActivity: c.deal.nextActivity } as unknown as BigDealInfo} /></span>
          )}
          <TaskCheckChip taskId={t.id} onOpen={() => onAct('task_check')} />
          {note && <NoteBlock note={note} />}
          {cardNote && <CardNoteLine note={cardNote} />}
        </div>
      )}

      {/* G. Тревоги — только требующие действия. */}
      {shownAlerts.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {shownAlerts.map(a => (
            <span key={a.text} className="rounded px-1.5 py-0.5 text-[11px] font-semibold"
              style={a.red ? { background: 'var(--color-negative-soft)', color: 'var(--color-negative)' } : { background: 'color-mix(in srgb, var(--color-warning) 18%, transparent)', color: 'var(--color-warning)' }}>
              {a.red && <AlertTriangle size={10} className="mr-0.5 inline" />}{a.text}
            </span>
          ))}
          {alerts.length > 2 && <TapTip label="Ещё тревоги" text={alerts.slice(2).map(a => a.text).join('\n')}><span className="text-[11px] font-semibold text-[var(--color-text-muted)]">+{alerts.length - 2}</span></TapTip>}
        </div>
      )}

      {/* H. Служебные состояния: разбор, брак, скрыт, предложение скрыть. */}
      {c.review?.decision === 'return' && col === 'review' && (
        <div className="text-[11px] text-[var(--color-text-muted)]">Возвращено менеджеру {fmtDay(c.review.decidedAt)} · {c.review.decidedBy}</div>
      )}
      {c.brak && (
        <div className="text-[11px] text-[var(--color-text-muted)]">
          <span className="font-semibold text-[var(--color-negative)]">Брак</span> · {c.brak.by}, {fmtDay(c.brak.at)}
          {c.brak.comment && <span className="line-clamp-2 text-[var(--color-text-secondary)]">{c.brak.comment}</span>}
        </div>
      )}
      {c.hidden && (
        <div className="rounded-md bg-[var(--color-bg-surface)] px-2 py-1 text-[11.5px]">
          <div className="font-semibold text-[var(--color-text)]">Скрыт {fmtHideUntil(c.hidden.until)}</div>
          {c.hidden.comment && <div className="text-[var(--color-text-secondary)]">«{c.hidden.comment}»</div>}
          <div className="text-[var(--color-text-muted)]">{c.hidden.by}, {fmtDay(c.hidden.at)}</div>
        </div>
      )}
      {c.woke && (
        <div className="rounded-md bg-[var(--color-bg-surface)] px-2 py-1 text-[11.5px]">
          <div className="font-semibold text-[var(--color-text)]">Вернулся из скрытых · был скрыт до {c.woke.until.split('-').reverse().join('.')}</div>
          {c.woke.comment && <div className="text-[var(--color-text-secondary)]">«{c.woke.comment}»</div>}
          <div className="text-[var(--color-text-muted)]">{c.woke.by}</div>
        </div>
      )}
      {c.hideRequest && (
        <div className="rounded-md px-2 py-1 text-[11.5px]" style={{ background: 'color-mix(in srgb, var(--color-warning) 14%, transparent)' }}>
          <div className="font-semibold text-[var(--color-text)]">Предлагает скрыть {fmtHideUntil(c.hideRequest.until)}</div>
          <div className="text-[var(--color-text-secondary)]">«{c.hideRequest.comment}»</div>
          <div className="text-[var(--color-text-muted)]">{c.hideRequest.by}, {fmtDay(c.hideRequest.at)}</div>
          {canManage && (
            <div className="mt-1 grid grid-cols-2 gap-1.5">
              <button type="button" onClick={() => onAct('accept_hide')} className={`${CARD_BTN} min-h-10 rounded-md bg-[var(--color-warning)] px-2 text-xs font-medium text-[var(--color-text-inverse)] hover:opacity-90`}>Скрыть</button>
              <button type="button" onClick={() => onAct('decline_hide')} className={`${CARD_BTN} min-h-10 rounded-md border border-[var(--color-border)] px-2 text-xs font-medium hover:bg-[var(--color-bg-hover)]`}>Отклонить</button>
            </div>
          )}
        </div>
      )}

      {/* I. ОДНО действие (Fable): «Принять задачу…» важнее «+ Задача»; при открытой задаче кнопки нет («Ещё задача…» — в ⋯). */}
      {canManage && (() => {
        const btn = `${CARD_BTN} inline-flex min-h-11 w-full items-center justify-center gap-1 rounded-md px-2.5 text-xs font-medium hover:opacity-90`;
        if (t?.state === 'control') return <button type="button" onClick={() => onAct('accept_task')} className={`${btn} bg-[var(--color-positive)] text-[var(--color-text-inverse)]`}><CheckSquare size={13} /> Принять задачу…</button>;
        if (col === 'review') return <button type="button" onClick={onReview} className={`${btn} bg-[var(--color-accent)] text-[var(--color-text-inverse)]`}>{c.dozvonFail ? 'Разобрать: 3 попытки без дозвона' : 'Разобрать отказ'}</button>;
        if (col === 'hidden') return <button type="button" onClick={() => onAct('unhide')} className={`${btn} border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]`}>Вернуть в пул</button>;
        if (col === 'brak') return <button type="button" onClick={onUnbrak} className={`${btn} border border-[var(--color-border)] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]`}>Снять брак</button>;
        if (canTaskCol(col) && !openTask) return <button type="button" onClick={onTask} className={`${btn} bg-[var(--color-accent-soft)] text-[var(--color-accent)]`}><Plus size={13} /> {dealLabel}</button>;
        return null;
      })()}
    </div>
    </CardShell>
  );
}

/** «Объединено: N карточки» — из каких карточек Битрикса собран заказчик; РОП может разъединить. */
function MembersBadge({ c, canMerge, onUnmerge }: { c: KanbanCard; canMerge: boolean; onUnmerge: (m: KanbanCard['members'][number]) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen} align="start" className="w-[320px] max-w-[calc(100vw-16px)] p-3 text-[12.5px]"
      trigger={
        <button type="button" className="self-start rounded bg-[var(--color-bg-surface)] px-1.5 py-0.5 text-[11.5px] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]"
          title="Один человек — несколько карточек в Битриксе: отгрузки и потенциал посчитаны вместе">
          Объединено: {c.members.length + 1} {plural(c.members.length + 1, 'карточка', 'карточки', 'карточек')}
        </button>
      }>
      <div className="flex flex-col gap-2">
        <div className="font-semibold text-[var(--color-text)]">Один заказчик из нескольких карточек Битрикса</div>
        <div className="text-[var(--color-text-secondary)]">Главная: {cardName(c)} · {keyLabel(c.clientKey)}</div>
        {c.members.map(m => (
          <div key={m.key} className="flex items-center gap-2 border-t border-[var(--color-border)] pt-2">
            <div className="min-w-0 flex-1">
              <div className="truncate text-[var(--color-text)]">{m.name ?? keyLabel(m.key)}</div>
              <div className="text-[11.5px] text-[var(--color-text-muted)]">{keyLabel(m.key)} · {MERGE_SOURCE[m.source] ?? m.source}</div>
            </div>
            {canMerge && (
              <button type="button" onClick={() => { setOpen(false); onUnmerge(m); }}
                className="min-h-9 shrink-0 rounded-md border border-[var(--color-border)] px-2 text-[12px] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">Разъединить</button>
            )}
          </div>
        ))}
      </div>
    </Popover>
  );
}

