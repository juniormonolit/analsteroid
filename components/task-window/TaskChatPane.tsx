'use client';
// Чат задачи в окне — один на всех (ТЗ 07.12 «единое окно», шаг 2; ТЗ 08.12 «единый канбан», этап 1): лента
// TaskThread + поле ThreadComposer (черновик в localStorage, @-упоминания, «Шаблоны» — источник пропом, вложения)
// + плашка ошибки правки сообщения. Отправка, правка и источник шаблонов — у раздела: большие — вопросы РОПа,
// повторка — ReplyTemplates, Задачник — без шаблонов (пока).
import { needsBitrixLogin } from '@/lib/bitrix/openFromBitrix';
import { OpenFromBitrix } from './OpenFromBitrix';
import { useState, type ComponentProps, type ReactNode } from 'react';
import type { BigChatFile, BigChatMessage } from '@/features/big-deals-kanban/engine/taskDetails';
import { TaskThread, ThreadComposer } from './TaskThread';

export type ComposerProps = ComponentProps<typeof ThreadComposer>;

export function TaskChatPane({ messages, me, roles = {}, lastSeenAt = null, loading = false, error, emptyText = 'Сообщений пока нет',
  emphasize, marks, thinDivider, fileHref, onEdit, title, composer, composerTop, notice, footer, className = 'h-[70dvh] lg:h-auto lg:min-h-0 lg:flex-1' }: {
  messages: BigChatMessage[] | null;
  /** Bitrix id смотрящего: свои сообщения — справа. */
  me: string | null;
  roles?: Record<string, string>;
  /** Прошлое открытие — разделитель «новое с прошлого раза». */
  lastSeenAt?: string | null;
  loading?: boolean;
  /** Ошибка загрузки ленты. */
  error?: string | null;
  emptyText?: string;
  emphasize?: Record<string, string>;
  /** Метки на сообщениях по id (логисты: «Результат» — сообщение-ответ задачи). */
  marks?: Record<number, string>;
  thinDivider?: boolean;
  fileHref?: (f: BigChatFile) => string | null;
  /** Правка своего сообщения; бросает ошибку — текст ошибки плашкой над полем. Нет — карандаш не показываем. */
  onEdit?: (messageId: number, text: string) => Promise<void>;
  /** Заголовок над лентой; нет — без него (вкладки задач над чатом уже подписывают, чей это чат). */
  title?: string | null;
  /** Поле ответа; null — без поля (например, задача ещё не ушла в Битрикс). */
  composer: ComposerProps | null;
  /** Над полем ответа, в той же рамке (логисты: «Сообщение / Вопрос менеджеру / Ответить результатом» и шаблоны). */
  composerTop?: ReactNode;
  /** Вместо ленты (например, «Чат появится, когда задача уйдёт в Битрикс»). */
  notice?: string | null;
  /** Под лентой, когда поля ответа нет (переписка только для чтения — «написать в Битриксе»). */
  footer?: ReactNode;
  className?: string;
}) {
  const [editError, setEditError] = useState<string | null>(null);
  return (
    <section aria-label="Чат задачи" className={`flex min-h-0 min-w-0 flex-col rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] ${className}`}>
      {notice ? <p className="p-3 text-[var(--color-text-muted)]">{notice}</p> : (
        <>
          {title && <h3 className="px-3 pt-3 text-[12px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">{title}</h3>}
          {error && <p className="px-3 pt-2 text-[var(--color-negative)]">{error}{needsBitrixLogin(error) && <OpenFromBitrix className="mt-1.5" />}</p>}
          <TaskThread messages={messages} viewerId={me} roles={roles} lastSeenAt={lastSeenAt} loading={loading} emphasize={emphasize} marks={marks} thinDivider={thinDivider}
            fileHref={fileHref} emptyText={emptyText} className="min-h-40 flex-1 px-3 py-2"
            onEdit={onEdit ? async (messageId, text) => {
              try { setEditError(null); await onEdit(messageId, text); return true; }
              catch (e) { setEditError(e instanceof Error ? e.message : 'Не удалось исправить сообщение'); return false; }
            } : undefined} />
          {editError && (
            <div role="alert" className="mx-3 mb-2 flex items-start justify-between gap-2 rounded-md bg-[var(--color-negative-soft)] px-2.5 py-1.5 text-[12px] text-[var(--color-negative)]">
              <span className="min-w-0 break-words">{editError}{needsBitrixLogin(editError) && <OpenFromBitrix className="mt-1.5" />}</span>
              <button type="button" onClick={() => setEditError(null)} aria-label="Скрыть" className="tap-target shrink-0">×</button>
            </div>
          )}
          {composer && <div className="flex min-w-0 flex-col gap-1.5 border-t border-[var(--color-border)] p-2">{composerTop}<ThreadComposer {...composer} /></div>}
          {!composer && footer}
        </>
      )}
    </section>
  );
}
