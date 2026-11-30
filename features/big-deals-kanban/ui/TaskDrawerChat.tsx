'use client';
// Чат задачи прямо в канбане (встреча 11.11). С 25.11 — на общей ленте TaskThread (свои справа от смотрящего, служебные
// свёрнуты, автосообщения канбана — событиями) и компактном композере ThreadComposer (владелец 25.11 + спецификация Fable):
// шаблоны — кнопкой «Шаблоны» и одним чипом «по стадии», «Отметить» — кнопкой @. Отправка — action 'comment' от имени нажавшего.
import type { BigTaskCard } from '../engine/types';
import type { BigChatMessage } from '../engine/taskDetails';
import { postBigAction } from './TaskDrawerShared';
import { TaskThread, ThreadComposer, type MentionTarget } from './TaskThread';
import { useBigPeople } from './usePeople';

export function TaskChat({ card, messages, loading, onSent, questions, rop, inject, me = null, lastSeenAt = null, mock = false, className = '', title = 'Чат задачи', participants, canManage = false }: {
  card: BigTaskCard; messages: BigChatMessage[] | null; loading: boolean; onSent: (card?: BigTaskCard) => void;
  /** Вопросы из описания задачи — в «Шаблонах». */
  questions?: string[];
  /** РОП исполнителя — в «@». */
  rop?: { id: string; name: string } | null;
  /** Текст снаружи (ИИ-оценка: «Спросить по красным и жёлтым») — дописывается в черновик. */
  inject?: { text: string; key: number } | null;
  /** Bitrix id смотрящего: свои сообщения — справа, себя в «@» не показываем. */
  me?: string | null;
  /** Когда смотрящий открывал карточку в прошлый раз — разделитель «новое». */
  lastSeenAt?: string | null;
  mock?: boolean;
  className?: string;
  /** Заголовок над лентой; null — без него (вкладки задач над чатом уже подписывают, чей это чат). */
  title?: string | null;
  /** Участники задачи (свежие из GET /task/{id}): отмеченный «@» не-участник — предложить добавить наблюдателем. */
  participants?: string[];
  /** РОП задачи: может добавить отмеченного наблюдателем. */
  canManage?: boolean;
}) {
  const people = useBigPeople(!mock).data;
  // Кого можно отметить: ответственный по сделке первым (Осипов 24.11), исполнитель, РОП. Себя — нет.
  const mentions: MentionTarget[] = [];
  const roles: Record<string, string> = {};
  const addM = (p: { id: string; name: string } | null | undefined, role: string) => {
    if (!p?.id || !/^\d+$/.test(p.id)) return;
    roles[p.id] ??= role;
    if (p.id !== me && !mentions.some(m => m.id === p.id)) mentions.push({ id: p.id, name: p.name, role });
  };
  addM(card.responsible, 'исполнитель');
  addM(card.deal?.assigned, 'по сделке');
  addM(rop, 'РОП');
  // В «@» ответственный по сделке — первым.
  mentions.sort((a, b) => (a.role === 'по сделке' ? -1 : b.role === 'по сделке' ? 1 : 0));

  return (
    <section className={`flex min-h-0 min-w-0 flex-col rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] ${className}`}>
      {title && <h3 className="px-3 pt-3 text-[12px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">{title}</h3>}
      <TaskThread messages={messages} viewerId={me} roles={roles} lastSeenAt={lastSeenAt} loading={loading}
        fileHref={mock ? undefined : f => (f.id ? `/api/big-deals-kanban/task/${card.id}/file/${f.id}` : null)}
        className="min-h-40 flex-1 px-3 py-2" />
      <div className="border-t border-[var(--color-border)] p-2">
        <ThreadComposer mentions={mentions} people={people} participants={participants} canAddAuditor={canManage}
          questions={questions} deal={card.deal} mock={mock} inject={inject}
          placeholder="Сообщение менеджеру — уйдёт в чат задачи от вашего имени. @ — отметить"
          onSend={async (text, attachments, extra) => {
            if (mock) { onSent(); return; }
            const r = await postBigAction({ type: 'comment', taskId: card.id, text, attachments, ...(extra.addAuditors.length ? { addAuditors: extra.addAuditors } : {}) });
            onSent(r.card);
            return r.warnings;
          }} />
      </div>
    </section>
  );
}
