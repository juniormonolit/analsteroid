'use client';
// Шаблоны ответов РОПа в окне задачи повторки (ТЗ 03.12, п. 4): свои + публичные (с автором), вставка — уже с подставленными
// значениями по заказчику карточки (POST /api/repeat-kanban/reply-templates render), текст правится перед отправкой.
// Кнопка «Шаблоны» — в поле чата (ThreadComposer, проп templates) и у комментария приёмки и возврата (ReplyTemplateButton).
// Редактор — Modal: свои шаблоны, галочка «публичный»; чужие публичные правит модератор (action.repeat_kanban.templates_moderate).
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Globe, Plus, Settings2, Trash2 } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Popover } from '@/components/ui/Popover';
import { PLACEHOLDERS, toDisplayBody, toStoredBody } from '../engine/templatePlaceholders';
import type { ReplyTemplate } from '../engine/replyTemplates';

const KEY = ['repeat-reply-templates'];
export interface TemplateCtx { clientKey: string; managerId: string }

export function useReplyTemplates() {
  return useQuery<{ templates: ReplyTemplate[]; canModerate: boolean }>({
    queryKey: KEY,
    queryFn: async () => {
      const r = await fetch('/api/repeat-kanban/reply-templates');
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return j;
    },
    staleTime: 5 * 60_000,
  });
}

async function render(body: string, ctx: TemplateCtx): Promise<string> {
  if (!/\{\{/.test(body)) return body;
  const r = await fetch('/api/repeat-kanban/reply-templates', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ render: true, body, ...ctx }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
  return j.text as string;
}

/** Готовый текст публичного шаблона по seed-имени — для «Вернуть: звони, спрашивай» (п. 5). */
export async function renderTemplateByName(name: string, fallback: string, ctx: TemplateCtx, list?: ReplyTemplate[]): Promise<string> {
  const t = list?.find(x => x.name === name);
  try { return await render(t?.body ?? fallback, ctx); } catch { return (t?.body ?? fallback).replace(/\{\{[^}]+\}\}\s*,?\s*/g, ''); }
}

const chip = 'min-h-11 max-w-full rounded-full border px-3 text-left text-[12.5px] sm:min-h-8';

/** Содержимое поповера «Шаблоны»: чипы — свои, затем публичные; клик — вставить с подстановкой. */
export function ReplyTemplatesList({ ctx, onInsert, onClose }: { ctx: TemplateCtx; onInsert: (text: string) => void; onClose?: () => void }) {
  const q = useReplyTemplates();
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState(false);
  const list = q.data?.templates ?? [];
  const own = list.filter(t => t.mine), pub = list.filter(t => !t.mine);
  const pick = async (t: ReplyTemplate) => {
    setBusy(t.id); setErr(null);
    try { onInsert(await render(t.body, ctx)); onClose?.(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  };
  const row = (items: ReplyTemplate[]) => (
    <div className="flex flex-wrap gap-1.5">
      {items.map(t => (
        <button key={t.id} type="button" disabled={busy !== null} onClick={() => void pick(t)} title={toDisplayBody(t.body)}
          className={`${chip} border-[var(--color-accent)] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)] disabled:opacity-60`}>
          {busy === t.id ? 'Подставляю…' : t.name}
          {!t.mine && <span className="ml-1 text-[10.5px] opacity-70">· {t.owner}</span>}
        </button>
      ))}
    </div>
  );
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-[11.5px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">Шаблоны ответов</span>
        <button type="button" onClick={() => setEdit(true)} title="Свои шаблоны: создать, изменить, сделать публичным"
          className="tap-target inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[12px] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text)]">
          <Settings2 size={13} /> Мои шаблоны
        </button>
      </div>
      {q.isLoading && <p className="text-[12px] text-[var(--color-text-muted)]">Загружаю шаблоны…</p>}
      {q.error && <p className="text-[12px] text-[var(--color-negative)]">{(q.error as Error).message}</p>}
      {own.length > 0 && <><span className="text-[11.5px] text-[var(--color-text-muted)]">Мои</span>{row(own)}</>}
      {pub.length > 0 && <><span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--color-text-muted)]"><Globe size={11} /> Публичные</span>{row(pub)}</>}
      {q.data && !list.length && <p className="text-[12px] text-[var(--color-text-muted)]">Шаблонов пока нет — создайте свой в «Мои шаблоны».</p>}
      {err && <p role="alert" className="text-[12px] text-[var(--color-negative)]">{err}</p>}
      {edit && q.data && <ReplyTemplatesEditor data={q.data} onClose={() => setEdit(false)} />}
    </div>
  );
}

/** «Шаблоны» у поля комментария приёмки / возврата. */
export function ReplyTemplateButton({ ctx, onInsert }: { ctx: TemplateCtx; onInsert: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen} side="bottom" align="start" className="w-[420px] max-w-[calc(100vw-16px)] p-3"
      trigger={<button type="button" className="inline-flex min-h-11 items-center gap-1 self-start rounded-full border border-[var(--color-accent)] px-3 text-[12.5px] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)] sm:min-h-9">Шаблоны<ChevronDown size={12} aria-hidden /></button>}>
      <ReplyTemplatesList ctx={ctx} onInsert={onInsert} onClose={() => setOpen(false)} />
    </Popover>
  );
}

type Draft = { id: number | null; name: string; body: string; isPublic: boolean };
const input = 'w-full min-w-0 rounded-md border border-[var(--color-border)] bg-transparent px-2.5 py-2 text-base sm:text-sm';

function ReplyTemplatesEditor({ data, onClose }: { data: { templates: ReplyTemplate[]; canModerate: boolean }; onClose: () => void }) {
  const qc = useQueryClient();
  const editable = data.templates.filter(t => t.canEdit);
  const [cur, setCur] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const call = async (fn: () => Promise<Response>) => {
    setBusy(true); setErr(null);
    try {
      const r = await fn();
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      await qc.invalidateQueries({ queryKey: KEY });
      setCur(null);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const save = (d: Draft) => call(() => fetch('/api/repeat-kanban/reply-templates', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: d.id ?? undefined, name: d.name, body: toStoredBody(d.body), isPublic: d.isPublic }),
  }));
  const remove = (id: number) => call(() => fetch(`/api/repeat-kanban/reply-templates?id=${id}`, { method: 'DELETE' }));

  return (
    <Modal open onOpenChange={o => { if (!o && !busy) onClose(); }} title="Мои шаблоны ответов" desktopWidth="sm:max-w-2xl sm:w-[94vw]">
      <div className="flex min-w-0 flex-col gap-3 text-[13px]">
        <p className="text-[12.5px] text-[var(--color-text-muted)]">
          Свои шаблоны видите только вы. Галочка «Публичный» — шаблон увидят все РОПы с пометкой автора{data.canModerate ? '; вы модератор — можете править и снимать чужие публичные' : ''}.
          Подстановки в двойных фигурных скобках заполнятся по заказчику при вставке.
        </p>
        {!cur && (
          <>
            {editable.length === 0 && <p className="text-[var(--color-text-muted)]">Своих шаблонов пока нет.</p>}
            <ul className="flex flex-col gap-1.5">
              {editable.map(t => (
                <li key={t.id} className="flex min-w-0 items-center gap-2 rounded-lg border border-[var(--color-border)] px-2.5 py-1.5">
                  <button type="button" className="min-h-11 min-w-0 flex-1 text-left sm:min-h-8" onClick={() => setCur({ id: t.id, name: t.name, body: toDisplayBody(t.body), isPublic: t.isPublic })}>
                    <span className="font-semibold">{t.name}</span>
                    {t.isPublic && <span className="ml-1.5 inline-flex items-center gap-0.5 text-[11.5px] text-[var(--color-text-muted)]"><Globe size={11} /> публичный{t.mine ? '' : ` · ${t.owner}`}</span>}
                    <span className="block truncate text-[12px] text-[var(--color-text-muted)]">{toDisplayBody(t.body)}</span>
                  </button>
                  <button type="button" aria-label={`Удалить «${t.name}»`} disabled={busy} onClick={() => void remove(t.id)}
                    className="tap-target rounded p-1.5 text-[var(--color-negative)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50"><Trash2 size={15} /></button>
                </li>
              ))}
            </ul>
            <button type="button" onClick={() => setCur({ id: null, name: '', body: '', isPublic: false })}
              className="inline-flex min-h-11 items-center justify-center gap-1 self-start rounded-md border border-dashed border-[var(--color-border-strong)] px-3 hover:bg-[var(--color-bg-hover)]">
              <Plus size={14} /> Новый шаблон
            </button>
          </>
        )}
        {cur && (
          <div className="flex min-w-0 flex-col gap-2">
            <input value={cur.name} onChange={e => setCur({ ...cur, name: e.target.value })} maxLength={60} placeholder="Название, например «Весна → сделай звонок»" aria-label="Название шаблона" className={`${input} font-semibold`} />
            <textarea value={cur.body} onChange={e => setCur({ ...cur, body: e.target.value })} rows={6} aria-label="Текст шаблона" placeholder="{{Имя менеджера}}, сделай звонок…" className={input} />
            <div className="flex flex-wrap gap-1.5">
              {PLACEHOLDERS.map(p => (
                <button key={p.key} type="button" title={p.hint} onClick={() => setCur({ ...cur, body: `${cur.body}${cur.body && !/\s$/.test(cur.body) ? ' ' : ''}{{${p.label}}}` })}
                  className="min-h-11 rounded-full border border-[var(--color-border)] px-2.5 text-[12px] hover:bg-[var(--color-bg-hover)] sm:min-h-8">+ {p.label}</button>
              ))}
            </div>
            <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 sm:min-h-8">
              <input type="checkbox" checked={cur.isPublic} onChange={e => setCur({ ...cur, isPublic: e.target.checked })} className="h-4 w-4 accent-[var(--color-accent)]" />
              Публичный — видят все РОПы
            </label>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setCur(null)} className="inline-flex min-h-11 items-center rounded-md border border-[var(--color-border)] px-3 hover:bg-[var(--color-bg-hover)]">Назад</button>
              <button type="button" disabled={busy} onClick={() => void save(cur)} className="inline-flex min-h-11 items-center rounded-md bg-[var(--color-accent)] px-4 font-medium text-[var(--color-text-inverse)] disabled:opacity-50">{busy ? 'Сохраняю…' : 'Сохранить'}</button>
            </div>
          </div>
        )}
        {err && <p role="alert" className="text-[var(--color-negative)]">{err}</p>}
      </div>
    </Modal>
  );
}
