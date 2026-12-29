'use client';
// Окна решений по заказчику (вынесены из RepeatKanbanPage.tsx, ТЗ 08.12 «единый канбан», этап 3): скрыть / предложить
// скрыть, объединить с…, сразу в брак, разобрать отказ.
import { dealManager } from '../../cardManager';
import { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { SearchSelect } from '@/components/ui/SearchSelect';
import {
  brakReasonsFor, TOUCHES, HIDE_FOREVER, fmtHideUntil, postponePresets } from '../../engine/config';
import type { KanbanCard, RepeatBoard } from '../../engine/board';
import { ParticipantsPicker, initialParticipants, participantsPayload } from '../ParticipantsPicker';
import { PostponePicker } from '../PostponePicker';
import { ReplyTemplateButton } from '../ReplyTemplates';
import { BTN_ACTIVE, BTN_IDLE, dealUrl, fmtSec, cardName, fieldCls, fmtDT, fmtDay, keyLabel, plural, post } from './format';
import { ReassignPicker, type ReassignOpts } from './TaskModals';
import { NAME_SWAP_FAILED, useManagerNameInText } from '@/components/templates/useManagerNameInText';

export function HideModal({ card, request = false, onClose, onSaved }: { card: KanbanCard; request?: boolean; onClose: () => void; onSaved: () => void }) {
  const plus = (m: number) => { const d = new Date(Date.now() + 3 * 3600_000); d.setUTCMonth(d.getUTCMonth() + m); return d.toISOString().slice(0, 10); };
  const nextMarch = () => { const d = new Date(Date.now() + 3 * 3600_000); const y = d.getUTCMonth() >= 2 ? d.getUTCFullYear() + 1 : d.getUTCFullYear(); return `${y}-03-01`; };
  const presets = [
    { label: '1 месяц', v: plus(1) }, { label: '3 месяца', v: plus(3) },
    { label: 'До марта', v: nextMarch() }, { label: 'Полгода', v: plus(6) },
    // Навсегда (владелец 22.10): без срока — вернётся только кнопкой «Вернуть в пул».
    { label: 'Навсегда', v: HIDE_FOREVER },
  ];
  const [until, setUntil] = useState(presets[1].v);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true); setErr(null);
    try { await post({ action: request ? 'request_hide' : 'hide', clientKey: card.clientKey, managerId: card.managerId, column: card.column, until, comment }); onSaved(); onClose(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };
  return (
    <Modal open onOpenChange={o => { if (!o) onClose(); }} title={`${request ? 'Предложить скрыть' : 'Скрыть из пула'} · ${cardName(card)}`} desktopWidth="sm:max-w-md">
      <div className="flex flex-col gap-3 text-sm">
        <div className="text-[var(--color-text-secondary)]">{request
          ? 'Предложение уйдёт РОПу: если он согласится, заказчик уйдёт в «Скрытые» и сам вернётся в пул в выбранный день (или останется там навсегда).'
          : 'Заказчик уйдёт в колонку «Скрытые» и сам вернётся в пул в выбранный день (или останется там навсегда).'}</div>
        <div className="flex flex-col gap-1.5">
          <span className="text-[var(--color-text-secondary)]">До какого числа</span>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {presets.map(p => (
              <button key={p.label} type="button" onClick={() => setUntil(p.v)}
                className={until === p.v ? BTN_ACTIVE : BTN_IDLE}>{p.label}</button>
            ))}
          </div>
          {until === HIDE_FOREVER
            ? <p className="text-[var(--color-text-secondary)]">Без срока: сам в пул не вернётся — только кнопкой «Вернуть в пул» на карточке в «Скрытых».</p>
            : <input type="date" value={until} min={plus(0)} onChange={e => setUntil(e.target.value)} className={`${fieldCls} min-h-11`} />}
        </div>
        <label className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
          Почему скрываем (обязательно)
          <ReplyTemplateButton ctx={{ clientKey: card.clientKey, managerId: card.managerId }} onInsert={t => setComment(c => (c.trim() ? `${c.trimEnd()}\n${t}` : t))} />
          <textarea value={comment} onChange={e => setComment(e.target.value)} rows={3} autoFocus
            placeholder="Вернётся к стройке в следующем году" className={fieldCls} />
        </label>
        {err && <p className="text-[var(--color-negative)]">{err}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="min-h-11 rounded-lg px-4 text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">Отмена</button>
          <button type="button" disabled={busy || comment.trim().length < 3 || !until} onClick={submit}
            className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 text-[var(--color-text-inverse)] disabled:opacity-50">{busy ? 'Сохраняю…' : request ? 'Предложить' : 'Скрыть'}</button>
        </div>
      </div>
    </Modal>
  );
}

/** «Объединить с…» (РОП и старше): найти вторую карточку того же человека, выбрать главную. */
export function MergeModal({ card, onClose, onSaved }: { card: KanbanCard; onClose: () => void; onSaved: () => void }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<KanbanCard[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [other, setOther] = useState<KanbanCard | null>(null);
  const [primary, setPrimary] = useState<'self' | 'other'>('self');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setFound(null); return; }
    const t = setTimeout(async () => {
      setSearching(true);
      try {
        const r = await fetch(`/api/repeat-kanban?q=${encodeURIComponent(term)}`);
        const j = await r.json() as RepeatBoard;
        const seen = new Set<string>([card.clientKey]);
        setFound((j.columns ?? []).flatMap(c => c.cards).filter(c => !seen.has(c.clientKey) && seen.add(c.clientKey)).slice(0, 30));
      } catch { setFound([]); }
      setSearching(false);
    }, 400);
    return () => clearTimeout(t);
  }, [q, card.clientKey]);
  const submit = async () => {
    if (!other) return;
    setBusy(true); setErr(null);
    try {
      await post({ action: 'merge', clientKey: card.clientKey, managerId: card.managerId, otherKey: other.clientKey, otherManagerId: other.managerId, primary, comment, column: card.column });
      setDone(true); onSaved();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };
  const pill = (on: boolean) => `min-h-11 flex-1 rounded-lg border px-3 text-left text-sm ${on ? 'border-[var(--color-accent)] bg-[var(--color-accent-soft)] text-[var(--color-accent)]' : 'border-[var(--color-border)] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`;
  return (
    <Modal open onOpenChange={o => { if (!o) onClose(); }} title={`Объединить · ${cardName(card)}`} desktopWidth="sm:max-w-lg">
      {done ? (
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-[var(--color-text)]">Готово. Карточки станут одним заказчиком при обновлении списка — меньше минуты: отгрузки, потенциал и сделки посчитаются вместе. Разъединить — плашка «Объединено» на карточке.</p>
          <div className="flex justify-end"><button type="button" onClick={onClose} className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 text-[var(--color-text-inverse)]">Закрыть</button></div>
        </div>
      ) : (
      <div className="flex flex-col gap-3 text-sm">
        <p className="text-[var(--color-text-secondary)]">Один человек в Битриксе бывает несколькими карточками (контакт, юр-сделки, компания). Найдите вторую карточку — дальше это будет один заказчик.</p>
        <label className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
          Вторая карточка — имя, номер контакта/компании или сделки
          <input value={q} onChange={e => { setQ(e.target.value); setOther(null); }} placeholder="Хорев или 15105" className={fieldCls} autoFocus />
        </label>
        {searching && <p className="text-[var(--color-text-muted)]">Ищу…</p>}
        {!other && found && (
          found.length === 0 ? <p className="text-[var(--color-text-muted)]">Ничего не нашлось в вашей зоне.</p> : (
            <div className="flex max-h-64 flex-col divide-y divide-[var(--color-border)] overflow-y-auto rounded-lg border border-[var(--color-border)]">
              {found.map(f => (
                <button key={f.clientKey} type="button" onClick={() => setOther(f)} className="flex min-h-11 flex-col items-start px-3 py-1.5 text-left hover:bg-[var(--color-bg-hover)]">
                  <span className="text-[var(--color-text)]">{cardName(f)}</span>
                  <span className="text-[11.5px] text-[var(--color-text-muted)]">{keyLabel(f.clientKey)} · {f.managerName} · {f.purchases} {plural(f.purchases, 'отгрузка', 'отгрузки', 'отгрузок')}</span>
                </button>
              ))}
            </div>
          )
        )}
        {other && (
          <>
            <div className="text-[var(--color-text-secondary)]">Какая карточка главная — на неё ставятся сделки и задачи:</div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <button type="button" onClick={() => setPrimary('self')} className={pill(primary === 'self')}>{cardName(card)}<br /><span className="text-[11.5px] opacity-80">{keyLabel(card.clientKey)} · {card.managerName}</span></button>
              <button type="button" onClick={() => setPrimary('other')} className={pill(primary === 'other')}>{cardName(other)}<br /><span className="text-[11.5px] opacity-80">{keyLabel(other.clientKey)} · {other.managerName}</span></button>
            </div>
            {other.managerId !== card.managerId && (
              <p className="text-[#b45f06]">Менеджеры разные: заказчик останется у менеджера последней сделки, второй увидит его в «ранее работал с».</p>
            )}
            <label className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
              Комментарий (необязательно)
              <ReplyTemplateButton ctx={{ clientKey: card.clientKey, managerId: card.managerId }} onInsert={t => setComment(c => (c.trim() ? `${c.trimEnd()}\n${t}` : t))} />
              <textarea value={comment} onChange={e => setComment(e.target.value)} rows={2} placeholder="Один человек: ИП и физлицо" className={fieldCls} />
            </label>
          </>
        )}
        {err && <p className="text-[var(--color-negative)]">{err}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="min-h-11 rounded-lg px-4 text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">Отмена</button>
          <button type="button" disabled={busy || !other} onClick={submit} className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 text-[var(--color-text-inverse)] disabled:opacity-50">{busy ? 'Объединяю…' : 'Объединить'}</button>
        </div>
      </div>
      )}
    </Modal>
  );
}

export function BrakNowModal({ card, onClose, onSaved }: { card: KanbanCard; onClose: () => void; onSaved: () => void }) {
  const [reason, setReason] = useState<string>(() => brakReasonsFor(card.deal?.stageId).find(r => r.value === 'do_not_touch')?.value ?? 'nothing_needed');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true); setErr(null);
    try { await post({ action: 'brak_now', clientKey: card.clientKey, managerId: card.managerId, column: card.column, reason, comment, dealId: card.deal?.dealId ?? card.openDealInBrak ?? undefined }); onSaved(); onClose(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };
  return (
    <Modal open onOpenChange={o => { if (!o) onClose(); }} title={`Сразу в брак · ${cardName(card)}`} desktopWidth="sm:max-w-md">
      <div className="flex flex-col gap-3 text-sm">
        <div className="text-[var(--color-text-secondary)]">Заказчик уйдёт в «Брак» без разбора отказа. Вернуть можно кнопкой «Снять брак».
          {card.deal ? ` Сделка #${card.deal.dealId} закроется в Битриксе в отказную стадию по выбранной причине, комментарий — в ленту сделки.` : ''}</div>
        <label className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
          Причина
          <SearchSelect ariaLabel="Причина брака" value={reason} onChange={setReason}
            options={brakReasonsFor(card.deal?.stageId).map(r => ({ value: r.value, label: r.label }))} className="w-full justify-start bg-[var(--color-bg)]" />
        </label>
        <label className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
          Комментарий
          <ReplyTemplateButton ctx={{ clientKey: card.clientKey, managerId: card.managerId }} onInsert={t => setComment(c => (c.trim() ? `${c.trimEnd()}\n${t}` : t))} />
          <textarea value={comment} onChange={e => setComment(e.target.value)} rows={3} placeholder="Подвели с отгрузкой, разовая штукатурка на 10 тыс." className={fieldCls} />
        </label>
        {err && <p className="text-[var(--color-negative)]">{err}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="min-h-11 rounded-lg px-4 text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">Отмена</button>
          <button type="button" disabled={busy} onClick={submit}
            className="min-h-11 rounded-lg bg-[var(--color-negative)] px-4 text-[var(--color-text-inverse)] disabled:opacity-50">{busy ? 'Сохраняю…' : 'В брак'}</button>
        </div>
      </div>
    </Modal>
  );
}

export function ReviewModal({ card, reassign, onClose, onSaved }: { card: KanbanCard; reassign: ReassignOpts | null; onClose: () => void; onSaved: () => void }) {
  // Менеджер просил скрыть (26.10) — по умолчанию согласиться с ним: «Отложить до» его даты; брак — переключением.
  const hr = card.hideRequest;
  const [decision, setDecision] = useState<'brak' | 'no_answer' | 'return' | 'postpone'>(hr ? 'postpone' : 'brak');
  const [reason, setReason] = useState<string>(() => brakReasonsFor(card.deal?.stageId).find(r => r.value === 'do_not_touch')?.value ?? 'nothing_needed');
  const [comment, setComment] = useState(hr ? `${hr.comment} (предложил ${hr.by})` : '');
  const [until, setUntil] = useState(hr?.until ?? postponePresets()[0].value);
  // «Вернуть менеджеру» ставит задачу — участники, как в окне задачи (10.11: «сразу добавить РОПа менеджера»).
  const [parts, setParts] = useState(initialParticipants);
  // «Вернуть менеджеру» — и сменить менеджера (17.11, владелец: «при возврате нужна возможность сменить менеджера»).
  const [newManager, setNewManager] = useState('');
  const owner = dealManager(card); // задача уйдёт ответственному за сделку, а не продавцу карточки
  const target = decision === 'return' && newManager ? newManager : owner.id;
  const nameSync = useManagerNameInText({ managerId: target, text: comment, onSwap: swap => setComment(swap) });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Правило: брак без дозвона и до трёх попыток — только с комментарием РОПа.
  const done = card.attempts?.reached ? TOUCHES : Math.min(card.attempts?.count ?? 0, TOUCHES);
  const needComment = false; // брак без обязательного комментария (владелец 18.12)
  // Шаблон дописывается к уже набранному, как в окне задачи (TaskDecision).
  const addText = (t: string) => setComment(c => (c.trim() ? `${c.trimEnd()}\n${t}` : t));

  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      await post({ action: 'review', clientKey: card.clientKey, managerId: card.managerId, column: card.column, dealId: card.deal?.dealId,
        decision, reason: decision === 'brak' ? reason : null, comment, touchesDone: done, until: decision === 'postpone' ? until : undefined,
        participants: decision === 'return' ? participantsPayload(parts) : undefined,
        newManagerId: decision === 'return' && newManager ? newManager : undefined });
      onSaved(); onClose();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };

  const POSTPONE = { v: 'postpone' as const, label: hr ? `Отложить до ${fmtHideUntil(hr.until).replace(/^до /, '')}, как просит менеджер` : 'Отложить до…',
    hint: 'Не брак: «позже», «весной». Сделка — «Больше ничего не нужно», заказчик в «Скрытых» до даты, потом вернётся в пул' };
  const options = card.dozvonFail ? [
    // Выход из дозвона: сделка ещё открыта — «недозвон» оставляет её в дозвоне (ещё попытки).
    { v: 'brak' as const, label: 'Брак', hint: 'Не дозвониться — заказчик уходит из пула, сделка закроется в Битриксе по причине' },
    { v: 'no_answer' as const, label: 'Ещё попытки', hint: 'Оставить в дозвоне — менеджер звонит дальше' },
    { v: 'return' as const, label: 'Вернуть менеджеру', hint: 'Попытки формальные — менеджеру уйдёт задача с вашим сообщением' },
    POSTPONE,
  ] : [
    { v: 'brak' as const, label: 'Брак', hint: 'Отказ подтверждён — заказчик уходит из пула' },
    { v: 'no_answer' as const, label: 'Недозвон', hint: 'Не брак — вернуть в пул' },
    { v: 'return' as const, label: 'Вернуть менеджеру', hint: 'Отработано плохо — сделка вернётся в первую стадию, менеджеру — задача с вашим сообщением' },
    POSTPONE,
  ];
  if (hr) options.sort((a, b) => Number(b.v === 'postpone') - Number(a.v === 'postpone'));

  return (
    <Modal open onOpenChange={o => { if (!o) onClose(); }} title={`${card.dozvonFail ? 'Разбор дозвона' : 'Разбор отказа'} · ${cardName(card)}`} desktopWidth="sm:max-w-lg">
      <div className="flex flex-col gap-3 text-sm">
        <div className="rounded-lg bg-[var(--color-bg-surface)] p-3">
          {card.deal && (
            <a href={dealUrl(card.deal.dealId)} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-[var(--color-accent)] hover:underline">
              <ExternalLink size={13} /> Сделка #{card.deal.dealId} · {card.deal.stageName}
            </a>
          )}
          <div className="mt-1 text-[var(--color-text-secondary)]">{owner.name} · {card.dozvonFail ? `${TOUCHES} попытки в разные дни, дозвона нет` : `закрыта ${fmtDay(card.deal?.lostAt ?? null)}`}</div>
          {card.attempts && <div className="mt-2">Попыток связаться: <b>{card.attempts.count}</b>{card.attempts.reached ? ' · дозвонились' : ' · не дозвонились'}{card.attempts.days.length ? ` (${card.attempts.days.map(d => d.split('-').reverse().slice(0, 2).join('.')).join(', ')})` : ''}</div>}
          <div className="mt-2 text-xs text-[var(--color-text-muted)]">Звонки по сделке:</div>
          {card.calls.length === 0 ? <div className="text-[var(--color-negative)]">Звонков нет</div> : (
            <ul className="mt-1 flex flex-col gap-0.5 text-xs">
              {card.calls.map((x, i) => (
                <li key={i} className={x.missed ? 'text-[var(--color-text-muted)]' : 'text-[var(--color-text)]'}>
                  {fmtDT(x.at)} · {x.missed ? 'недозвон' : fmtSec(x.sec)}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex flex-col gap-2" role="radiogroup">
          {options.map(o => (
            <label key={o.v} className={`flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border p-2 ${decision === o.v ? 'border-[var(--color-accent)]' : 'border-[var(--color-border)]'}`}>
              <input type="radio" name="decision" checked={decision === o.v} onChange={() => setDecision(o.v)} className="mt-0.5 h-4 w-4" />
              <span><span className="font-medium text-[var(--color-text)]">{o.label}</span><br /><span className="text-xs text-[var(--color-text-muted)]">{o.hint}</span></span>
            </label>
          ))}
        </div>
        {decision === 'postpone' && <PostponePicker value={until} onChange={setUntil} />}
        {decision === 'return' && reassign && <ReassignPicker opts={reassign} currentId={owner.id} currentName={owner.name} value={newManager} onChange={setNewManager} />}
        {decision === 'return' && <ParticipantsPicker value={parts} onChange={setParts} managerIds={[target]} />}
        {decision === 'brak' && (
          <label className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
            Причина
            <SearchSelect ariaLabel="Причина брака" value={reason} onChange={setReason}
              options={brakReasonsFor(card.deal?.stageId).map(r => ({ value: r.value, label: r.label }))}
              className="w-full justify-start bg-[var(--color-bg)]" />
          </label>
        )}
        <div className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="review-comment" className="min-w-0">
              {decision === 'return' ? 'Сообщение менеджеру — уйдёт в задачу (обязательно)' : decision === 'postpone' ? 'Почему откладываем (обязательно)' : needComment ? `Комментарий (обязательно: попыток ${done} из ${TOUCHES}, без дозвона)` : 'Комментарий'}
            </label>
            {/* Шаблоны — у всех решений (план шаблонов 18.12: пикер у каждого поля комментария; до того — только у «Вернуть»,
                РОП 10.12). Подстановки ({{Менеджер}}, {{Имя менеджера}}) — по новому менеджеру, если его сменили. */}
            {<ReplyTemplateButton ctx={{ clientKey: card.clientKey, managerId: target }} onInsert={addText} />}
          </div>
          <textarea id="review-comment" value={comment} onChange={e => setComment(e.target.value)} rows={3} className={fieldCls} />
          {nameSync.failed && <p className="text-xs text-[var(--color-warning)]">{NAME_SWAP_FAILED}</p>}
        </div>
        {err && <p className="text-[var(--color-negative)]">{err}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="min-h-11 rounded-lg px-4 text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">Отмена</button>
          <button type="button" disabled={busy || nameSync.busy || ((needComment || decision === 'return' || decision === 'postpone') && comment.trim().length < 3) || (decision === 'postpone' && !until)} onClick={submit}
            className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 text-[var(--color-text-inverse)] disabled:opacity-50">
            {busy ? 'Сохраняю…' : 'Сохранить решение'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
