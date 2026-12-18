'use client';
// Редактор общей библиотеки шаблонов (план 18.12): шаблоны и теги. Открывается из пикера («Мои шаблоны», Modal) и
// страницей ЛК «Шаблоны». Свои шаблоны — создать, изменить, теги, «публичный»; чужие публичные — разложить по своим
// тегам (видно только вам); модератор правит чужие публичные и системные. Теги: базовые ЧЛ/ЮЛ — не трогаются, общие —
// заводит модератор, свои — каждый.
import { useMemo, useState } from 'react';
import { Check, Globe, Pencil, Plus, Search, Tag, Trash2, X } from 'lucide-react';
import { PLACEHOLDERS, toDisplayBody, toStoredBody } from '@/features/repeat-kanban/engine/templatePlaceholders';
import {
  MAX_OWN_TAGS, NAME_MAX, TAG_MAX, filterTemplates, orderTags, questionLines,
  type LibTag, type LibTemplate, type LibraryResponse, type TemplateKind,
} from '@/features/templates/engine/library';
import { useTemplateLibrary, useTemplateMutation } from './useTemplateLibrary';

const input = 'w-full min-w-0 rounded-md border border-[var(--color-border)] bg-transparent px-2.5 py-2 text-base sm:text-sm';
const btn = 'inline-flex min-h-11 items-center justify-center gap-1 rounded-md border border-[var(--color-border)] px-3 text-[13px] hover:bg-[var(--color-bg-hover)] disabled:opacity-50';
const primary = 'inline-flex min-h-11 items-center justify-center rounded-md bg-[var(--color-accent)] px-4 text-[13px] font-medium text-[var(--color-text-inverse)] disabled:opacity-50';
const chip = (on: boolean) => `inline-flex min-h-11 items-center gap-1 rounded-full border px-3 text-[12.5px] sm:min-h-8 ${on ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]'}`;
const TAG_KIND_LABEL = { base: 'базовый', common: 'общий', own: 'ваш' } as const;

type Draft = { id: number | null; name: string; body: string; kind: TemplateKind; isPublic: boolean; tagIds: number[]; system: boolean };

export function TemplatesManager({ mock = false }: { mock?: boolean }) {
  const q = useTemplateLibrary(mock);
  const call = useTemplateMutation(mock);
  const data = q.data;
  const tags = useMemo(() => orderTags(data?.tags ?? []), [data]);
  const [tagId, setTagId] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const [cur, setCur] = useState<Draft | null>(null);
  const [myTagsFor, setMyTagsFor] = useState<LibTemplate | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(true); setErr(null);
    try { await fn(); after?.(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };

  if (q.isLoading) return <p className="text-[13px] text-[var(--color-text-muted)]">Загружаю шаблоны…</p>;
  if (q.error || !data) return <p className="text-[13px] text-[var(--color-negative)]">{(q.error as Error | null)?.message ?? 'Шаблоны не загрузились'}</p>;

  const list = filterTemplates(data.templates, tagId, search);
  const mine = list.filter(t => t.mine), others = list.filter(t => !t.mine);

  const save = (d: Draft) => run(() => call(
    { method: 'POST', body: { op: 'save', id: d.id ?? undefined, name: d.name, body: toStoredBody(d.body), kind: d.kind, isPublic: d.isPublic, tagIds: d.tagIds } },
    lib => mockSave(lib, d),
  ), () => setCur(null));
  const remove = (t: LibTemplate) => {
    if (!window.confirm(`Удалить шаблон «${t.name}»?${t.isPublic ? ' Он пропадёт у всех.' : ''}`)) return;
    void run(() => call({ method: 'DELETE', query: `id=${t.id}` }, lib => ({ ...lib, templates: lib.templates.filter(x => x.id !== t.id) })), () => setCur(null));
  };

  if (cur) {
    const lines = cur.kind === 'questions' ? questionLines(cur.body).length : 0;
    const usable = tags.filter(g => !(g.kind === 'own' && cur.id !== null && !data.templates.find(t => t.id === cur.id)?.mine));
    return (
      <div className="flex min-w-0 flex-col gap-2.5 text-[13px]">
        <input value={cur.name} onChange={e => setCur({ ...cur, name: e.target.value })} maxLength={NAME_MAX} autoFocus
          placeholder="Название, например «Юрлица · Счёт отправлен»" aria-label="Название шаблона" className={`${input} font-semibold`} />
        <div role="radiogroup" aria-label="Как вставлять" className="flex flex-wrap gap-1.5">
          <button type="button" role="radio" aria-checked={cur.kind === 'text'} onClick={() => setCur({ ...cur, kind: 'text' })} className={chip(cur.kind === 'text')}>Текст</button>
          <button type="button" role="radio" aria-checked={cur.kind === 'questions'} onClick={() => setCur({ ...cur, kind: 'questions' })} className={chip(cur.kind === 'questions')}
            title="Каждая строка — вопрос; вставится нумерованным списком">Вопросы списком</button>
        </div>
        <textarea value={cur.body} onChange={e => setCur({ ...cur, body: e.target.value })} rows={7} aria-label="Текст шаблона"
          placeholder={cur.kind === 'questions' ? 'Когда закупка?\nОтправлен счёт? Если нет — почему?\nЕсть ли цена дешевле?' : '{{Имя менеджера}}, сделай звонок…'} className={input} />
        {cur.kind === 'questions' && <span className="text-[11.5px] text-[var(--color-text-muted)]">Вопросов: {lines} — по одному в строке, вставятся нумерованным списком.</span>}
        <div className="flex flex-col gap-1">
          <span className="text-[11.5px] text-[var(--color-text-muted)]">Подстановки — заполнятся при вставке (где есть заказчик; где нет — уберутся):</span>
          <div className="flex flex-wrap gap-1.5">
            {PLACEHOLDERS.map(p => (
              <button key={p.key} type="button" title={p.hint} onClick={() => setCur({ ...cur, body: `${cur.body}${cur.body && !/\s$/.test(cur.body) ? ' ' : ''}{{${p.label}}}` })}
                className="min-h-11 rounded-full border border-[var(--color-border)] px-2.5 text-[12px] hover:bg-[var(--color-bg-hover)] sm:min-h-8">+ {p.label}</button>
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-[11.5px] text-[var(--color-text-muted)]">Теги — в каких группах показывать шаблон:</span>
          <div className="flex flex-wrap gap-1.5">
            {usable.map(g => {
              const on = cur.tagIds.includes(g.id);
              return (
                <button key={g.id} type="button" aria-pressed={on} className={chip(on)}
                  onClick={() => setCur({ ...cur, tagIds: on ? cur.tagIds.filter(x => x !== g.id) : [...cur.tagIds, g.id] })}>
                  {on && <Check size={12} aria-hidden />}{g.name}
                </button>
              );
            })}
          </div>
        </div>
        {!cur.system && (
          <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 sm:min-h-8">
            <input type="checkbox" checked={cur.isPublic} onChange={e => setCur({ ...cur, isPublic: e.target.checked })} className="h-4 w-4 accent-[var(--color-accent)]" />
            Публичный — увидят все, с пометкой автора
          </label>
        )}
        {err && <p role="alert" className="text-[var(--color-negative)]">{err}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={() => { setCur(null); setErr(null); }} className={btn}>Назад</button>
          <button type="button" disabled={busy || cur.name.trim().length < 2 || cur.body.trim().length < 3} onClick={() => void save(cur)} className={primary}>{busy ? 'Сохраняю…' : 'Сохранить'}</button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-3 text-[13px]">
      <p className="text-[12.5px] text-[var(--color-text-muted)]">
        Шаблоны работают во всех полях, где пишут комментарий к задаче: окна больших, повторки и Задачника, формы логистов.
        Свои видите только вы; «публичный» — увидят все с пометкой автора{data.canModerate ? '. Вы модератор: правите чужие публичные и общие шаблоны, заводите общие теги' : ''}.
        Теги — группы в пикере: ЧЛ и ЮЛ — базовые (по воронке сделки выбираются сами), остальные — ваши{data.canModerate ? ' и общие' : ''}.
      </p>

      <TagsBlock tags={tags} canModerate={data.canModerate} busy={busy} run={run} call={call} />

      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <button type="button" onClick={() => setTagId(null)} className={chip(tagId === null)}>Все</button>
        {tags.map(g => <button key={g.id} type="button" onClick={() => setTagId(g.id)} className={chip(tagId === g.id)}>{g.name}</button>)}
      </div>
      <label className="relative flex min-w-0 items-center">
        <Search size={14} className="pointer-events-none absolute left-2.5 text-[var(--color-text-muted)]" aria-hidden />
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Найти шаблон…" aria-label="Найти шаблон" className={`${input} pl-8`} />
      </label>

      <button type="button" onClick={() => setCur({ id: null, name: '', body: '', kind: 'text', isPublic: false, tagIds: tagId ? [tagId] : [], system: false })}
        className="inline-flex min-h-11 items-center justify-center gap-1 self-start rounded-md border border-dashed border-[var(--color-border-strong)] px-3 hover:bg-[var(--color-bg-hover)]">
        <Plus size={14} /> Новый шаблон
      </button>

      <Group title="Мои" items={mine} tags={tags} onEdit={t => setCur(draftOf(t))} onRemove={remove} onMyTags={setMyTagsFor} busy={busy} />
      <Group title="Публичные и общие" items={others} tags={tags} onEdit={t => setCur(draftOf(t))} onRemove={remove} onMyTags={setMyTagsFor} busy={busy} />
      {!list.length && <p className="text-[var(--color-text-muted)]">{data.templates.length ? 'Под этот тег и поиск шаблонов нет.' : 'Шаблонов пока нет — создайте первый.'}</p>}
      {err && <p role="alert" className="text-[var(--color-negative)]">{err}</p>}

      {myTagsFor && (
        <MyTagsEditor t={myTagsFor} tags={tags} busy={busy} onClose={() => setMyTagsFor(null)}
          onSave={ids => void run(() => call({ method: 'POST', body: { op: 'myTags', templateId: myTagsFor.id, tagIds: ids } },
            lib => ({ ...lib, templates: lib.templates.map(x => (x.id === myTagsFor.id ? { ...x, myTagIds: ids, tagIds: [...new Set([...x.tagIds.filter(i => !x.myTagIds.includes(i)), ...ids])] } : x)) })), () => setMyTagsFor(null))} />
      )}
    </div>
  );
}

const draftOf = (t: LibTemplate): Draft => ({
  id: t.id, name: t.name, body: toDisplayBody(t.body), kind: t.kind, isPublic: t.isPublic,
  tagIds: t.tagIds.filter(id => !t.myTagIds.includes(id)), system: t.system,
});

function mockSave(lib: LibraryResponse, d: Draft): LibraryResponse {
  const body = toStoredBody(d.body);
  if (d.id) return { ...lib, templates: lib.templates.map(t => (t.id === d.id ? { ...t, name: d.name, body, kind: d.kind, isPublic: d.isPublic, tagIds: d.tagIds } : t)) };
  const id = Math.max(0, ...lib.templates.map(t => t.id)) + 1;
  return { ...lib, templates: [{ id, name: d.name, body, kind: d.kind, isPublic: d.isPublic, owner: 'вы', mine: true, system: false, canEdit: true, sort: 0, tagIds: d.tagIds, myTagIds: [] }, ...lib.templates] };
}

function Group({ title, items, tags, onEdit, onRemove, onMyTags, busy }: {
  title: string; items: LibTemplate[]; tags: LibTag[]; busy: boolean;
  onEdit: (t: LibTemplate) => void; onRemove: (t: LibTemplate) => void; onMyTags: (t: LibTemplate) => void;
}) {
  if (!items.length) return null;
  const name = new Map(tags.map(g => [g.id, g.name]));
  return (
    <section className="flex min-w-0 flex-col gap-1.5" aria-label={title}>
      <h3 className="text-[11.5px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">{title} · {items.length}</h3>
      <ul className="flex min-w-0 flex-col gap-1.5">
        {items.map(t => (
          <li key={t.id} className="flex min-w-0 items-start gap-1 rounded-lg border border-[var(--color-border)] px-2.5 py-1.5">
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <span className="min-w-0 break-words font-semibold">{t.name}</span>
                {t.isPublic && <span className="inline-flex items-center gap-0.5 text-[11.5px] text-[var(--color-text-muted)]"><Globe size={11} /> {t.mine ? 'публичный' : t.owner}</span>}
                {t.kind === 'questions' && <span className="text-[11.5px] text-[var(--color-text-muted)]">· {questionLines(t.body).length} вопр.</span>}
                {t.tagIds.map(id => name.get(id) && <span key={id} className="rounded bg-[var(--color-bg-hover)] px-1.5 text-[11px]">{name.get(id)}</span>)}
              </div>
              <p className="line-clamp-2 break-words text-[12px] text-[var(--color-text-muted)]">{toDisplayBody(t.body).replace(/\n/g, ' · ')}</p>
            </div>
            {t.canEdit ? (
              <>
                <button type="button" aria-label={`Изменить «${t.name}»`} title="Изменить" disabled={busy} onClick={() => onEdit(t)}
                  className="tap-target rounded p-1.5 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text)]"><Pencil size={15} /></button>
                <button type="button" aria-label={`Удалить «${t.name}»`} title="Удалить" disabled={busy} onClick={() => onRemove(t)}
                  className="tap-target rounded p-1.5 text-[var(--color-negative)] hover:bg-[var(--color-bg-hover)]"><Trash2 size={15} /></button>
              </>
            ) : (
              <button type="button" aria-label={`Мои теги для «${t.name}»`} title="Разложить по своим тегам — видно только вам" disabled={busy} onClick={() => onMyTags(t)}
                className="tap-target rounded p-1.5 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text)]"><Tag size={15} /></button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function MyTagsEditor({ t, tags, busy, onSave, onClose }: { t: LibTemplate; tags: LibTag[]; busy: boolean; onSave: (ids: number[]) => void; onClose: () => void }) {
  const author = t.tagIds.filter(id => !t.myTagIds.includes(id));
  const [ids, setIds] = useState<number[]>(t.myTagIds);
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-[var(--color-accent)] bg-[var(--color-accent-soft)] p-2.5">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 font-semibold">Мои теги для «{t.name}»</span>
        <button type="button" onClick={onClose} aria-label="Закрыть" className="tap-target rounded p-1"><X size={15} /></button>
      </div>
      <span className="text-[11.5px] text-[var(--color-text-muted)]">Шаблон чужой — ваши теги видите только вы; теги автора остаются.</span>
      <div className="flex flex-wrap gap-1.5">
        {tags.map(g => {
          const fromAuthor = author.includes(g.id);
          const on = fromAuthor || ids.includes(g.id);
          return (
            <button key={g.id} type="button" disabled={fromAuthor} aria-pressed={on} title={fromAuthor ? 'Тег от автора' : undefined} className={`${chip(on)} disabled:opacity-70`}
              onClick={() => setIds(x => (x.includes(g.id) ? x.filter(i => i !== g.id) : [...x, g.id]))}>
              {on && <Check size={12} aria-hidden />}{g.name}
            </button>
          );
        })}
      </div>
      <div className="flex justify-end"><button type="button" disabled={busy} onClick={() => onSave(ids)} className={primary}>{busy ? 'Сохраняю…' : 'Сохранить'}</button></div>
    </div>
  );
}

function TagsBlock({ tags, canModerate, busy, run, call }: {
  tags: LibTag[]; canModerate: boolean; busy: boolean;
  run: (fn: () => Promise<unknown>, after?: () => void) => Promise<void>;
  call: ReturnType<typeof useTemplateMutation>;
}) {
  const [name, setName] = useState('');
  const [common, setCommon] = useState(false);
  const [edit, setEdit] = useState<{ id: number; name: string } | null>(null);
  const own = tags.filter(t => t.kind === 'own').length;
  const add = () => void run(() => call({ method: 'POST', body: { op: 'tag', name, common } },
    lib => ({ ...lib, tags: [...lib.tags, { id: Math.max(0, ...lib.tags.map(t => t.id)) + 1, name: name.trim(), kind: common ? 'common' : 'own', systemKey: null, canEdit: true }] })),
    () => { setName(''); setCommon(false); });
  const rename = (id: number, n: string) => void run(() => call({ method: 'POST', body: { op: 'tag', id, name: n } },
    lib => ({ ...lib, tags: lib.tags.map(t => (t.id === id ? { ...t, name: n.trim() } : t)) })), () => setEdit(null));
  const remove = (g: LibTag) => {
    if (!window.confirm(`Удалить тег «${g.name}»? Шаблоны останутся, пропадёт только тег.`)) return;
    void run(() => call({ method: 'DELETE', query: `tag=${g.id}` }, lib => ({ ...lib, tags: lib.tags.filter(t => t.id !== g.id), templates: lib.templates.map(t => ({ ...t, tagIds: t.tagIds.filter(i => i !== g.id) })) })));
  };
  return (
    <section aria-label="Теги" className="flex min-w-0 flex-col gap-2 rounded-lg border border-[var(--color-border)] p-2.5">
      <h3 className="text-[11.5px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">Теги</h3>
      <ul className="flex min-w-0 flex-wrap gap-1.5">
        {tags.map(g => (
          <li key={g.id} className="inline-flex min-h-9 min-w-0 items-center gap-1 rounded-full border border-[var(--color-border)] pl-3 pr-1 text-[12.5px]">
            {edit?.id === g.id ? (
              <>
                <input value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} maxLength={TAG_MAX} autoFocus aria-label="Новое имя тега"
                  onKeyDown={e => { if (e.key === 'Enter' && edit.name.trim()) rename(g.id, edit.name); if (e.key === 'Escape') setEdit(null); }}
                  className="w-28 min-w-0 bg-transparent text-base outline-none sm:text-[12.5px]" />
                <button type="button" aria-label="Сохранить имя" disabled={busy || !edit.name.trim()} onClick={() => rename(g.id, edit.name)} className="tap-target rounded p-1"><Check size={13} /></button>
                <button type="button" aria-label="Отмена" onClick={() => setEdit(null)} className="tap-target rounded p-1"><X size={13} /></button>
              </>
            ) : (
              <>
                <span className="min-w-0 truncate">{g.name}</span>
                <span className="text-[10.5px] text-[var(--color-text-muted)]">{TAG_KIND_LABEL[g.kind]}</span>
                {g.canEdit && <>
                  <button type="button" aria-label={`Переименовать тег «${g.name}»`} disabled={busy} onClick={() => setEdit({ id: g.id, name: g.name })} className="tap-target rounded p-1 text-[var(--color-text-muted)] hover:text-[var(--color-text)]"><Pencil size={12} /></button>
                  <button type="button" aria-label={`Удалить тег «${g.name}»`} disabled={busy} onClick={() => remove(g)} className="tap-target rounded p-1 text-[var(--color-negative)]"><Trash2 size={12} /></button>
                </>}
              </>
            )}
          </li>
        ))}
      </ul>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <input value={name} onChange={e => setName(e.target.value)} maxLength={TAG_MAX} placeholder="Новый тег, например «Газобетон»" aria-label="Новый тег"
          onKeyDown={e => { if (e.key === 'Enter' && name.trim()) add(); }} className={`${input} min-h-11 flex-1 basis-48 sm:min-h-9`} />
        {canModerate && (
          <label className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 text-[12.5px] sm:min-h-9" title="Общий тег увидят все">
            <input type="checkbox" checked={common} onChange={e => setCommon(e.target.checked)} className="h-4 w-4 accent-[var(--color-accent)]" /> общий для всех
          </label>
        )}
        <button type="button" disabled={busy || !name.trim() || (!common && own >= MAX_OWN_TAGS)} onClick={add} className={btn}><Plus size={14} /> Добавить тег</button>
      </div>
    </section>
  );
}
