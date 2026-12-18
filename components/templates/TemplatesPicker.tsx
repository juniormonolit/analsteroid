'use client';
// Пикер общей библиотеки шаблонов (план 18.12): один компонент во всех полях, где пишут комментарий или текст задачи —
// окна больших, повторки и Задачника, формы логистов. Сверху — чипы тегов «Все · ЧЛ · ЮЛ · общие · свои»; по умолчанию
// выбран тег по воронке сделки (0/2 → ЧЛ, 1/3 → ЮЛ; у повторки — по заказчику), поиск — когда шаблонов больше 8.
// «По стадии» — подходящий стадии шаблон первым и выделен (как было у больших). Клик — вставить с подстановками.
// «Мои шаблоны» — редактор (TemplatesManager в Modal); тот же редактор — страница ЛК «Шаблоны».
import { useMemo, useState, type ReactNode } from 'react';
import { ChevronDown, Globe, Search, Settings2 } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Popover } from '@/components/ui/Popover';
import { toDisplayBody } from '@/features/repeat-kanban/engine/templatePlaceholders';
import { baseTagFor, filterTemplates, insertText, orderTags, questionLines, suggestByStage, type LibTemplate, type TemplateCtx } from '@/features/templates/engine/library';
import { renderTemplateText, useTemplateLibrary } from './useTemplateLibrary';
import { TemplatesManager } from './TemplatesManager';

const chip = (on: boolean) => `min-h-11 rounded-full border px-3 text-[12.5px] sm:min-h-8 ${on ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]'}`;

/** Подпись под названием: автор у чужих, число вопросов у «вопросов». */
const meta = (t: LibTemplate) => [t.kind === 'questions' ? `${questionLines(t.body).length} вопр.` : null, t.mine ? null : t.owner].filter(Boolean).join(' · ');

export interface TemplatesPanelProps {
  ctx?: TemplateCtx | null;
  onInsert: (text: string) => void;
  onClose?: () => void;
  mock?: boolean;
  /** Над списком — своё у места вставки (вопросы из описания задачи, «Отметить РОПа»). */
  extra?: ReactNode;
}

/** Содержимое пикера: теги, поиск, список. Само по себе — для поповера и для поля чата (ThreadComposer.templates). */
export function TemplatesPanel({ ctx, onInsert, onClose, mock = false, extra }: TemplatesPanelProps) {
  const q = useTemplateLibrary(mock);
  const tags = useMemo(() => orderTags(q.data?.tags ?? []), [q.data]);
  const list = useMemo(() => q.data?.templates ?? [], [q.data]);
  const auto = useMemo(() => {
    const key = baseTagFor(ctx);
    const tag = key ? tags.find(t => t.systemKey === key) : null;
    return tag && list.some(t => t.tagIds.includes(tag.id)) ? tag.id : null;
  }, [ctx, tags, list]);
  const [picked, setPicked] = useState<number | null | undefined>(undefined);
  const tagId = picked === undefined ? auto : picked;
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState(false);
  const best = useMemo(() => suggestByStage(list, tags, ctx), [list, tags, ctx]);
  const shown = filterTemplates(list, tagId, search);
  const ordered = best && shown.includes(best) ? [best, ...shown.filter(t => t !== best)] : shown;
  const usedTags = tags.filter(g => list.some(t => t.tagIds.includes(g.id)) || g.kind === 'base');

  const pick = async (t: LibTemplate) => {
    setBusy(t.id); setErr(null);
    try { onInsert(await renderTemplateText(insertText(t), ctx, mock)); onClose?.(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  };

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-[11.5px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">Шаблоны</span>
        <button type="button" onClick={() => setEdit(true)} title="Свои шаблоны и теги: создать, изменить, сделать публичным"
          className="tap-target inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[12px] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text)]">
          <Settings2 size={13} /> Мои шаблоны
        </button>
      </div>
      {extra}
      {usedTags.length > 0 && (
        <div role="tablist" aria-label="Теги шаблонов" className="flex min-w-0 flex-wrap gap-1.5">
          <button type="button" role="tab" aria-selected={tagId === null} onClick={() => setPicked(null)} className={chip(tagId === null)}>Все</button>
          {usedTags.map(g => (
            <button key={g.id} type="button" role="tab" aria-selected={tagId === g.id} onClick={() => setPicked(g.id)} className={chip(tagId === g.id)}
              title={g.kind === 'base' ? 'Базовый тег' : g.kind === 'common' ? 'Общий тег — для всех' : 'Ваш тег'}>{g.name}</button>
          ))}
        </div>
      )}
      {list.length > 8 && (
        <label className="relative flex min-w-0 items-center">
          <Search size={14} className="pointer-events-none absolute left-2.5 text-[var(--color-text-muted)]" aria-hidden />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Найти шаблон…" aria-label="Найти шаблон"
            className="min-h-11 w-full min-w-0 rounded-md border border-[var(--color-border)] bg-transparent pl-8 pr-2 text-base sm:min-h-9 sm:text-sm" />
        </label>
      )}
      {q.isLoading && <p className="text-[12px] text-[var(--color-text-muted)]">Загружаю шаблоны…</p>}
      {q.error && <p className="text-[12px] text-[var(--color-negative)]">{(q.error as Error).message}</p>}
      <div className="flex max-h-[min(50dvh,360px)] min-w-0 flex-col gap-1 overflow-y-auto overscroll-contain">
        {ordered.map(t => {
          const isBest = t === best;
          return (
            <button key={t.id} type="button" disabled={busy !== null} onClick={() => void pick(t)} title={`${isBest ? `Подходит стадии «${ctx?.stageName}»\n\n` : ''}${toDisplayBody(insertText(t))}`}
              className={`flex min-h-11 w-full min-w-0 items-center gap-2 rounded-md border px-2.5 py-1.5 text-left text-[13px] disabled:opacity-60 ${isBest ? 'border-[var(--color-accent)] bg-[var(--color-accent-soft)]' : 'border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]'}`}>
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-1.5">
                  {isBest && <span className="shrink-0 rounded bg-[var(--color-accent)] px-1 text-[10px] font-semibold uppercase text-[var(--color-text-inverse)]">по стадии</span>}
                  <span className="truncate font-medium">{busy === t.id ? 'Подставляю…' : t.name}</span>
                  {t.isPublic && !t.mine && <Globe size={11} className="shrink-0 text-[var(--color-text-muted)]" aria-label="публичный" />}
                </span>
                <span className="block truncate text-[11.5px] text-[var(--color-text-muted)]">{meta(t) ? `${meta(t)} · ` : ''}{toDisplayBody(t.body).replace(/\n/g, ' · ')}</span>
              </span>
            </button>
          );
        })}
        {q.data && !ordered.length && (
          <p className="text-[12px] text-[var(--color-text-muted)]">
            {list.length ? 'Под этот тег и поиск шаблонов нет.' : 'Шаблонов пока нет — создайте свой в «Мои шаблоны».'}
            {list.length > 0 && tagId !== null && <button type="button" onClick={() => setPicked(null)} className="tap-target ml-1 underline">Показать все</button>}
          </p>
        )}
      </div>
      {err && <p role="alert" className="text-[12px] text-[var(--color-negative)]">{err}</p>}
      {edit && (
        <Modal open onOpenChange={o => { if (!o) setEdit(false); }} title="Мои шаблоны" desktopWidth="sm:max-w-3xl sm:w-[94vw]">
          <TemplatesManager mock={mock} />
        </Modal>
      )}
    </div>
  );
}

/** Кнопка «Шаблоны ▾» у поля + (по желанию) чип шаблона «по стадии» в один тап. */
export function TemplatesButton({ ctx, onInsert, mock = false, extra, showBest = false, className = '' }: Omit<TemplatesPanelProps, 'onClose'> & { showBest?: boolean; className?: string }) {
  const [open, setOpen] = useState(false);
  const q = useTemplateLibrary(mock);
  const best = useMemo(() => (showBest && q.data ? suggestByStage(q.data.templates, q.data.tags, ctx) : null), [showBest, q.data, ctx]);
  const [busy, setBusy] = useState(false);
  return (
    <div className={`flex min-w-0 flex-wrap items-center gap-1.5 ${className}`}>
      {best && (
        <button type="button" disabled={busy} title={toDisplayBody(insertText(best))}
          onClick={async () => { setBusy(true); try { onInsert(await renderTemplateText(insertText(best), ctx, mock)); } catch { onInsert(insertText(best)); } finally { setBusy(false); } }}
          className="inline-flex min-h-11 min-w-0 max-w-full items-center gap-1 rounded-full border border-[var(--color-accent)] px-3 text-[12px] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)] sm:min-h-9">
          <span className="shrink-0 text-[10.5px] uppercase opacity-80">по стадии</span><span className="min-w-0 truncate font-semibold">{best.name}</span>
        </button>
      )}
      <Popover open={open} onOpenChange={setOpen} side="bottom" align="start" className="w-[440px] max-w-[calc(100vw-16px)] p-3"
        trigger={<button type="button" className="inline-flex min-h-11 items-center gap-1 rounded-full border border-[var(--color-border)] px-3 text-[12.5px] hover:bg-[var(--color-bg-hover)] sm:min-h-9">Шаблоны<ChevronDown size={12} aria-hidden /></button>}>
        <TemplatesPanel ctx={ctx} mock={mock} extra={extra} onInsert={onInsert} onClose={() => setOpen(false)} />
      </Popover>
    </div>
  );
}

/** Для поля чата (проп templates у ThreadComposer): (insert, close) → панель. */
export function composerTemplates(opts: { ctx?: TemplateCtx | null; mock?: boolean; extra?: ReactNode }) {
  return (insert: (text: string) => void, close: () => void) => (
    <TemplatesPanel ctx={opts.ctx} mock={opts.mock} extra={opts.extra} onInsert={insert} onClose={close} />
  );
}

/** Чип «по стадии» над пустым полем чата (проп suggest у ThreadComposer). */
export function StageSuggest({ ctx, mock = false, onInsert }: { ctx?: TemplateCtx | null; mock?: boolean; onInsert: (text: string) => void }) {
  const q = useTemplateLibrary(mock);
  const best = q.data ? suggestByStage(q.data.templates, q.data.tags, ctx) : null;
  if (!best) return null;
  return (
    <button type="button" title={toDisplayBody(insertText(best))}
      onClick={async () => { try { onInsert(await renderTemplateText(insertText(best), ctx, mock)); } catch { onInsert(insertText(best)); } }}
      className="inline-flex min-h-9 min-w-0 max-w-full items-center gap-1 self-start rounded-full border border-[var(--color-accent)] px-3 text-[12px] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)]">
      <span className="shrink-0 text-[10.5px] uppercase opacity-80">по стадии</span><span className="min-w-0 truncate font-semibold">{best.name}</span>
    </button>
  );
}
