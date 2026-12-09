'use client';

// «Товары КЦ: соответствия» (задача владельца 09.12, миграция 325). Для каждой категории КЦ
// (sa.product_groups) — какие группы товаров позиций (sa.head_groups) считаются её товаром. На этой
// таблице считается метрика отчётов «Товары КЦ в сделке» и отметка у сделок в разбивке.
// Уточнение по названию — для групп, общих у нескольких категорий («Теплоизоляция…» → минвата / ЭППС).

import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Plus, Trash2, Search } from 'lucide-react';
import { SearchMultiSelect } from '@/components/ui/SearchMultiSelect';
import { SearchSelect } from '@/components/ui/SearchSelect';
import type { KcGoodsMapPayload } from '@/app/api/kc-goods-map/route';

const btn = 'inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 text-sm text-[var(--color-text)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50';
const btnPrimary = 'inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-3 text-sm text-[var(--color-text-inverse)] hover:bg-[var(--color-accent-hover)] disabled:opacity-50';

type Filter = 'all' | 'empty' | 'patterns' | 'manual';
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'Все' },
  { key: 'empty', label: 'Без соответствий' },
  { key: 'patterns', label: 'С уточнением' },
  { key: 'manual', label: 'Правились вручную' },
];

interface Draft { groups: string[]; refined: { hg: string; pat: string }[] }

export function KcGoodsMapPage() {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ['kc-goods-map'],
    queryFn: async (): Promise<KcGoodsMapPayload> => {
      const r = await fetch('/api/kc-goods-map');
      const b = await r.json().catch(() => null);
      if (!r.ok) throw new Error(b?.error ?? `HTTP ${r.status}`);
      return b;
    },
  });
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<string | null>(null);

  const hgName = useMemo(() => new Map((data?.headGroups ?? []).map(h => [h.id, h.name])), [data]);
  const hgOptions = useMemo(() => (data?.headGroups ?? []).map(h => ({ value: h.id, label: h.name })), [data]);
  const byCat = useMemo(() => {
    const m = new Map<string, KcGoodsMapPayload['rows']>();
    for (const r of data?.rows ?? []) {
      const list = m.get(r.productGroupId) ?? [];
      list.push(r);
      m.set(r.productGroupId, list);
    }
    return m;
  }, [data]);

  const cats = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (data?.categories ?? []).filter(c => {
      if (needle && !c.name.toLowerCase().includes(needle)) return false;
      const rows = byCat.get(c.id) ?? [];
      if (filter === 'empty') return rows.length === 0;
      if (filter === 'patterns') return rows.some(r => r.namePattern);
      if (filter === 'manual') return rows.some(r => r.source === 'manual');
      return true;
    });
  }, [data, q, filter, byCat]);

  const emptyCount = (data?.categories ?? []).filter(c => !(byCat.get(c.id)?.length) && c.deals > 0).length;

  return (
    <div className="h-full overflow-y-auto overflow-x-hidden">
      <div className="mx-auto flex max-w-[1100px] flex-col gap-3 p-3 sm:p-6">
        <div className="min-w-0">
          <h1 className="text-lg font-bold text-[var(--color-text)]">Товары КЦ: соответствия</h1>
          <p className="text-[12px] text-[var(--color-text-muted)]">
            Какие группы товаров считаются товаром категории КЦ сделки. На этом считается метрика «Товары КЦ в сделке» и отметка
            «есть / нет» у сделок в разбивке. Перевозку и прочие услуги к товарной категории не добавляйте — иначе сделка с одной
            доставкой посчитается совпавшей. Уточнение по названию — части названия позиции через «|», без учёта регистра.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="relative flex min-w-0 flex-1 basis-56 items-center">
            <Search size={14} className="pointer-events-none absolute left-3 text-[var(--color-text-muted)]" />
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="Категория КЦ…"
              className="min-h-11 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] pl-8 pr-3 text-base sm:text-sm text-[var(--color-text)]" />
          </label>
          <div className="flex flex-wrap gap-1">
            {FILTERS.map(f => (
              <button key={f.key} onClick={() => setFilter(f.key)}
                className={`min-h-11 rounded-lg px-3 text-sm ${filter === f.key ? 'bg-[var(--color-accent-soft)] text-[var(--color-accent)] font-medium' : 'text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]'}`}>
                {f.label}{f.key === 'empty' && emptyCount > 0 ? ` · ${emptyCount}` : ''}
              </button>
            ))}
          </div>
        </div>

        {error && <div className="rounded-lg border border-[var(--color-negative)] p-3 text-sm text-[var(--color-negative)]">{(error as Error).message}</div>}
        {isLoading && <div className="space-y-2">{Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-12 rounded-lg bg-[var(--color-border)] animate-pulse" />)}</div>}

        <div className="flex flex-col divide-y divide-[var(--color-border)] rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)]">
          {cats.map(c => {
            const rows = byCat.get(c.id) ?? [];
            const isOpen = open === c.id;
            return (
              <div key={c.id}>
                <button onClick={() => setOpen(isOpen ? null : c.id)}
                  className="flex min-h-11 w-full items-start gap-2 px-3 py-2 text-left hover:bg-[var(--color-bg-hover)]">
                  <span className="mt-0.5 text-[var(--color-text-muted)]">{isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-[var(--color-text)]">{c.name}</span>
                    <span className="block text-[12px] text-[var(--color-text-muted)]">
                      {rows.length === 0
                        ? <span className="text-[var(--color-negative)]">нет соответствий — все сделки с товарами посчитаются «нет»</span>
                        : rows.map(r => `${hgName.get(r.headGroupId) ?? `#${r.headGroupId}`}${r.namePattern ? ` (${r.namePattern.split('|').slice(0, 3).join(', ')}${r.namePattern.split('|').length > 3 ? '…' : ''})` : ''}`).join(' · ')}
                    </span>
                  </span>
                  <span className="shrink-0 text-right text-[11px] text-[var(--color-text-muted)] tabular-nums">
                    {c.deals.toLocaleString('ru-RU')} сд./год
                    {rows.some(r => r.source === 'manual') && <span className="block">вручную</span>}
                  </span>
                </button>
                {isOpen && data && (
                  <CategoryEditor key={`${c.id}:${rows.length}`} categoryId={c.id} rows={rows} hgOptions={hgOptions}
                    onSaved={() => { void qc.invalidateQueries({ queryKey: ['kc-goods-map'] }); }}
                    onClose={() => setOpen(null)} />
                )}
              </div>
            );
          })}
          {!isLoading && cats.length === 0 && <div className="p-6 text-center text-sm text-[var(--color-text-muted)]">Ничего не найдено</div>}
        </div>
      </div>
    </div>
  );
}

function CategoryEditor({ categoryId, rows, hgOptions, onSaved, onClose }: {
  categoryId: string;
  rows: KcGoodsMapPayload['rows'];
  hgOptions: { value: string; label: string }[];
  onSaved: () => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => ({
    groups: rows.filter(r => !r.namePattern).map(r => r.headGroupId),
    refined: rows.filter(r => r.namePattern).map(r => ({ hg: r.headGroupId, pat: r.namePattern ?? '' })),
  }));
  const save = useMutation({
    mutationFn: async () => {
      const body = {
        productGroupId: categoryId,
        rows: [
          ...draft.groups.map(hg => ({ headGroupId: hg, namePattern: null })),
          ...draft.refined.filter(r => r.hg && r.pat.trim()).map(r => ({ headGroupId: r.hg, namePattern: r.pat })),
        ],
      };
      const r = await fetch('/api/kc-goods-map', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const b = await r.json().catch(() => null);
      if (!r.ok) throw new Error(b?.error ?? `HTTP ${r.status}`);
    },
    onSuccess: () => { onSaved(); onClose(); },
  });
  const setRef = (i: number, patch: Partial<Draft['refined'][number]>) =>
    setDraft(d => ({ ...d, refined: d.refined.map((r, j) => (j === i ? { ...r, ...patch } : r)) }));
  // Группа и без уточнения, и с ним — уточнение ничего не меняет (без уточнения подходит любая позиция).
  const shadowed = new Set(draft.groups);

  return (
    <div className="flex flex-col gap-3 border-t border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-3 sm:px-9">
      <div className="flex flex-col gap-1">
        <span className="text-[12px] font-medium text-[var(--color-text-muted)]">Группы товаров — любая позиция</span>
        <SearchMultiSelect options={hgOptions} value={draft.groups} onChange={v => setDraft(d => ({ ...d, groups: v }))}
          allLabel="Не выбрано" unitLabel="групп" searchPlaceholder="Группа товаров…" ariaLabel="Группы товаров"
          className="w-full sm:w-96 max-w-full" />
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-[12px] font-medium text-[var(--color-text-muted)]">
          Группы с уточнением по названию — позиция подходит, если её название содержит одну из частей
        </span>
        {draft.refined.map((r, i) => (
          <div key={i} className="flex flex-col gap-1 sm:flex-row sm:items-center">
            <SearchSelect options={hgOptions} value={r.hg} onChange={v => setRef(i, { hg: v })} placeholder="Группа…"
              searchPlaceholder="Группа товаров…" ariaLabel="Группа товаров" className="w-full sm:w-72 max-w-full" />
            <input value={r.pat} onChange={e => setRef(i, { pat: e.target.value })} placeholder="вата|минплит|rockwool"
              className="min-h-11 min-w-0 flex-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 text-base sm:text-sm text-[var(--color-text)]" />
            <button onClick={() => setDraft(d => ({ ...d, refined: d.refined.filter((_, j) => j !== i) }))}
              className="tap-target self-end sm:self-auto p-2 text-[var(--color-text-muted)] hover:text-[var(--color-negative)]" title="Убрать уточнение">
              <Trash2 size={14} />
            </button>
            {shadowed.has(r.hg) && <span className="text-[11px] text-[var(--color-warning)]">эта группа уже выбрана целиком — уточнение не действует</span>}
          </div>
        ))}
        <button className={`${btn} self-start`} onClick={() => setDraft(d => ({ ...d, refined: [...d.refined, { hg: '', pat: '' }] }))}>
          <Plus size={14} /> Уточнение
        </button>
      </div>

      {save.error && <div className="text-sm text-[var(--color-negative)]">{(save.error as Error).message}</div>}
      <div className="flex flex-wrap gap-2">
        <button className={btnPrimary} disabled={save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? 'Сохраняю…' : 'Сохранить'}
        </button>
        <button className={btn} onClick={onClose}>Отмена</button>
      </div>
    </div>
  );
}
