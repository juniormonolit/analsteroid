'use client';
// Лента и поле ответа переехали в общий каркас окна задачи (components/task-window/TaskThread.tsx, ТЗ 08.12
// «единый канбан», этап 1); здесь — реэкспорт и то, что принадлежит большим: шаблоны.
// С 18.12 шаблоны — общая библиотека «Мои шаблоны» с тегами (components/templates): свой набор вопросов каждого и
// стартовый набор РОПа Осипова перенесены туда (миграция 335 + ленивый перенос). Здесь остаётся своё у больших —
// «Из описания задачи» (вопросы РОПа из текста задачи) и «Отметить РОПа».
import { AtSign } from 'lucide-react';
import { composerTemplates, StageSuggest, TemplatesButton } from '@/components/templates/TemplatesPicker';
import type { TemplateCtx } from '@/features/templates/engine/library';
import type { BigDealInfo } from '../engine/types';

export { TaskThread, ThreadComposer, authorHue, buildItems, type MentionTarget } from '@/components/task-window/TaskThread';

type DealLite = Pick<BigDealInfo, 'stageName'> & Partial<Pick<BigDealInfo, 'categoryId' | 'contactId' | 'companyId'>>;

/** Контекст шаблонов по сделке: воронка → тег ЧЛ/ЮЛ, стадия → «по стадии», заказчик и менеджер → подстановки. */
export function bigTemplateCtx(deal: DealLite | null | undefined, managerId?: string | null): TemplateCtx {
  const clientKey = deal?.companyId ? `k${deal.companyId}` : deal?.contactId ? `c${deal.contactId}` : null;
  return { funnel: deal?.categoryId ?? null, stageName: deal?.stageName ?? null, clientKey, managerId: managerId && /^\d+$/.test(managerId) ? managerId : null };
}

const chip = 'min-h-11 rounded-full border px-3 text-left text-[12px] sm:min-h-8';
const numbered = (qs: string[]) => qs.map((q, i) => `${i + 1}. ${q}`).join('\n');

/** Своё у больших над общим списком: вопросы из описания задачи и «Отметить РОПа». */
function BigExtra({ questions, rop, onInsert }: { questions?: string[]; rop?: { id: string; name: string } | null; onInsert: (text: string) => void }) {
  if (!questions?.length && !rop) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {questions && questions.length > 0 && <span className="text-[11.5px] text-[var(--color-text-muted)]">Из описания задачи:</span>}
      <div className="flex min-w-0 flex-wrap gap-1.5">
        {questions?.map((q, i) => (
          <button key={i} type="button" onClick={() => onInsert(q)} className={`${chip} border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]`}>{q}</button>
        ))}
        {questions && questions.length > 1 && (
          <button type="button" onClick={() => onInsert(numbered(questions))}
            className={`${chip} border-dashed border-[var(--color-border-strong)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]`}>Все {questions.length}</button>
        )}
        {rop && (
          <button type="button" onClick={() => onInsert(`[USER=${rop.id}]${rop.name}[/USER], `)} title={`Упомянуть РОПа исполнителя — ${rop.name}: Битрикс пришлёт ему уведомление`}
            className={`${chip} inline-flex items-center gap-1 border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]`}>
            <AtSign size={12} /> Отметить РОПа
          </button>
        )}
      </div>
    </div>
  );
}

/** Шаблоны компактно (Fable 25.11): чип шаблона «по стадии» в один тап + «Шаблоны» — общая библиотека в поповере. */
export function TemplatePicker({ onInsert, questions, deal, managerId, mock = false, showBest = true }: {
  onInsert: (text: string) => void; questions?: string[];
  deal?: DealLite | null; managerId?: string | null; mock?: boolean; showBest?: boolean;
}) {
  return (
    <TemplatesButton ctx={bigTemplateCtx(deal, managerId)} mock={mock} showBest={showBest} onInsert={onInsert}
      extra={questions?.length ? <BigExtra questions={questions} onInsert={onInsert} /> : undefined} />
  );
}

/** «Шаблоны» в поле чата больших (проп templates у ThreadComposer). */
export function bigComposerTemplates(opts: { questions?: string[]; rop?: { id: string; name: string } | null; deal?: DealLite | null; managerId?: string | null; mock?: boolean }) {
  return (insert: (text: string) => void, close: () => void) => composerTemplates({
    ctx: bigTemplateCtx(opts.deal, opts.managerId), mock: opts.mock,
    extra: <BigExtra questions={opts.questions} rop={opts.rop} onInsert={t => { insert(t); close(); }} />,
  })(insert, close);
}

/** Чип шаблона «по стадии» над пустым полем чата больших (проп suggest у ThreadComposer). */
export function BigStageSuggest({ deal, managerId, mock = false, onInsert }: { deal?: DealLite | null; managerId?: string | null; mock?: boolean; onInsert: (text: string) => void }) {
  return <StageSuggest ctx={bigTemplateCtx(deal, managerId)} mock={mock} onInsert={onInsert} />;
}
