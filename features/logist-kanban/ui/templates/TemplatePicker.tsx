'use client';
// Выбор шаблона в окне ответа логиста (спека v2, п.4). Вставляет сессия UI логиста:
//   <TemplatePicker kind="question" task={{ manager_name, deal_id, product_group, volume, address, logist_name, groupId }}
//                   onPick={text => setDraft(d => d ? `${d}\n${text}` : text)} />
// kind — вид ответа, который сейчас пишет логист: «вопрос менеджеру» (задача не закрывается) или «результат» (закрывает).
// Предлагаются только шаблоны этого вида: общие (подходящие проекту задачи) + личные. Подстановка — на клиенте той же
// чистой функцией, что и на сервере (engine/templates/render.ts); не найденные в задаче данные остаются плейсхолдерами
// в тексте и перечисляются под выбором — логист допишет руками.
import { useState } from 'react';
import { FileText } from 'lucide-react';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { renderTemplate } from '@/features/logist-kanban/engine/templates/render';
import {
  PLACEHOLDERS, TEMPLATE_KIND_LABEL,
  type PlaceholderKey, type TemplateContext, type TemplateKind,
} from '@/features/logist-kanban/engine/templates/types';
import { useLogistTemplates } from './api';

export interface TemplatePickerTask extends TemplateContext {
  /** Проект Битрикса задачи (group_id) — общие шаблоны, ограниченные другими проектами, не показываются. */
  groupId?: number | null;
}

const GROUP_LABEL = { shared: 'Общие', personal: 'Мои' } as const;
const LABEL = new Map(PLACEHOLDERS.map(p => [p.key, p.label]));

export function TemplatePicker({ kind, task, onPick, manageHref = '/logist-kanban/templates', className }: {
  kind: TemplateKind;
  task: TemplatePickerTask;
  /** Готовый текст с подставленными данными задачи. */
  onPick: (text: string) => void;
  /** Ссылка «Настроить» (экран управления шаблонами); null — не показывать. */
  manageHref?: string | null;
  className?: string;
}) {
  const q = useLogistTemplates({ kind, groupId: task.groupId ?? null });
  const [missing, setMissing] = useState<PlaceholderKey[]>([]);
  const list = q.data?.templates ?? [];

  const options: SearchSelectOption[] = list.map(t => ({
    value: String(t.id),
    label: t.name,
    hint: t.body.replace(/\s+/g, ' ').slice(0, 80),
    group: GROUP_LABEL[t.scope],
  }));

  const pick = (v: string) => {
    const t = list.find(x => String(x.id) === v);
    if (!t) return;
    const r = renderTemplate(t.body, task);
    setMissing(r.missing);
    onPick(r.text);
  };

  return (
    <div className={`flex min-w-0 flex-col gap-1 ${className ?? ''}`}>
      <div className="flex min-w-0 items-center gap-2">
        <FileText size={14} className="shrink-0 text-[var(--color-text-muted)]" aria-hidden />
        <SearchSelect
          options={options}
          value=""
          onChange={pick}
          disabled={q.isLoading || !!q.error || !options.length}
          placeholder={q.isLoading ? 'Загружаю шаблоны…' : options.length ? `Шаблон: ${TEMPLATE_KIND_LABEL[kind].toLowerCase()}` : 'Шаблонов этого вида нет'}
          searchPlaceholder="Найти шаблон…"
          ariaLabel={`Шаблон ответа — ${TEMPLATE_KIND_LABEL[kind]}`}
          className="min-h-11 min-w-0 flex-1 sm:min-h-9"
        />
        {manageHref && (
          <a href={manageHref} target="_blank" rel="noreferrer"
            className="tap-target shrink-0 rounded px-1.5 py-1 text-[12px] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text)]">
            Настроить
          </a>
        )}
      </div>
      {q.error && <p role="alert" className="text-[12px] text-[var(--color-negative)]">{(q.error as Error).message}</p>}
      {missing.length > 0 && (
        <p className="text-[12px] text-[var(--color-warning)]">
          Нет данных в задаче — допишите в тексте: {missing.map(k => LABEL.get(k) ?? k).join(', ')}.
        </p>
      )}
    </div>
  );
}
