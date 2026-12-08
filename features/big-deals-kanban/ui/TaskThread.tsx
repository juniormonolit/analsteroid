'use client';
// Лента и поле ответа переехали в общий каркас окна задачи (components/task-window/TaskThread.tsx, ТЗ 08.12
// «единый канбан», этап 1); здесь — реэкспорт и то, что принадлежит большим: шаблоны вопросов РОПа.
import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Popover } from '@/components/ui/Popover';
import { suggestTemplate } from '../engine/templateDefaults';
import { QuestionsBlock, templateText, useBigTemplates } from './QuestionsBlock';

export { TaskThread, ThreadComposer, authorHue, buildItems, type MentionTarget } from '@/components/task-window/TaskThread';

/** Шаблоны вопросов компактно (Fable 25.11): чип шаблона «по стадии» в один тап + «Шаблоны» — весь список в поповере.
 *  Одинаково в чате и в формах «Назначить» / «Вернуть» — вместо стены из 9 чипов. */
export function TemplatePicker({ onInsert, questions, deal, mock = false, showBest = true }: {
  onInsert: (text: string) => void; questions?: string[];
  deal?: { stageName: string; categoryId?: number | null } | null; mock?: boolean; showBest?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const t = useBigTemplates(mock);
  const best = t.data ? suggestTemplate(t.data, deal) : null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {showBest && best && (
        <button type="button" onClick={() => onInsert(templateText(best.questions))} title={templateText(best.questions)}
          className="inline-flex min-h-9 min-w-0 max-w-full items-center gap-1 rounded-full border border-[var(--color-accent)] px-3 text-[12px] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)]">
          <span className="shrink-0 text-[10.5px] uppercase opacity-80">по стадии</span><span className="min-w-0 truncate font-semibold">{best.name}</span><span className="shrink-0 opacity-60">· {best.questions.length}</span>
        </button>
      )}
      <Popover open={open} onOpenChange={setOpen} side="bottom" align="start" className="w-[420px] max-w-[calc(100vw-16px)] p-3"
        trigger={<button type="button" className="inline-flex min-h-9 items-center gap-1 rounded-full border border-[var(--color-border)] px-3 text-[12px] hover:bg-[var(--color-bg-hover)]">Шаблоны<ChevronDown size={12} aria-hidden /></button>}>
        <QuestionsBlock questions={questions} deal={deal} mock={mock} onInsert={s => { onInsert(s); setOpen(false); }} />
      </Popover>
    </div>
  );
}


/** «Шаблоны» в поле чата больших: вопросы из описания задачи и шаблоны РОПа (проп templates у ThreadComposer). */
export function bigComposerTemplates(opts: { questions?: string[]; deal?: { stageName: string; categoryId?: number | null } | null; mock?: boolean }) {
  return (insert: (text: string) => void, close: () => void) => (
    <QuestionsBlock questions={opts.questions} deal={opts.deal} mock={opts.mock} onInsert={s => { insert(s); close(); }} />
  );
}

/** Чип шаблона «по стадии» над пустым полем чата больших (проп suggest у ThreadComposer). */
export function BigStageSuggest({ deal, mock = false, onInsert }: { deal?: { stageName: string; categoryId?: number | null } | null; mock?: boolean; onInsert: (text: string) => void }) {
  const t = useBigTemplates(mock);
  const best = t.data ? suggestTemplate(t.data, deal) : null;
  if (!best) return null;
  return (
    <button type="button" onClick={() => onInsert(templateText(best.questions))} title={templateText(best.questions)}
      className="inline-flex min-h-9 min-w-0 max-w-full items-center gap-1 self-start rounded-full border border-[var(--color-accent)] px-3 text-[12px] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)]">
      <span className="shrink-0 text-[10.5px] uppercase opacity-80">по стадии</span><span className="min-w-0 truncate font-semibold">{best.name}</span><span className="shrink-0 opacity-60">· {best.questions.length}</span>
    </button>
  );
}
