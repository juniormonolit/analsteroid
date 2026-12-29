'use client';
// Окна постановки задачи повторки (вынесены из RepeatKanbanPage.tsx, ТЗ 08.12 «единый канбан», этап 3):
// «Сделка + задача» (TaskModal), «Перенести срок» (RescheduleModal), выбор менеджера (ReassignPicker) и общие куски
// формы задачи — срок, «Сразу / В очередь», «выдать не раньше», перегрузка менеджера (их же берёт массовая постановка).
import { ReplyTemplateButton } from '../ReplyTemplates';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ExternalLink } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { SearchSelect } from '@/components/ui/SearchSelect';
import { useStoredDraft } from '@/lib/hooks/useStoredDraft';
import { NAME_SWAP_FAILED, useManagerNameInText } from '@/components/templates/useManagerNameInText';
import {
  taskUrl, LOST_STAGES, WON_STAGES } from '../../engine/config';
import type { KanbanCard } from '../../engine/board';
import { TemplatePicker } from '../RepeatKanbanSettings';
import { defaultHint, defaultTemplateFor } from '../../engine/templateChoice';
import { ParticipantsPicker, initialParticipants, participantsPayload, usePeople } from '../ParticipantsPicker';
import { AttachmentsRow, useAttachments } from '../Attachments';
import { TimePicker } from '../TimePicker';
import { DeadlineField, defaultDeadline } from '@/components/task-window/DeadlineField';
import { END_OF_DAY } from '@/components/task-window/deadline';
import { splitDeadline } from '../deadlineDraft';
import { dealManager, taskManager } from '../../cardManager';
import { BTN_ACTIVE, BTN_IDLE, dealUrl, cardName, fieldCls, fmtDT, fmtYmd, post, shortName, windowEnd } from './format';

/** «Перенести срок» открытой задачи (16.11, Коваленко: «нет варианта перенести на сегодня, чтобы прозванивала ещё раз»).
 *  Срок меняется в Битриксе от имени РОПа, комментарий — в чат задачи. С 29.12 — и у сданной задачи (статус не меняется). */
export function RescheduleModal({ card, onClose, onSaved }: { card: KanbanCard; onClose: () => void; onSaved: () => void }) {
  const t = card.task!;
  // Срок — общий пикер (08.12, как в БЧ/Задачнике): по умолчанию «Сегодня» 17:50 при запасе ≥ 2 ч, иначе «Завтра».
  const [due, setDue] = useState(() => defaultDeadline());
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      await post({ action: 'task_reschedule', taskId: t.id, dealId: t.dealId, ...splitDeadline(due), comment,
        clientKey: card.clientKey, managerId: card.managerId, column: card.column });
      onSaved(); onClose();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };
  return (
    <Modal open onOpenChange={o => { if (!o) onClose(); }} title={`Перенести срок · ${cardName(card)}`} desktopWidth="sm:max-w-md">
      <div className="flex flex-col gap-3 text-sm">
        <a href={taskUrl(t.id)} target="_blank" rel="noreferrer" className="inline-flex min-w-0 items-center gap-1 text-[var(--color-accent)] hover:underline">
          <ExternalLink size={13} className="shrink-0" /><span className="truncate">Задача #{t.id} · {t.responsibleName ?? 'менеджер'}{t.deadlineAt ? ` · сейчас до ${fmtDT(t.deadlineAt)}` : ''}</span>
        </a>
        <DeadlineField label="Новый срок" value={due} onChange={setDue} />
        <label className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
          Комментарий в задачу (необязательно)
          <ReplyTemplateButton ctx={{ clientKey: card.clientKey, managerId: taskManager(card).id }} onInsert={t => setComment(c => (c.trim() ? `${c.trimEnd()}\n${t}` : t))} />
          <textarea value={comment} onChange={e => setComment(e.target.value)} rows={3} placeholder="Прозвони ещё раз сегодня" className={fieldCls} />
        </label>
        <p className="text-xs text-[var(--color-text-muted)]">Срок изменится в Битриксе от вашего имени, комментарий уйдёт в чат задачи.</p>
        {err && <p className="text-[var(--color-negative)]">{err}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="min-h-11 rounded-lg px-4 text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">Отмена</button>
          <button type="button" disabled={busy || !due} onClick={submit} className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 text-[var(--color-text-inverse)] disabled:opacity-50">{busy ? 'Сохраняю…' : 'Перенести'}</button>
        </div>
      </div>
    </Modal>
  );
}

/** Срок задачи в окне «Сделка + задача» (режим «Сразу»): общий пикер (08.12) + кнопка «До конца окна» повторки.
 *  Владелец 21.10 просил «на сегодня» и время по умолчанию 19:00; с 08.12 — единые правила: «Сегодня» 17:50 при
 *  запасе ≥ 2 ч, остальные дни — 17:50 (или выбранное время). */
export function DeadlinePicker({ card, value, onChange }: { card: KanbanCard; value: string; onChange: (v: string) => void }) {
  return <DeadlineField label="Срок задачи" value={value} onChange={onChange} extraDays={[{ key: 'window', label: 'До конца окна', day: windowEnd(card) }]} />;
}

export function OverloadNote({ name, load, limit }: { name: string; load: number; limit: number }) {
  if (load < limit) return <p className="text-xs text-[var(--color-text-muted)]">У {shortName(name)} {load} из {limit} активных задач.</p>;
  return (
    <p className="rounded-lg bg-[#fff2cc] p-2 text-[#7f6000]">
      <AlertTriangle size={13} className="mr-1 inline" />У {shortName(name)} уже {load} активных задач при норме {limit} — менеджер перегружен. Поставить всё равно можно.
    </p>
  );
}

export interface ReassignOpts { managers: { id: string; name: string }[]; loadOf: (id: string) => number }

/** «Менеджер: [текущий ▾]» — смена ответственного бизнес-процессом Битрикса «Сменить ответственного» (он перепривязывает
 *  сделку, контакт, почту); задача — уже новому менеджеру. Собрание 07.12, п. 6: был чекбокс «И сменить менеджера на…»
 *  внутри <label> на всю строку — клик рядом снимал галочку и стирал выбор («нажал рядом — и всё сбросилось»). Теперь
 *  одно поле: по умолчанию текущий менеджер, выбрали другого — значит, сменить; сбрасывать нечего. */
export function ReassignPicker({ opts, currentId, currentName, value, onChange, required = false }: { opts: ReassignOpts; currentId: string | null; currentName?: string; value: string; onChange: (v: string) => void;
  /** Окно «Сменить менеджера»: текущего в списке нет, без выбора отправить нельзя. */
  required?: boolean }) {
  // Все действующие менеджеры компании с отделом (11.11, Коваленко: «список даёт только менеджеров того же отдела»).
  const people = usePeople().data?.people ?? [];
  const all = people.filter(p => p.manager);
  const list = all.length ? all.map(p => ({ id: p.id, name: p.name, dept: p.dept })) : opts.managers.map(m => ({ ...m, dept: null as string | null }));
  const current = list.find(m => m.id === currentId)?.name ?? opts.managers.find(m => m.id === currentId)?.name ?? currentName ?? 'текущий менеджер';
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[var(--color-text-secondary)]">{required ? 'Новый менеджер' : 'Менеджер'}</span>
      <SearchSelect ariaLabel={required ? 'Новый менеджер' : 'Менеджер'} value={value} onChange={onChange} searchable
        options={[{ value: '', label: required ? 'Выберите менеджера' : `${current} (без смены)` }, ...list.filter(m => m.id !== currentId)
          .map(m => ({ value: m.id, label: m.name, hint: [m.dept, opts.managers.some(x => x.id === m.id) ? `${opts.loadOf(m.id)} активных задач` : null].filter(Boolean).join(' · ') || undefined }))]}
        className={`${value ? BTN_ACTIVE : BTN_IDLE} w-full justify-start`} />
      {value && (
        <p className="text-xs text-[var(--color-text-muted)]">
          Ответственный сменится бизнес-процессом Битрикса «Сменить ответственного» (сделка, контакт, почта), задача уйдёт новому менеджеру.
        </p>
      )}
    </div>
  );
}

// ── Очередь (миграция 237): «Сразу» или «В очередь» в окнах задачи ──────────────────────────
export type TaskMode = 'now' | 'queue';
export function useTemplates() {
  const { data } = useQuery<{ templates: { id: number; name: string; isDefault: boolean; isDefaultUl?: boolean }[]; settings?: { queueDailyLimit?: number; managerTaskLimit?: number } }>({
    queryKey: ['repeat-kanban-templates'],
    queryFn: async () => { const r = await fetch('/api/repeat-kanban/settings'); return r.ok ? r.json() : { templates: [] }; },
    staleTime: 60_000,
  });
  return { templates: data?.templates ?? [], dailyLimit: data?.settings?.queueDailyLimit ?? 3 };
}
export function ModeToggle({ mode, onChange }: { mode: TaskMode; onChange: (m: TaskMode) => void }) {
  const tab = (m: TaskMode, label: string, hint: string) => (
    <button type="button" role="tab" aria-selected={mode === m} onClick={() => onChange(m)} title={hint}
      className={`inline-flex min-h-10 flex-1 items-center justify-center rounded-md px-3 text-sm ${mode === m ? 'bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`}>{label}</button>
  );
  return (
    <div className="flex gap-1 rounded-lg border border-[var(--color-border)] p-0.5" role="tablist" aria-label="Когда ставить">
      {tab('now', 'Сразу', 'Сделка и задача — прямо сейчас')}
      {tab('queue', 'В очередь', 'Задача выдастся менеджеру, когда у него освободится место — по срочности')}
    </div>
  );
}
const mskYmdPlus = (days: number) => new Date(Date.now() + 3 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);

/** «Выдать не раньше» (собрание 12.11, п.9): до даты сделка и задача не создаются — у менеджера ничего не висит;
 *  в этот день позиция выдаётся первой, а если у менеджера завал — ждёт в очереди (владелец 13.11). */
export function NotBeforeField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const presets: [string, string][] = [['', 'Как освободится место'], [mskYmdPlus(3), 'Через 3 дня'], [mskYmdPlus(7), 'Через неделю']];
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[var(--color-text-secondary)]">Выдать не раньше</span>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {presets.map(([v, l]) => <button key={l} type="button" onClick={() => onChange(v)} className={value === v ? BTN_ACTIVE : BTN_IDLE}>{l}</button>)}
      </div>
      <label className="flex items-center gap-2 text-[var(--color-text-secondary)]">
        Дата
        <input type="date" value={value} min={mskYmdPlus(1)} max={mskYmdPlus(365)} onChange={e => onChange(e.target.value)} aria-label="Выдать не раньше даты" className={`${fieldCls} min-h-11 w-44`} />
      </label>
      {value && <p className="text-xs text-[var(--color-text-muted)]">До {fmtYmd(value)} сделка и задача не создаются — у менеджера ничего не появится. В этот день задача выдастся первой; если у менеджера завал — подождёт в очереди.</p>}
    </div>
  );
}

export function QueueRuleFields({ rule, onRule, time, onTime }: { rule: 'today' | 'window' | '3' | '7'; onRule: (r: 'today' | 'window' | '3' | '7') => void; time: string; onTime: (t: string) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[var(--color-text-secondary)]">Срок — считается в момент выдачи</span>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {([['today', 'В день выдачи'], ['window', 'До конца окна'], ['3', '+3 дня'], ['7', '+7 дней']] as const).map(([v, l]) => (
          <button key={v} type="button" onClick={() => onRule(v)} className={rule === v ? BTN_ACTIVE : BTN_IDLE}>{l}</button>
        ))}
      </div>
      <TimePicker value={time} onChange={onTime} />
    </div>
  );
}

export function TaskModal({ card, load, limit, reassign, onClose, onSaved }: { card: KanbanCard; load: number; limit: number; reassign: ReassignOpts | null; onClose: () => void; onSaved: () => void }) {
  // Черновик текста постановки переживает закрытие окна (ТЗ 03.12 п. 10, как в больших).
  const [draft, setDraft, clearText] = useStoredDraft<{ text: string; writtenFor?: string }>(`repeat-task:${card.clientKey}:${card.managerId}`, { text: '' }, d => !d.text.trim());
  const text = draft.text;
  const setText = (t: string) => setDraft(d => ({ ...d, text: t }));
  const addText = (t: string) => setDraft(d => ({ ...d, text: d.text.trim() ? `${d.text.trimEnd()}\n${t}` : t }));
  const [newManager, setNewManager] = useState('');
  // Сделку уже ведёт другой (продавец на карточке заморожен) — задача уйдёт ему, и имя в тексте его.
  const owner = dealManager(card);
  const target = newManager || owner.id;
  // «Сразу»: срок одной строкой МСК (общий пикер); «В очередь»: правило + время, считается в момент выдачи (как было).
  const [due, setDue] = useState(() => `${windowEnd(card)}T${END_OF_DAY}`);
  const deadline = due.slice(0, 10);
  const [deadlineTime, setDeadlineTime] = useState('19:00');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<{ taskId: number; dealId: number; dealMode: string; chatPosted?: boolean; accomplices?: number[]; auditors?: number[] } | null>(null);
  const [mode, setMode] = useState<TaskMode>('now');
  const { templates, dailyLimit } = useTemplates();
  const [qTemplate, setQTemplate] = useState('');
  const qTid = qTemplate || String(defaultTemplateFor(templates, card.clientKey)?.id ?? '');
  const [qComment, setQComment] = useState('');
  // Сменили менеджера — имя в тексте тоже (22.12). writtenFor — в черновике: окно закрыли с другим менеджером, а
  // открывается оно с текущим — имя вернётся.
  const nameSync = useManagerNameInText({ managerId: target, writtenFor: draft.writtenFor ?? owner.id, text: text + qComment, onSwap: (swap, id) => {
    setDraft(d => ({ text: swap(d.text), writtenFor: id }));
    setQComment(swap);
  } });
  const [qRule, setQRule] = useState<'today' | 'window' | '3' | '7'>('window');
  const [notBefore, setNotBefore] = useState('');
  const [queued, setQueued] = useState<{ added: number; updated: number } | null>(null);
  // Участники (владелец 23.10): по умолчанию соисполнитель — РОП менеджера.
  const [parts, setParts] = useState(initialParticipants);
  const att = useAttachments();
  const submitQueue = async () => {
    setBusy(true); setErr(null);
    try {
      const j = await post({ action: 'queue_add', items: [{ clientKey: card.clientKey, managerId: card.managerId }], templateId: qTid ? Number(qTid) : undefined,
        comment: qComment, deadlineRule: qRule, deadlineTime, newManagerId: newManager || undefined, participants: participantsPayload(parts), notBefore: notBefore || undefined });
      if (!j.added && !j.updated) throw new Error('Не удалось поставить в очередь');
      setQueued(j); onSaved();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };
  // Что произойдёт со сделкой — по правилам ТЗ (engine/createDeal.ts), заранее и честно.
  // Последняя сделка отгружена — новая сделка (а не «задача в отгруженную»: владелец 23.10 увидел именно это).
  const cur = card.deal;
  const what = cur && WON_STAGES.has(cur.stageId) ? `Сделка #${cur.dealId} отгружена — будет создана новая повторная сделка «ПОСМОТРИ ЗАДАЧУ …».`
    : cur && LOST_STAGES.has(cur.stageId) ? `Сделка #${cur.dealId} вернётся из отказа в первую стадию, в название — «ПОСМОТРИ ЗАДАЧУ».`
    : cur && (cur.stageId === 'C2:FINAL_INVOICE' || cur.stageId === 'C3:1') ? `Сделка #${cur.dealId} продана и ждёт отгрузки — задача на следующую покупку в неё же, название не меняем.`
    : cur ? `Задача в сделку #${cur.dealId}, в название — «ПОСМОТРИ ЗАДАЧУ».`
    : card.lastLost ? `Сделка #${card.lastLost.dealId} вернётся из отказа в первую стадию, в название — «ПОСМОТРИ ЗАДАЧУ».`
    : 'Будет создана новая повторная сделка «ПОСМОТРИ ЗАДАЧУ …» (как из контакта).';

  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      const attachments = await att.upload();
      const j = await post({ action: 'create_task', clientKey: card.clientKey, managerId: card.managerId, column: card.column, text, ...splitDeadline(due), newManagerId: newManager || undefined, participants: participantsPayload(parts), attachments });
      setResult(j); clearText(); onSaved();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };

  return (
    <Modal open onOpenChange={o => { if (!o) onClose(); }} title={`Задача · ${cardName(card)}`} desktopWidth="sm:max-w-4xl">
      {queued ? (
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-[var(--color-text)]">
            {queued.updated ? 'Позиция в очереди обновлена.' : 'Поставлено в очередь.'}{notBefore ? ` Не раньше ${fmtYmd(notBefore)}:` : ''} Задача выдастся {newManager ? shortName(reassign?.managers.find(m => m.id === newManager)?.name ?? '') : shortName(card.managerName)},
            когда у него активных задач станет меньше {limit}, — не больше {dailyLimit} в день, по будням с 9 до 18. Порядок — по срочности. Следить — вкладка «Очередь».
          </p>
          <button type="button" onClick={onClose} className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 text-[var(--color-text-inverse)]">Готово</button>
        </div>
      ) : result ? (
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-[var(--color-text)]">
            {result.dealMode === 'created' ? `Создана сделка #${result.dealId}` : result.dealMode === 'reopened' ? `Сделка #${result.dealId} возвращена из отказа` : `Сделка #${result.dealId}`}
            {' '}и задача в проекте «Повторные продажи», срок {fmtYmd(deadline)} {due.slice(11, 16)}.{text.trim() ? (result.chatPosted ? ' Сообщение — в описании и первым сообщением в чате задачи.' : ' Сообщение — в описании задачи (в чат задачи отправить не удалось).') : ''}
            {(result.accomplices?.length || result.auditors?.length) ? ` Участники: соисполнителей ${result.accomplices?.length ?? 0}, наблюдателей ${result.auditors?.length ?? 0}.` : ''}
          </p>
          <div className="flex flex-wrap gap-3">
            <a href={taskUrl(result.taskId)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[var(--color-accent)] hover:underline"><ExternalLink size={13} /> Задача #{result.taskId}</a>
            <a href={dealUrl(result.dealId)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[var(--color-accent)] hover:underline"><ExternalLink size={13} /> Сделка #{result.dealId}</a>
          </div>
          <button type="button" onClick={onClose} className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 text-[var(--color-text-inverse)]">Готово</button>
        </div>
      ) : (
        <div className="flex flex-col gap-3 text-sm">
          <p className="rounded-lg bg-[var(--color-bg-surface)] p-3 text-[var(--color-text-secondary)]">
            {what} Исполнитель — ответственный за сделку, закрыть задачу может только постановщик.
            В описание сами добавятся отгрузки заказчика со ссылками и анкета последней отгрузки; сообщение ниже уйдёт и первым сообщением в чат задачи.
          </p>
          <OverloadNote name={newManager ? reassign?.managers.find(m => m.id === newManager)?.name ?? owner.name : owner.name}
            load={newManager && reassign ? reassign.loadOf(newManager) : load} limit={limit} />
          <ModeToggle mode={mode} onChange={setMode} />
          {reassign && <ReassignPicker opts={reassign} currentId={owner.id} currentName={owner.name} value={newManager} onChange={setNewManager} />}
          <ParticipantsPicker value={parts} onChange={setParts} managerIds={[target]} />
          {mode === 'now' ? (
            <>
              {/* Шаблон (настройки канбана): по умолчанию подставляется отмеченный «по умолчанию»,
                  уже заполненный данными заказчика; текст можно править. */}
              <TemplatePicker clientKey={card.clientKey} managerId={target} value={text} onChange={setText} />
              {/* Общая библиотека «Мои шаблоны» (18.12) — рядом с шаблонами задачи из настроек канбана. */}
              <ReplyTemplateButton ctx={{ clientKey: card.clientKey, managerId: target }} onInsert={addText} />
              <label className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
                Сообщение менеджеру
                {/* Крупно (владелец 23.10: «сделай окно крупно, чтобы сообщение было видно целиком»):
                    шаблон + памятка «Перед звонком» — 15–25 строк. */}
                <textarea value={text} onChange={e => setText(e.target.value)} onPaste={att.onPaste} rows={20} {...att.dropZone}
                  placeholder="У тебя дом без крыши — будет капать дождь — предложи металлочерепицу!" className={`${fieldCls} min-h-[45dvh] resize-y leading-relaxed sm:min-h-[420px] ${att.dragOver ? 'outline outline-2 outline-[var(--color-accent)]' : ''}`} />
              </label>
              {/* Файлы и картинки — к первому сообщению в чате задачи (владелец 23.10). */}
              <AttachmentsRow a={att} />
              <DeadlinePicker card={card} value={due} onChange={setDue} />
              {deadline && deadline >= mskYmdPlus(3) && (
                <div className="rounded-lg bg-[var(--color-bg-surface)] p-2 text-[12.5px] text-[var(--color-text-secondary)]">
                  Звонить только {fmtYmd(deadline)}? «Сразу» создаст сделку сегодня — она весь срок провисит у менеджера в воронке.{' '}
                  <button type="button" className="font-semibold text-[var(--color-accent)] hover:underline"
                    onClick={() => { setMode('queue'); setNotBefore(deadline); setQRule('today'); }}>
                    Выдать {fmtYmd(deadline)} через очередь
                  </button>
                </div>
              )}
            </>
          ) : (
            <>
              <p className="text-xs text-[var(--color-text-muted)]">Сообщение соберётся по шаблону в момент выдачи — с актуальными данными заказчика.</p>
              <label className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
                Шаблон сообщения
                <SearchSelect ariaLabel="Шаблон сообщения" value={qTid} onChange={setQTemplate}
                  options={templates.length ? templates.map(t => ({ value: String(t.id), label: `${t.name}${defaultHint(t) ? ` · ${defaultHint(t)}` : ''}` })) : [{ value: '', label: 'Шаблонов нет — без сообщения' }]}
                  className="w-full justify-start bg-[var(--color-bg)]" />
              </label>
              <label className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
                Добавка от РОПа (необязательно)
                <ReplyTemplateButton ctx={{ clientKey: card.clientKey, managerId: target }} onInsert={t => setQComment(c => (c.trim() ? `${c.trimEnd()}\n${t}` : t))} />
                <textarea value={qComment} onChange={e => setQComment(e.target.value)} rows={4} placeholder="Добавится в конце сообщения" className={fieldCls} />
              </label>
              <NotBeforeField value={notBefore} onChange={v => { setNotBefore(v); if (v) setQRule('today'); }} />
              <QueueRuleFields rule={qRule} onRule={setQRule} time={deadlineTime} onTime={setDeadlineTime} />
            </>
          )}
          {nameSync.failed && <p className="text-[var(--color-warning)]">{NAME_SWAP_FAILED}</p>}
          {err && <p className="text-[var(--color-negative)]">{err}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="min-h-11 rounded-lg px-4 text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">Отмена</button>
            <button type="button" disabled={busy || nameSync.busy || (mode === 'now' && !due)} onClick={mode === 'queue' ? submitQueue : submit}
              className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 text-[var(--color-text-inverse)] disabled:opacity-50">
              {busy ? 'Сохраняю…' : nameSync.busy ? 'Меняю имя…' : mode === 'queue' ? 'Поставить в очередь' : 'Поставить задачу'}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

