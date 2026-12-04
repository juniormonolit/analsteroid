'use client';
// Экран «Шаблоны ответов» логистов (спека v2, п.4): общие (ведёт руководитель логистов / админ) и личные (сам логист).
// Для каждого шаблона: вид, проекты, активен, порядок (стрелки), правка в Modal, удаление с подтверждением.
import { useState } from 'react';
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import {
  TEMPLATE_KIND_LABEL, type LogistTemplate, type TemplateKind, type TemplateProject, type TemplateScope,
} from '@/features/logist-kanban/engine/templates/types';
import { useLogistTemplates, useTemplateMutations } from './api';
import { TemplateEditModal } from './TemplateEditModal';

type KindFilter = 'all' | TemplateKind;
const FILTERS: { key: KindFilter; label: string }[] = [
  { key: 'all', label: 'Все' }, { key: 'question', label: TEMPLATE_KIND_LABEL.question }, { key: 'result', label: TEMPLATE_KIND_LABEL.result },
];

export function TemplatesManager() {
  const q = useLogistTemplates({ manage: true });
  const [filter, setFilter] = useState<KindFilter>('all');
  const [edit, setEdit] = useState<{ scope: TemplateScope; template: LogistTemplate | null } | null>(null);

  const data = q.data;
  const shown = (scope: TemplateScope) => (data?.templates ?? []).filter(t => t.scope === scope && (filter === 'all' || t.kind === filter));

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-4xl flex-col gap-4 p-3 sm:p-5">
      <header className="flex min-w-0 flex-col gap-1">
        <h1 className="text-lg font-semibold">Шаблоны ответов</h1>
        <p className="text-[13px] text-[var(--color-text-muted)]">
          «Вопрос менеджеру» — сообщение в чат задачи, задача остаётся открытой. «Результат» — ответ, который закрывает задачу.
          Данные задачи подставляются вместо плейсхолдеров при выборе шаблона в окне ответа.
        </p>
      </header>

      {/* Три вкладки — перенос строки вместо горизонтальной ленты (CLAUDE.md, п.12) */}
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Вид шаблона">
        {FILTERS.map(f => (
          <button key={f.key} type="button" role="tab" aria-selected={filter === f.key} onClick={() => setFilter(f.key)}
            className={`min-h-11 rounded-full border px-3 text-[13px] sm:min-h-9 ${filter === f.key
              ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-text-inverse)]'
              : 'border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]'}`}>
            {f.label}
          </button>
        ))}
      </div>

      {q.isLoading && <p className="text-[13px] text-[var(--color-text-muted)]">Загружаю…</p>}
      {q.error && <p role="alert" className="text-[13px] text-[var(--color-negative)]">{(q.error as Error).message}</p>}

      {data && (
        <>
          <Section title="Общие" scope="shared" list={shown('shared')} canCreate={data.canManageShared} projects={data.projects}
            note={data.canManageShared ? 'Видят все логисты своих проектов.' : 'Ведёт руководитель логистов.'}
            onEdit={t => setEdit({ scope: 'shared', template: t })} onCreate={() => setEdit({ scope: 'shared', template: null })}
            canEdit={t => !!t.canEdit} />
          <Section title="Мои" scope="personal" list={shown('personal')} canCreate={data.canManagePersonal} projects={data.projects}
            note={data.canManagePersonal ? 'Видите только вы.' : 'Личные шаблоны доступны логистам с привязкой к Битриксу.'}
            onEdit={t => setEdit({ scope: 'personal', template: t })} onCreate={() => setEdit({ scope: 'personal', template: null })}
            canEdit={t => !!t.canEdit} />
        </>
      )}

      {edit && data && <TemplateEditModal scope={edit.scope} template={edit.template} projects={data.projects} onClose={() => setEdit(null)} />}
    </div>
  );
}

function Section({ title, scope, list, note, canCreate, canEdit, projects, onEdit, onCreate }: {
  title: string; scope: TemplateScope; list: LogistTemplate[]; note: string; canCreate: boolean;
  canEdit: (t: LogistTemplate) => boolean; projects: TemplateProject[];
  onEdit: (t: LogistTemplate) => void; onCreate: () => void;
}) {
  const m = useTemplateMutations();
  const [del, setDel] = useState<LogistTemplate | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const names = new Map(projects.map(p => [p.groupId, p.name]));
  const editable = list.filter(canEdit);

  const move = (t: LogistTemplate, d: -1 | 1) => {
    const ids = editable.map(x => x.id);
    const i = ids.indexOf(t.id), j = i + d;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setErr(null);
    m.reorder.mutate({ scope, ids }, { onError: e => setErr(e.message) });
  };
  const toggle = (t: LogistTemplate) => {
    setErr(null);
    m.update.mutate({ id: t.id, patch: { active: !t.active } }, { onError: e => setErr(e.message) });
  };

  return (
    <section className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h2 className="text-[15px] font-semibold">{title}</h2>
        <span className="min-w-0 flex-1 text-[12px] text-[var(--color-text-muted)]">{note}</span>
        {canCreate && (
          <button type="button" onClick={onCreate}
            className="inline-flex min-h-11 items-center gap-1 rounded-md border border-dashed border-[var(--color-border-strong)] px-3 text-[13px] hover:bg-[var(--color-bg-hover)] sm:min-h-9">
            <Plus size={14} /> Шаблон
          </button>
        )}
      </div>
      {err && <p role="alert" className="text-[12.5px] text-[var(--color-negative)]">{err}</p>}
      {list.length === 0 && <p className="text-[13px] text-[var(--color-text-muted)]">Шаблонов нет.</p>}
      <ul className="flex min-w-0 flex-col gap-2">
        {list.map(t => {
          const ok = canEdit(t);
          const pos = editable.findIndex(x => x.id === t.id);
          return (
            <li key={t.id} className={`flex min-w-0 flex-col gap-1.5 rounded-lg border border-[var(--color-border)] p-2.5 ${t.active ? '' : 'opacity-60'}`}>
              <div className="flex min-w-0 items-start gap-1">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="break-words text-[14px] font-medium">{t.name}</span>
                  <div className="flex flex-wrap gap-1 text-[11.5px]">
                    <span className={`rounded px-1.5 py-0.5 ${t.kind === 'result' ? 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]' : 'bg-[var(--color-bg-hover)] text-[var(--color-text-secondary)]'}`}>
                      {TEMPLATE_KIND_LABEL[t.kind]}
                    </span>
                    {scope === 'shared' && (
                      <span className="rounded bg-[var(--color-bg-hover)] px-1.5 py-0.5 text-[var(--color-text-secondary)]">
                        {t.groupIds.length ? t.groupIds.map(g => names.get(g) ?? `проект ${g}`).join(', ') : 'Все проекты'}
                      </span>
                    )}
                    {!t.active && <span className="rounded bg-[var(--color-bg-hover)] px-1.5 py-0.5 text-[var(--color-text-muted)]">Выключен</span>}
                  </div>
                </div>
                {ok && (
                  <div className="flex shrink-0 items-center">
                    <button type="button" onClick={() => move(t, -1)} disabled={pos <= 0 || m.reorder.isPending} aria-label="Выше"
                      className="tap-target rounded p-1.5 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] disabled:opacity-30"><ArrowUp size={15} /></button>
                    <button type="button" onClick={() => move(t, 1)} disabled={pos < 0 || pos >= editable.length - 1 || m.reorder.isPending} aria-label="Ниже"
                      className="tap-target rounded p-1.5 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] disabled:opacity-30"><ArrowDown size={15} /></button>
                    <button type="button" onClick={() => onEdit(t)} aria-label="Изменить"
                      className="tap-target rounded p-1.5 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]"><Pencil size={15} /></button>
                    <button type="button" onClick={() => setDel(t)} aria-label="Удалить"
                      className="tap-target rounded p-1.5 text-[var(--color-negative)] hover:bg-[var(--color-bg-hover)]"><Trash2 size={15} /></button>
                  </div>
                )}
              </div>
              <p className="line-clamp-3 whitespace-pre-wrap break-words text-[12.5px] text-[var(--color-text-secondary)]">{t.body}</p>
              {ok && (
                <label className="inline-flex min-h-11 items-center gap-2 self-start text-[12.5px] sm:min-h-8">
                  <input type="checkbox" checked={t.active} onChange={() => toggle(t)} disabled={m.update.isPending} className="h-4 w-4" />
                  Активен
                </label>
              )}
            </li>
          );
        })}
      </ul>
      <ConfirmDialog open={!!del} title="Удалить шаблон?" tone="danger" confirmLabel="Удалить" pending={m.remove.isPending}
        description={del ? `«${del.name}» исчезнет из окна ответа${scope === 'shared' ? ' у всех логистов' : ''}. Отменить нельзя — можно вместо этого выключить.` : ''}
        onCancel={() => setDel(null)}
        onConfirm={() => { if (del) m.remove.mutate(del.id, { onSuccess: () => setDel(null), onError: e => { setErr(e.message); setDel(null); } }); }} />
    </section>
  );
}
