'use client';
// Массовые действия режима «Выбрать» (вынесены из RepeatKanbanPage.tsx, ТЗ 08.12 «единый канбан», этап 3):
// «Поставить задачи» (по одной, с прогрессом), «В брак» (как «Сразу в брак» по каждой), «Разобрать» (одно решение на все
// отмеченные «На разборе»). Права и проверки — сервера, как у одиночного действия.
import { dealManager } from '../../cardManager';
import { ReplyTemplateButton } from '../ReplyTemplates';
import { useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { SearchSelect } from '@/components/ui/SearchSelect';
import {
  BRAK_REASONS, TOUCHES, LOST_STAGES, WON_STAGES, postponePresets } from '../../engine/config';
import type { KanbanCard } from '../../engine/board';
import { ParticipantsPicker, initialParticipants, participantsPayload } from '../ParticipantsPicker';
import { PostponePicker } from '../PostponePicker';
import { TimePicker } from '../TimePicker';
import { BTN_ACTIVE, BTN_IDLE, cardName, fieldCls, mskYmd, plural, post, rub, shortName, windowEnd } from './format';
import { ModeToggle, ReassignPicker, useTemplates, type ReassignOpts, type TaskMode } from './TaskModals';
import { AUTO_TEMPLATE, defaultHint, defaultTemplateFor } from '../../engine/templateChoice';

/** Массовая постановка (аудит 21.10): одна задача на каждого выбранного заказчика, сообщение —
 *  выбранный шаблон, заполненный по каждому заказчику на сервере. По одной, с прогрессом: каждая
 *  задача — несколько вызовов Битрикса, пачкой запрос упёрся бы в таймаут прокси. */
export function BulkTaskModal({ cards, loadOf, limit, reassign, onClose, onDone }: {
  cards: KanbanCard[]; loadOf: (managerId: string) => number; limit: number; reassign: ReassignOpts | null; onClose: () => void; onDone: () => void;
}) {
  const [newManager, setNewManager] = useState('');
  const { templates, dailyLimit } = useTemplates();
  // «В очередь» по умолчанию для пачки (владелец 22.10: «чтобы задачи не сыпались на менеджера»).
  const [mode, setMode] = useState<TaskMode>(cards.length > 3 ? 'queue' : 'now');
  const [qComment, setQComment] = useState('');
  const [queued, setQueued] = useState<{ added: number; updated: number; skipped: number } | null>(null);
  const [templateId, setTemplateId] = useState<string>('');
  // Есть отдельный шаблон для юрлиц — по умолчанию каждому заказчику свой (24.12).
  const byType = templates.some(t => t.isDefaultUl);
  const tid = templateId || (byType ? AUTO_TEMPLATE : String(defaultTemplateFor(templates)?.id ?? ''));
  const tidValue = tid === AUTO_TEMPLATE ? AUTO_TEMPLATE : tid ? Number(tid) : undefined;
  // 'date' — своя дата для всех (18.11, владелец: «не хватает возможности поставить нужную дату при постановке нескольких задач»).
  const [deadlineMode, setDeadlineMode] = useState<'today' | 'window' | '3' | '7' | 'date'>('window');
  const [customDate, setCustomDate] = useState(() => mskYmd(Date.now(), 1));
  const [deadlineTime, setDeadlineTime] = useState('19:00');
  const [results, setResults] = useState<Map<string, { ok: boolean; text: string }>>(new Map());
  const [running, setRunning] = useState(false);
  const [parts, setParts] = useState(initialParticipants);
  const stop = useRef(false);

  // Перегрузка: сколько задач у менеджера станет после постановки.
  const perMgr = new Map<string, { name: string; n: number }>();
  for (const c of cards) { const m = perMgr.get(c.managerId) ?? { name: c.managerName, n: 0 }; m.n++; perMgr.set(c.managerId, m); }
  const over = [...perMgr].filter(([id, m]) => loadOf(id) + m.n > limit);
  const done = results.size;

  const runQueue = async () => {
    setRunning(true);
    try {
      const j = await post({ action: 'queue_add', items: cards.map(c => ({ clientKey: c.clientKey, managerId: c.managerId })),
        templateId: tidValue, comment: qComment, deadlineTime, newManagerId: newManager || undefined,
        // Своя дата в очереди = «выдать в этот день» со сроком в день выдачи (миграция 263, not_before).
        ...(deadlineMode === 'date' ? { deadlineRule: 'today', notBefore: customDate > mskYmd(Date.now()) ? customDate : undefined } : { deadlineRule: deadlineMode }),
        participants: participantsPayload(parts) });
      setQueued(j);
    } catch (e) { alert(e instanceof Error ? e.message : String(e)); }
    setRunning(false);
  };
  const run = async () => {
    if (mode === 'queue') return runQueue();
    setRunning(true); stop.current = false;
    for (const c of cards) {
      if (stop.current) break;
      if (results.get(c.clientKey)?.ok) continue;
      const deadline = deadlineMode === 'date' ? customDate : deadlineMode === 'window' ? windowEnd(c) : deadlineMode === 'today' ? mskYmd(Date.now()) : mskYmd(Date.now(), Number(deadlineMode));
      try {
        const j = await post({ action: 'create_task', clientKey: c.clientKey, managerId: c.managerId, column: c.column, text: '', templateId: tidValue, deadline, deadlineTime, newManagerId: newManager && newManager !== c.managerId ? newManager : undefined, participants: participantsPayload(parts) });
        setResults(m => new Map(m).set(c.clientKey, { ok: true, text: `задача #${j.taskId}` }));
      } catch (e) {
        setResults(m => new Map(m).set(c.clientKey, { ok: false, text: e instanceof Error ? e.message : String(e) }));
      }
    }
    setRunning(false);
  };
  const okCount = [...results.values()].filter(r => r.ok).length;
  const finished = !running && done > 0;

  return (
    <Modal open onOpenChange={o => { if (!o && !running) { if (okCount || queued) onDone(); onClose(); } }} title={`Задачи · ${rub.format(cards.length)} заказчиков`} desktopWidth="sm:max-w-2xl">
      {queued ? (
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-[var(--color-text)]">
            В очередь: новых {rub.format(queued.added)}, обновлено {rub.format(queued.updated)}{queued.skipped ? `, пропущено ${queued.skipped} (не у этих менеджеров)` : ''}.
            Задачи будут выдаваться менеджерам по срочности, пока у них активных меньше {limit}, — не больше {dailyLimit} в день каждому, по будням с 9 до 18.
            Прогноз и порядок — во вкладке «Очередь».
          </p>
          <button type="button" onClick={() => { onDone(); onClose(); }} className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 text-[var(--color-text-inverse)]">Готово</button>
        </div>
      ) : (
      <div className="flex flex-col gap-3 text-sm">
        <ModeToggle mode={mode} onChange={setMode} />
        <p className="rounded-lg bg-[var(--color-bg-surface)] p-3 text-[var(--color-text-secondary)]">
          Каждому заказчику — своя задача в проекте «Повторные продажи» по тем же правилам, что у кнопки на карточке
          (сделка создаётся, возвращается из отказа или берётся текущая). Сообщение — шаблон, заполненный данными каждого заказчика.
        </p>
        <label className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
          Шаблон сообщения
          <SearchSelect ariaLabel="Шаблон сообщения" value={tid} onChange={setTemplateId}
            options={templates.length ? [...(byType ? [{ value: AUTO_TEMPLATE, label: 'Свой для ЧЛ и для ЮЛ' }] : []),
              ...templates.map(t => ({ value: String(t.id), label: `${t.name}${defaultHint(t) ? ` · ${defaultHint(t)}` : ''}` }))] : [{ value: '', label: 'Шаблонов нет — задачи без сообщения' }]}
            className="w-full justify-start bg-[var(--color-bg)]" />
        </label>
        <div className="flex flex-col gap-1.5">
          <span className="text-[var(--color-text-secondary)]">Срок задач</span>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {([['today', 'Сегодня'], ['window', 'До конца окна — у каждого свой'], ['3', '+3 дня'], ['7', '+7 дней'], ['date', 'Своя дата']] as const).map(([v, l]) => (
              <button key={v} type="button" onClick={() => setDeadlineMode(v)} className={deadlineMode === v ? BTN_ACTIVE : BTN_IDLE}>{l}</button>
            ))}
          </div>
          {deadlineMode === 'date' && (
            <label className="flex flex-wrap items-center gap-2 text-[var(--color-text-secondary)]">
              Дата
              <input type="date" value={customDate} min={mskYmd(Date.now())} onChange={e => e.target.value && setCustomDate(e.target.value)} aria-label="Срок задач — дата" className={`${fieldCls} min-h-11 w-44`} />
              {mode === 'queue' && customDate > mskYmd(Date.now()) && <span className="text-xs text-[var(--color-text-muted)]">В очереди: задачи выдадутся не раньше этой даты, срок — в день выдачи.</span>}
            </label>
          )}
          <TimePicker value={deadlineTime} onChange={setDeadlineTime} />
        </div>
        {reassign && <ReassignPicker opts={reassign} currentId={null} value={newManager} onChange={setNewManager} />}
        <ParticipantsPicker value={parts} onChange={setParts} managerIds={newManager ? [newManager] : [...new Set(cards.map(c => dealManager(c).id))]} />
        {mode === 'queue' && (
          <label className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
            Добавка от РОПа ко всем (необязательно)
            <ReplyTemplateButton ctx={null} onInsert={t => setQComment(c => (c.trim() ? `${c.trimEnd()}\n${t}` : t))} />
            <textarea value={qComment} onChange={e => setQComment(e.target.value)} rows={3} placeholder="Добавится в конце каждого сообщения" className={fieldCls} />
          </label>
        )}
        {mode === 'now' && over.length > 0 && (
          <div className="rounded-lg bg-[#fff2cc] p-2 text-[#7f6000]">
            <AlertTriangle size={13} className="mr-1 inline" />Станут перегружены (норма {limit}):{' '}
            {over.map(([id, m]) => `${shortName(m.name)} — ${loadOf(id) + m.n}`).join(', ')}. Поставить всё равно можно.
          </div>
        )}
        {done > 0 && (
          <div className="flex flex-col gap-1">
            <div className="h-2 overflow-hidden rounded-full bg-[var(--color-bg-surface)]">
              <div className="h-full bg-[var(--color-accent)] transition-all" style={{ width: `${(done / cards.length) * 100}%` }} />
            </div>
            <div className="text-xs text-[var(--color-text-muted)]">Готово {done} из {cards.length}{okCount < done ? ` · с ошибкой ${done - okCount}` : ''}</div>
            <ul className="max-h-48 overflow-y-auto text-xs">
              {cards.filter(c => results.has(c.clientKey)).map(c => {
                const r = results.get(c.clientKey)!;
                return <li key={c.clientKey} className={r.ok ? 'text-[var(--color-text-secondary)]' : 'text-[var(--color-negative)]'}>{cardName(c)} — {r.text}</li>;
              })}
            </ul>
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {running ? (
            <button type="button" onClick={() => { stop.current = true; }} className="min-h-11 rounded-lg border border-[var(--color-border)] px-4">Остановить</button>
          ) : (
            <>
              <button type="button" onClick={() => { if (okCount) onDone(); onClose(); }} className="min-h-11 rounded-lg px-4 text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">{finished ? 'Закрыть' : 'Отмена'}</button>
              {(!finished || okCount < cards.length) && (
                <button type="button" onClick={run} className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 text-[var(--color-text-inverse)]">
                  {finished ? 'Повторить ошибочные' : mode === 'queue' ? `В очередь · ${rub.format(cards.length)}` : `Поставить ${rub.format(cards.length)} ${plural(cards.length, 'задачу', 'задачи', 'задач')}`}
                </button>
              )}
            </>
          )}
        </div>
      </div>
      )}
    </Modal>
  );
}


/** Массовый брак (владелец 28.10): общие причина и комментарий; по каждой карточке — «Сразу в брак» (отметка брака,
 *  открытая повторная сделка закрывается в Битриксе в стадию по причине). По одной, с прогрессом и ошибками. */
export function BulkBrakModal({ cards: initial, onClose, onDone }: { cards: KanbanCard[]; onClose: () => void; onDone: () => void }) {
  // Список фиксируем при открытии: onDone снимает выбор, а окно с итогом ещё открыто.
  const [cards] = useState(initial);
  const [reason, setReason] = useState<string>('nothing_needed');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const [errors, setErrors] = useState<{ name: string; error: string }[]>([]);
  const [finished, setFinished] = useState(false);
  const withDeal = cards.filter(c => c.deal && !LOST_STAGES.has(c.deal.stageId) && !WON_STAGES.has(c.deal.stageId)).length;
  const submit = async () => {
    if (!confirm(`Отправить в брак ${cards.length} ${plural(cards.length, 'заказчика', 'заказчиков', 'заказчиков')}?${withDeal ? ` Открытые сделки (${withDeal}) закроются в Битриксе.` : ''}`)) return;
    setBusy(true); setDone(0); setErrors([]);
    const errs: { name: string; error: string }[] = [];
    for (const c of cards) {
      try {
        await post({ action: 'brak_now', clientKey: c.clientKey, managerId: c.managerId, column: c.column, reason, comment, dealId: c.deal?.dealId ?? c.openDealInBrak ?? undefined });
      } catch (e) { errs.push({ name: cardName(c), error: e instanceof Error ? e.message : String(e) }); }
      setDone(n => n + 1);
    }
    setErrors(errs); setBusy(false); setFinished(true);
    onDone();
  };
  return (
    <Modal open onOpenChange={o => { if (!o && !busy) onClose(); }} title={`В брак · ${cards.length} ${plural(cards.length, 'заказчик', 'заказчика', 'заказчиков')}`} desktopWidth="sm:max-w-md">
      <div className="flex flex-col gap-3 text-sm">
        {finished ? (
          <>
            <p className="text-[var(--color-text)]">Готово: в брак {cards.length - errors.length} из {cards.length}.</p>
            {errors.length > 0 && (
              <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto text-[12.5px]">
                {errors.map((e, i) => <li key={i}><b>{e.name}</b>: <span className="text-[var(--color-negative)]">{e.error}</span></li>)}
              </ul>
            )}
            <div className="flex justify-end"><button type="button" onClick={onClose} className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 text-[var(--color-text-inverse)]">Закрыть</button></div>
          </>
        ) : (
          <>
            <div className="text-[var(--color-text-secondary)]">
              Все отмеченные заказчики уйдут в «Брак» без разбора отказа — с одной причиной и комментарием.
              {withDeal ? ` У ${withDeal} открыта повторная сделка — она закроется в Битриксе в отказную стадию по причине, комментарий — в ленту сделки.` : ''}
              {' '}Вернуть можно кнопкой «Снять брак».
            </div>
            <label className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
              Причина
              <SearchSelect ariaLabel="Причина брака" value={reason} onChange={setReason}
                options={BRAK_REASONS.map(r => ({ value: r.value, label: r.label }))} className="w-full justify-start bg-[var(--color-bg)]" />
            </label>
            <label className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
              Комментарий (всем)
              <ReplyTemplateButton ctx={null} onInsert={t => setComment(c => (c.trim() ? `${c.trimEnd()}\n${t}` : t))} />
              <textarea value={comment} onChange={e => setComment(e.target.value)} rows={3} placeholder="Разовые покупки, повторов не будет" className={fieldCls} />
            </label>
            {busy && (
              <div className="flex flex-col gap-1">
                <div className="h-2 overflow-hidden rounded bg-[var(--color-bg-hover)]"><div className="h-full bg-[var(--color-negative)]" style={{ width: `${(done / cards.length) * 100}%` }} /></div>
                <span className="text-[12px] text-[var(--color-text-muted)]">{done} из {cards.length}…</span>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={onClose} disabled={busy} className="min-h-11 rounded-lg px-4 text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50">Отмена</button>
              <button type="button" disabled={busy} onClick={submit}
                className="min-h-11 rounded-lg bg-[var(--color-negative)] px-4 text-[var(--color-text-inverse)] disabled:opacity-50">{busy ? 'Отправляю…' : `В брак · ${cards.length}`}</button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

/** Разбор скопом (собрание 12.11; владелец 13.11 «Да»): одно решение на все отмеченные карточки «На разборе» —
 *  тот же запрос, что у ReviewModal, по каждой. Брак без дозвона и до трёх попыток — только с комментарием (как поштучно). */
export function BulkReviewModal({ cards: initial, onClose, onDone }: { cards: KanbanCard[]; onClose: () => void; onDone: () => void }) {
  const [cards] = useState(initial);
  const [decision, setDecision] = useState<'brak' | 'no_answer' | 'return' | 'postpone'>('brak');
  const [reason, setReason] = useState<string>('nothing_needed');
  const [comment, setComment] = useState('');
  const [until, setUntil] = useState(postponePresets()[0].value);
  const [parts, setParts] = useState(initialParticipants);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const [errors, setErrors] = useState<{ name: string; error: string }[]>([]);
  const [finished, setFinished] = useState(false);
  const touches = (c: KanbanCard) => c.attempts?.reached ? TOUCHES : Math.min(c.attempts?.count ?? 0, TOUCHES);
  const needComment = decision === 'return' || decision === 'postpone'; // брак — без обязательного комментария (владелец 18.12)
  const ready = (!needComment || comment.trim().length >= 3) && (decision !== 'postpone' || !!until);
  const OPTIONS = [
    { v: 'brak' as const, label: 'Брак', hint: 'Отказ подтверждён — заказчики уходят из пула (открытые сделки дозвона закроются по причине)' },
    { v: 'no_answer' as const, label: 'Недозвон / ещё попытки', hint: 'Не брак: отказ — вернуть в пул; дозвон — оставить в дозвоне' },
    { v: 'postpone' as const, label: 'Отложить до…', hint: 'Сделка — «Больше ничего не нужно», заказчики в «Скрытых» до даты' },
    { v: 'return' as const, label: 'Вернуть менеджерам', hint: 'Каждому менеджеру — задача с вашим сообщением, сделка вернётся в работу' },
  ];
  const submit = async () => {
    const label = OPTIONS.find(o => o.v === decision)!.label;
    if (!confirm(`«${label}» для ${cards.length} ${plural(cards.length, 'заказчика', 'заказчиков', 'заказчиков')}?`)) return;
    setBusy(true); setDone(0); setErrors([]);
    const errs: { name: string; error: string }[] = [];
    for (const c of cards) {
      try {
        await post({ action: 'review', clientKey: c.clientKey, managerId: c.managerId, column: c.column, dealId: c.deal?.dealId,
          decision, reason: decision === 'brak' ? reason : null, comment, touchesDone: touches(c), until: decision === 'postpone' ? until : undefined,
          participants: decision === 'return' ? participantsPayload(parts) : undefined });
      } catch (e) { errs.push({ name: cardName(c), error: e instanceof Error ? e.message : String(e) }); }
      setDone(n => n + 1);
    }
    setErrors(errs); setBusy(false); setFinished(true);
    onDone();
  };
  return (
    <Modal open onOpenChange={o => { if (!o && !busy) onClose(); }} title={`Разбор · ${cards.length} ${plural(cards.length, 'заказчик', 'заказчика', 'заказчиков')}`} desktopWidth="sm:max-w-lg">
      <div className="flex flex-col gap-3 text-sm">
        {finished ? (
          <>
            <p className="text-[var(--color-text)]">Готово: {cards.length - errors.length} из {cards.length}.</p>
            {errors.length > 0 && (
              <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto text-[12.5px]">
                {errors.map((e, i) => <li key={i}><b>{e.name}</b>: <span className="text-[var(--color-negative)]">{e.error}</span></li>)}
              </ul>
            )}
            <div className="flex justify-end"><button type="button" onClick={onClose} className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 text-[var(--color-text-inverse)]">Закрыть</button></div>
          </>
        ) : (
          <>
            <ul className="flex max-h-32 flex-col gap-0.5 overflow-y-auto rounded-lg bg-[var(--color-bg-surface)] p-2 text-[12.5px]">
              {cards.map(c => (
                <li key={c.clientKey} className="flex min-w-0 justify-between gap-2">
                  <span className="min-w-0 truncate text-[var(--color-text)]">{cardName(c)}</span>
                  <span className="shrink-0 text-[var(--color-text-muted)]">{c.dozvonFail ? 'дозвон' : 'отказ'} · {touches(c)}/{TOUCHES}</span>
                </li>
              ))}
            </ul>
            <div className="flex flex-col gap-2" role="radiogroup">
              {OPTIONS.map(o => (
                <label key={o.v} className={`flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border p-2 ${decision === o.v ? 'border-[var(--color-accent)]' : 'border-[var(--color-border)]'}`}>
                  <input type="radio" name="bulk-decision" checked={decision === o.v} onChange={() => setDecision(o.v)} className="mt-0.5 h-4 w-4" />
                  <span><span className="font-medium text-[var(--color-text)]">{o.label}</span><br /><span className="text-xs text-[var(--color-text-muted)]">{o.hint}</span></span>
                </label>
              ))}
            </div>
            {decision === 'postpone' && <PostponePicker value={until} onChange={setUntil} />}
            {decision === 'return' && <ParticipantsPicker value={parts} onChange={setParts} managerIds={[...new Set(cards.map(c => dealManager(c).id))]} />}
            {decision === 'brak' && (
              <label className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
                Причина
                <SearchSelect ariaLabel="Причина брака" value={reason} onChange={setReason}
                  options={BRAK_REASONS.map(r => ({ value: r.value, label: r.label }))} className="w-full justify-start bg-[var(--color-bg)]" />
              </label>
            )}
            <label className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
              {decision === 'return' ? 'Сообщение менеджерам — уйдёт в каждую задачу (обязательно)' : decision === 'postpone' ? 'Почему откладываем (обязательно)'
                : 'Комментарий (всем)'}
              <ReplyTemplateButton ctx={null} onInsert={t => setComment(c => (c.trim() ? `${c.trimEnd()}\n${t}` : t))} />
              <textarea value={comment} onChange={e => setComment(e.target.value)} rows={3} className={fieldCls} />
            </label>
            {busy && (
              <div className="flex flex-col gap-1">
                <div className="h-2 overflow-hidden rounded bg-[var(--color-bg-hover)]"><div className="h-full bg-[var(--color-accent)]" style={{ width: `${(done / cards.length) * 100}%` }} /></div>
                <span className="text-[12px] text-[var(--color-text-muted)]">{done} из {cards.length}…</span>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={onClose} disabled={busy} className="min-h-11 rounded-lg px-4 text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50">Отмена</button>
              <button type="button" disabled={busy || !ready} onClick={submit}
                className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 text-[var(--color-text-inverse)] disabled:opacity-50">{busy ? 'Сохраняю…' : `Сохранить · ${cards.length}`}</button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

