'use client';
// Создание / правка шаблона ответа логиста (Modal: на десктопе окно, на телефоне bottom-sheet).
import { useRef, useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { SearchSelect } from '@/components/ui/SearchSelect';
import { SearchMultiSelect } from '@/components/ui/SearchMultiSelect';
import { renderTemplate } from '@/features/logist-kanban/engine/templates/render';
import {
  MAX_BODY, MAX_NAME, PLACEHOLDERS, TEMPLATE_KIND_HINT, TEMPLATE_KIND_LABEL, TEMPLATE_KINDS,
  type LogistTemplate, type TemplateContext, type TemplateKind, type TemplateProject, type TemplateScope,
} from '@/features/logist-kanban/engine/templates/types';
import { useTemplateMutations } from './api';

/** Пример данных для предпросмотра — вымышленные, без реальных людей и адресов. */
const SAMPLE: TemplateContext = {
  manager_name: 'Анна', deal_id: 100500, product_group: 'Газобетон', volume: '36 м³', address: 'адрес из сделки', logist_name: 'Логист',
};

const input = 'w-full min-w-0 rounded-md border border-[var(--color-border)] bg-transparent px-2.5 py-2 text-base sm:text-sm';

export function TemplateEditModal({ scope, template, projects, onClose }: {
  scope: TemplateScope;
  /** null — новый шаблон. */
  template: LogistTemplate | null;
  projects: TemplateProject[];
  onClose: () => void;
}) {
  const m = useTemplateMutations();
  const [name, setName] = useState(template?.name ?? '');
  const [kind, setKind] = useState<TemplateKind>(template?.kind ?? 'question');
  const [body, setBody] = useState(template?.body ?? '');
  const [groupIds, setGroupIds] = useState<string[]>((template?.groupIds ?? []).map(String));
  const [active, setActive] = useState(template?.active ?? true);
  const [err, setErr] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const busy = m.create.isPending || m.update.isPending;

  const insertPlaceholder = (key: string) => {
    const el = area.current;
    const token = `{${key}}`;
    if (!el) { setBody(b => b + token); return; }
    const s = el.selectionStart ?? body.length, e = el.selectionEnd ?? body.length;
    const next = body.slice(0, s) + token + body.slice(e);
    setBody(next);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(s + token.length, s + token.length); });
  };

  const save = async () => {
    setErr(null);
    const ids = groupIds.map(Number);
    try {
      if (template) await m.update.mutateAsync({ id: template.id, patch: { name, kind, body, active, ...(scope === 'shared' ? { groupIds: ids } : {}) } });
      else await m.create.mutateAsync({ scope, name, kind, body, active, groupIds: scope === 'shared' ? ids : [] });
      onClose();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };

  const preview = renderTemplate(body, SAMPLE).text;

  return (
    <Modal open onOpenChange={o => { if (!o) onClose(); }} desktopWidth="sm:max-w-2xl sm:w-[94vw]"
      title={`${template ? 'Шаблон' : 'Новый шаблон'} — ${scope === 'shared' ? 'общий' : 'личный'}`}>
      <div className="flex min-w-0 flex-col gap-3 text-[13px]">
        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-[12px] text-[var(--color-text-muted)]">Название</span>
          <input value={name} onChange={e => setName(e.target.value)} maxLength={MAX_NAME} className={input}
            placeholder="Например «Запрос большой — нужны данные по объекту»" />
        </label>

        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-[12px] text-[var(--color-text-muted)]">Вид</span>
            <SearchSelect ariaLabel="Вид шаблона" value={kind} onChange={v => setKind(v as TemplateKind)} className="w-full"
              options={TEMPLATE_KINDS.map(k => ({ value: k, label: TEMPLATE_KIND_LABEL[k], hint: TEMPLATE_KIND_HINT[k] }))} />
            <span className="text-[11.5px] text-[var(--color-text-muted)]">{TEMPLATE_KIND_HINT[kind]}</span>
          </div>
          {scope === 'shared' && (
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-[12px] text-[var(--color-text-muted)]">Проекты</span>
              <SearchMultiSelect ariaLabel="Проекты шаблона" value={groupIds} onChange={setGroupIds} allLabel="Все проекты снабжения"
                unitLabel="проект." className="w-full" options={projects.map(p => ({ value: String(p.groupId), label: p.name }))} />
              <span className="text-[11.5px] text-[var(--color-text-muted)]">Пусто — шаблон предлагается во всех проектах.</span>
            </div>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-[12px] text-[var(--color-text-muted)]">Текст</span>
          <div className="flex flex-wrap gap-1">
            {PLACEHOLDERS.map(p => (
              <button key={p.key} type="button" onClick={() => insertPlaceholder(p.key)} title={`Вставить {${p.key}}`}
                className="min-h-11 rounded-full border border-[var(--color-border)] px-2.5 text-[12px] hover:bg-[var(--color-bg-hover)] sm:min-h-7">
                + {p.label}
              </button>
            ))}
          </div>
          <textarea ref={area} value={body} onChange={e => setBody(e.target.value)} rows={8} maxLength={MAX_BODY}
            aria-label="Текст шаблона" className={`${input} font-mono text-[13px]`} />
          <span className="text-[11.5px] text-[var(--color-text-muted)]">
            Данные из задачи подставятся вместо плейсхолдеров в фигурных скобках. Не пишите в общий шаблон телефоны и адреса клиентов.
          </span>
        </div>

        {body.trim() && (
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-[12px] text-[var(--color-text-muted)]">Как увидит менеджер (пример данных)</span>
            <div className="whitespace-pre-wrap break-words rounded-md bg-[var(--color-bg-hover)] p-2.5 text-[13px]">{preview}</div>
          </div>
        )}

        <label className="inline-flex min-h-11 items-center gap-2 self-start">
          <input type="checkbox" checked={active} onChange={e => setActive(e.target.checked)} className="h-4 w-4" />
          Активен — предлагается в окне ответа
        </label>

        {err && <p role="alert" className="text-[var(--color-negative)]">{err}</p>}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={onClose} className="inline-flex min-h-11 items-center justify-center rounded-md border border-[var(--color-border)] px-3 hover:bg-[var(--color-bg-hover)]">Отмена</button>
          <button type="button" disabled={busy} onClick={save}
            className="inline-flex min-h-11 items-center justify-center rounded-md bg-[var(--color-accent)] px-4 font-medium text-[var(--color-text-inverse)] disabled:opacity-50">
            {busy ? 'Сохраняю…' : 'Сохранить'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
