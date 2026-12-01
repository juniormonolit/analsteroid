'use client';
// «Висяки» канбана РОПа: сделки в колонках циклов без звонка > 1 ч рабочего времени — по РОПам всей компании
// (ТЗ ai_docs/fresh_docs/tz/2026-12-01_rop-cycles-control.md). Данные — /api/rop-kanban/stale; тот же расчёт уходит
// директору ботом в 12:15 / 16:15 / 17:45 (lib/jobs/ropCycles.ts). Только чтение; карточка ведёт в Битрикс.
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ExternalLink, RefreshCw, Send } from 'lucide-react';
import { enumParam, stringParam, useUrlState } from '@/lib/hooks/useUrlState';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { SearchSelect } from '@/components/ui/SearchSelect';
import { CHECKS, STALE_GROUPS, fmtWorkAge, type StaleGroup } from '../engine/staleRules';
import type { StaleDeal, StaleManager, StaleReport, StaleRop } from '../engine/stale';

type GroupFilter = 'all' | StaleGroup;
const GROUP_FILTERS: readonly GroupFilter[] = ['all', ...STALE_GROUPS.map(g => g.key)];
const GROUP_COLOR: Record<StaleGroup, string> = {
  unprocessed: '#b22222', priced: '#b8860b', repeatNew: '#008080', sold: '#2e8b57',
};

const rub = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });
const fmtDT = (iso: string) => new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });

class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }

const cnt = (c: Record<StaleGroup, number>, g: GroupFilter) => (g === 'all' ? STALE_GROUPS.reduce((s, x) => s + c[x.key], 0) : c[g]);
/** Есть что показать по фильтру: висяки групп или (для «все»/«необработанные») главная цифра. */
const visibleN = (x: { counts: Record<StaleGroup, number>; unprocessedAll: number }, g: GroupFilter) =>
  cnt(x.counts, g) + (g === 'all' || g === 'unprocessed' ? x.unprocessedAll : 0);

export function StaleView({ headerExtra, canSettings }: { headerExtra?: React.ReactNode; canSettings: boolean }) {
  const [rop, setRop] = useUrlState('rop', stringParam(''));
  const [group, setGroup] = useUrlState<GroupFilter>('g', enumParam(GROUP_FILTERS, 'all'));
  const [sendMsg, setSendMsg] = useState<string | null>(null);

  const { data, isLoading, error, refetch, isFetching } = useQuery<StaleReport, ApiError>({
    queryKey: ['rop-kanban-stale'],
    queryFn: async () => {
      const r = await fetch('/api/rop-kanban/stale');
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new ApiError(r.status, j.error ?? `Ошибка ${r.status}`);
      return j as StaleReport;
    },
    refetchInterval: 180_000, // сервер считает раз в 3 мин на всех — чаще спрашивать незачем
    retry: false,
  });

  const sendMe = useMutation({
    mutationFn: async () => {
      const r = await fetch('/api/rop-kanban/stale/send-me', { method: 'POST' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return j as { sent: boolean };
    },
    onSuccess: r => setSendMsg(r.sent ? 'Отчёт отправлен вам ботом «Аналитик».' : 'Бот не отправил сообщение — проверьте, включён ли бот «Аналитик».'),
    onError: e => setSendMsg(e instanceof Error ? e.message : 'Не удалось отправить'),
  });

  const rops = useMemo(() => {
    const list = (data?.rops ?? []).filter(r => (!rop || r.id === rop) && visibleN(r, group) > 0);
    return list.sort((a, b) => b.unprocessedAll - a.unprocessedAll || cnt(b.counts, group) - cnt(a.counts, group));
  }, [data, rop, group]);

  if (error?.status === 403) return <AccessDenied reason="«Висяки по РОПам» — доступ выдаётся лично (директорам по продажам)." />;

  return (
    <div className="h-full min-w-0 overflow-y-auto overflow-x-hidden">
      <div className="mx-auto flex max-w-[1400px] min-w-0 flex-col gap-4 px-4 py-4 sm:px-6 sm:py-6">
        <header className="flex min-w-0 flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold text-[var(--color-text)]">Висяки по РОПам</h1>
            <p className="mt-1 text-sm text-[var(--color-text-muted)]">
              Сделки в колонках циклов без звонка (по сделке или контакту) дольше часа рабочего времени.
              {data ? ` Звонки учтены по ${fmtTime(data.evalAt)} МСК.` : ''}
            </p>
            {headerExtra}
          </div>
          <div className="flex min-w-0 items-center gap-2">
            <button type="button" onClick={() => { setSendMsg(null); sendMe.mutate(); }} disabled={sendMe.isPending}
              className="flex min-h-11 items-center gap-2 rounded-lg bg-[var(--color-bg-surface)] px-3 text-sm text-[var(--color-text)] hover:bg-[var(--color-bg-hover)] disabled:opacity-60"
              title="Отчёт последней проверки — только вам, ботом «Аналитик»">
              <Send size={16} /> <span>{sendMe.isPending ? 'Отправляю…' : 'Прислать мне'}</span>
            </button>
            <button type="button" onClick={() => refetch()} aria-label="Обновить" title="Обновить"
              className="tap-target flex min-h-11 min-w-11 items-center justify-center rounded-lg bg-[var(--color-bg-surface)] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]">
              <RefreshCw size={16} className={isFetching ? 'animate-spin' : ''} />
            </button>
          </div>
        </header>

        {sendMsg && <div className="rounded-lg bg-[var(--color-bg-surface)] p-3 text-sm text-[var(--color-text)]">{sendMsg}</div>}
        {error && error.status !== 403 && <div className="rounded-lg bg-[var(--color-bg-surface)] p-4 text-sm text-[var(--color-negative)]">{error.message}</div>}
        {data?.callsStale && (
          <div className="rounded-lg bg-[var(--color-bg-surface)] p-3 text-sm text-[var(--color-negative)]">
            Звонки доезжают с опозданием (последний {data.callsFrontier ? fmtDT(data.callsFrontier) : '—'}) — часть «без звонка» может быть ложной.
          </div>
        )}
        {canSettings && <SettingsCard />}

        <section className="rounded-xl bg-[var(--color-bg-surface)] px-4 py-3" aria-label="Необработанные больше часа">
          <div className="text-sm text-[var(--color-text-muted)]">Необработанных &gt; 1 ч без звонка</div>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-3">
            <span className="text-4xl font-semibold tabular-nums text-[#b22222]">{isLoading ? '—' : data?.totals.unprocessedAll ?? 0}</span>
            <span className="text-sm text-[var(--color-text-muted)]">
              из них свежих (сегодня и прошлый рабочий день): <b className="tabular-nums text-[var(--color-text)]">{isLoading ? '—' : data?.totals.unprocessed ?? 0}</b>
            </span>
          </div>
          <div className="mt-1 text-xs text-[var(--color-text-muted)]">Все «Срочно обработать» (ЧЛ+ЮЛ), висящие в стадии больше рабочего часа без звонка по сделке или контакту.</div>
        </section>

        <section className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Висяки по колонкам">
          {STALE_GROUPS.map(g => {
            const active = group === g.key;
            return (
              <button key={g.key} type="button" aria-pressed={active} onClick={() => setGroup(active ? 'all' : g.key)} title={g.title}
                className={`min-h-11 min-w-0 rounded-xl px-3 py-2 text-left ${active ? 'ring-2 ring-[var(--color-accent)]' : ''} bg-[var(--color-bg-surface)] hover:bg-[var(--color-bg-hover)]`}>
                <div className="truncate text-xs text-[var(--color-text-muted)]">{g.key === 'unprocessed' ? 'Необраб. свежие' : g.short}</div>
                <div className="text-2xl font-semibold tabular-nums" style={{ color: GROUP_COLOR[g.key] }}>{isLoading ? '—' : data?.totals[g.key] ?? 0}</div>
              </button>
            );
          })}
        </section>
        <p className="-mt-2 text-xs text-[var(--color-text-muted)]">
          Окна: необработанные — сегодня и прошлый рабочий день; «Озвучил»/«КП» и повторные — 7 дн.; «Продано» — 14 дн. Рабочее время 09–18 МСК.
          Отчёт директору: {CHECKS.map(c => c.title.replace(/^Цикл \d \(до /, '').replace(')', '')).join(' / ')} (+15 мин).
        </p>

        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <SearchSelect ariaLabel="РОП" allLabel="Все РОПы" searchPlaceholder="Поиск РОПа"
            options={(data?.rops ?? []).map(r => ({ value: r.id, label: `${r.name} · необраб. ${r.unprocessedAll}` }))}
            value={rop} onChange={setRop} className="w-full max-w-xs sm:w-72" />
          {group !== 'all' && (
            <button type="button" onClick={() => setGroup('all')} className="min-h-11 rounded-lg px-3 text-sm text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]">
              Показать все колонки
            </button>
          )}
        </div>

        {isLoading ? (
          <div className="py-16 text-center text-sm text-[var(--color-text-muted)]">Считаю висяки…</div>
        ) : rops.length === 0 ? (
          <div className="rounded-xl bg-[var(--color-bg-surface)] py-12 text-center text-sm text-[var(--color-text-muted)]">Висяков нет — всё прозвонено ✅</div>
        ) : (
          <div className="flex min-w-0 flex-col gap-3">
            {rops.map((r, i) => <RopCard key={r.id || '-'} rop={r} idx={i + 1} group={group} />)}
          </div>
        )}
      </div>
    </div>
  );
}

function Counts({ c, group, skipUnprocessed }: { c: Record<StaleGroup, number>; group: GroupFilter; skipUnprocessed?: boolean }) {
  return (
    <span className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-xs tabular-nums">
      {STALE_GROUPS.filter(g => (group === 'all' || group === g.key) && c[g.key] > 0 && !(skipUnprocessed && g.key === 'unprocessed')).map(g => (
        <span key={g.key} style={{ color: GROUP_COLOR[g.key] }}>{g.short} {c[g.key]}</span>
      ))}
    </span>
  );
}

function RopCard({ rop, idx, group }: { rop: StaleRop; idx: number; group: GroupFilter }) {
  const nd = rop.notDistributed;
  const managers = rop.managers.filter(m => visibleN(m, group) > 0);
  return (
    <section className="min-w-0 rounded-xl bg-[var(--color-bg-surface)] p-3 sm:p-4">
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
        <h2 className="min-w-0 text-base font-semibold text-[var(--color-text)]">
          {idx}. {rop.name}
        </h2>
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-sm tabular-nums text-[#b22222]">
            необраб. &gt; 1 ч: <b>{rop.unprocessedAll}</b>{rop.unprocessedAll ? ` (свежих ${rop.counts.unprocessed})` : ''}
          </span>
          <Counts c={rop.counts} group={group} skipUnprocessed />
        </span>
      </div>
      {nd.deals.length > 0 && (group === 'all' || group === 'unprocessed') && (
        <div className="mt-2 rounded-lg border border-[#b22222]/40 p-2 text-sm">
          <div className="font-medium text-[#b22222]">
            Не раскидано необработанных: {nd.deals.length}
            <span className="font-normal text-[var(--color-text-muted)]">
              {[nd.onLeader ? ` · на РОПе/руководителе ${nd.onLeader}` : '', nd.onInactive ? ` · на уволенных/неактивных ${nd.onInactive}` : '',
                nd.onIdle ? ` · у не работающих сегодня ${nd.onIdle} (${nd.idleNames.join(', ')})` : ''].join('')}
            </span>
          </div>
          <DealList deals={nd.deals} />
        </div>
      )}
      <ul className="mt-2 flex min-w-0 flex-col divide-y divide-[var(--color-border)]">
        {managers.map(m => <ManagerRow key={m.id || '-'} m={m} group={group} />)}
      </ul>
    </section>
  );
}

function ManagerRow({ m, group }: { m: StaleManager; group: GroupFilter }) {
  const [open, setOpen] = useState(false);
  const deals = m.deals.filter(d => group === 'all' || d.group === group);
  const badge = m.holder === 'leader' ? 'РОП/руководитель' : m.holder === 'inactive' ? 'неактивен' : m.idleToday ? 'сегодня без действий' : null;
  return (
    <li className="min-w-0 py-1">
      <button type="button" onClick={() => setOpen(v => !v)} aria-expanded={open}
        className="flex min-h-11 w-full min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg px-1 text-left hover:bg-[var(--color-bg-hover)]">
        <span className="flex min-w-0 items-center gap-2">
          <ChevronDown size={14} className={`shrink-0 transition-transform ${open ? '' : '-rotate-90'}`} />
          <span className="truncate text-sm text-[var(--color-text)]">{m.name}</span>
          {badge && <span className="shrink-0 rounded-full bg-[#b22222]/10 px-2 py-0.5 text-[11px] text-[#b22222]">{badge}</span>}
        </span>
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-3">
          {m.unprocessedAll > 0 && (group === 'all' || group === 'unprocessed') && (
            <span className="text-xs tabular-nums text-[#b22222]">необраб. {m.unprocessedAll}{m.counts.unprocessed ? ` (свеж. ${m.counts.unprocessed})` : ''}</span>
          )}
          <Counts c={m.counts} group={group} skipUnprocessed />
        </span>
      </button>
      {open && <div className="pb-2 pl-6"><DealList deals={deals} /></div>}
    </li>
  );
}

function DealList({ deals }: { deals: StaleDeal[] }) {
  const g = new Map(STALE_GROUPS.map(x => [x.key, x.short]));
  return (
    <ul className="mt-1 flex min-w-0 flex-col gap-1">
      {deals.map(d => (
        <li key={d.id} className="min-w-0 text-sm">
          <a href={d.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 max-w-full items-center gap-1 text-[var(--color-accent)] hover:underline sm:min-h-0">
            <span className="truncate">{d.title}</span><ExternalLink size={12} className="shrink-0" />
          </a>
          <div className="text-xs text-[var(--color-text-muted)]">
            <span style={{ color: GROUP_COLOR[d.group] }}>{g.get(d.group)}</span> · {d.stageName} · без звонка {fmtWorkAge(d.waitMin)}
            {d.lastCall ? ` · последний звонок ${fmtDT(d.lastCall)}` : ' · звонков не было'}
            {d.amount > 0 ? ` · ${rub.format(d.amount)} ₽` : ''}
          </div>
        </li>
      ))}
    </ul>
  );
}

interface SettingsDto { installed: boolean; enabled: boolean; mode: 'preview' | 'live'; recipients: string[]; previewTo: string; names: Record<string, string> }

function SettingsCard() {
  const qc = useQueryClient();
  const [confirmLive, setConfirmLive] = useState(false);
  const { data } = useQuery<SettingsDto>({
    queryKey: ['rop-kanban-stale-settings'],
    queryFn: async () => { const r = await fetch('/api/rop-kanban/stale/settings'); if (!r.ok) throw new Error(String(r.status)); return r.json(); },
  });
  const save = useMutation({
    mutationFn: async (patch: Partial<Pick<SettingsDto, 'enabled' | 'mode'>>) => {
      const r = await fetch('/api/rop-kanban/stale/settings', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return j;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rop-kanban-stale-settings'] }),
  });
  if (!data) return null;
  if (!data.installed) return <div className="rounded-lg bg-[var(--color-bg-surface)] p-3 text-sm text-[var(--color-text-muted)]">Рассылка не установлена: нужна миграция 310.</div>;
  const nm = (id: string) => data.names[id] ?? `#${id}`;
  const btn = (active: boolean) => `min-h-11 rounded-lg px-3 text-sm ${active ? 'bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'bg-[var(--color-bg)] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`;
  return (
    <section className="rounded-xl bg-[var(--color-bg-surface)] p-3 text-sm" aria-label="Рассылка директору">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="font-medium text-[var(--color-text)]">Рассылка ботом:</span>
        <button type="button" className={btn(data.enabled)} disabled={save.isPending} onClick={() => save.mutate({ enabled: !data.enabled })}>
          {data.enabled ? 'Включена' : 'Выключена'}
        </button>
        <button type="button" className={btn(data.mode === 'preview')} disabled={save.isPending} onClick={() => save.mutate({ mode: 'preview' })}>
          Предпросмотр
        </button>
        <button type="button" className={btn(data.mode === 'live')} disabled={save.isPending} onClick={() => data.mode !== 'live' && setConfirmLive(true)}>
          Боевой
        </button>
      </div>
      <p className="mt-2 text-xs text-[var(--color-text-muted)]">
        {data.mode === 'preview'
          ? `Предпросмотр: отчёт уходит только одному получателю — ${nm(data.previewTo)}.`
          : `Боевой: отчёт уходит ${data.recipients.map(nm).join(', ') || 'никому (получатели не заданы)'}.`}
        {' '}Получатели — «Настройки → Боты → Аналитик», функция «Висяки по РОПам». Сейчас: {data.recipients.map(nm).join(', ') || '—'}.
      </p>
      {save.error && <p className="mt-1 text-xs text-[var(--color-negative)]">{(save.error as Error).message}</p>}
      <ConfirmDialog open={confirmLive} title="Включить боевую рассылку?"
        description={`Отчёт по РОПам будет уходить ${data.recipients.map(nm).join(', ') || 'никому'} в 12:15, 16:15 и 17:45 рабочих дней.`}
        confirmLabel="Включить" pending={save.isPending}
        onConfirm={() => { save.mutate({ mode: 'live' }); setConfirmLive(false); }} onCancel={() => setConfirmLive(false)} />
    </section>
  );
}
