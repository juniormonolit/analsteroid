'use client';
// «Висяки по РОПам» v2 — контроль циклов (требования владельца 01.12, итерация 2): плитки дня (кликабельные),
// необработанные (> 1 ч: не трогали / недозвон / разговор без смены стадии), прозвон броней и доля прозвона вчерашних,
// зависшие в «Созвонился и озвучил», необработанные повторные. Данные — /api/rop-kanban/control (один расчёт на всех
// раз в 3 мин); фильтр по структуре — дерево отделов до менеджеров (OrgTreeChecklist), считается на клиенте.
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ExternalLink, Filter, RefreshCw, Search, Send } from 'lucide-react';
import { enumParam, listParam, stringParam, useUrlState } from '@/lib/hooks/useUrlState';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { Modal } from '@/components/ui/Modal';
import { Popover } from '@/components/ui/Popover';
import { OrgNodeRow, nodeMatches, subtreeManagerIds, type OrgTreeNode } from '@/components/org/OrgTreeChecklist';
import {
  TALK_SEC, summarizeUnproc, tilesFor, type CCall, type CDeal, type CUnprocDeal, type ControlReport, type CTiles, type Bucket,
} from '../engine/controlShared';
import { fmtWorkAge } from '../engine/staleRules';
import { SettingsCard } from './StaleSettingsCard';
import { OUTCOME_LABEL, R_PERIODS, R_PERIOD_LABEL, countBy, type RItem, type RPeriod, type ResultsReport } from '../engine/resultsShared';

class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }
const rub = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const fmtDT = (iso: string) => new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });
const fmtT = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });
const fmtDur = (sec: number) => { const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60); return h ? `${h} ч ${m} мин` : `${m} мин`; };
const ddmm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
const RED = '#b22222';

const BUCKET_LABEL: Record<Exclude<Bucket, 'fresh'>, string> = {
  untouched: 'Не трогали', noAnswer: 'Недозвон', talked: 'Разговор был, стадию не сменили',
};
const BUCKET_HINT: Record<Exclude<Bucket, 'fresh'>, string> = {
  untouched: 'ни одного исходящего звонка с попадания в стадию',
  noAnswer: `исходящие были, разговора дольше ${TALK_SEC} с нет`,
  talked: `был разговор дольше ${TALK_SEC} с, а сделка всё ещё в «Необработанных»`,
};

type Drill = { title: string; deals?: CDeal[]; calls?: { out: boolean }; items?: RItem[] } | null;

export function ControlView({ headerExtra, canSettings }: { headerExtra?: React.ReactNode; canSettings: boolean }) {
  const [sel, setSel] = useUrlState('m', listParam([]));
  const [rop, setRop] = useUrlState('rop', stringParam(''));
  const [drill, setDrill] = useState<Drill>(null);
  const [sendMsg, setSendMsg] = useState<string | null>(null);
  const [extraNames, setExtraNames] = useState<Record<string, string>>({});

  const { data, isLoading, error, refetch, isFetching } = useQuery<ControlReport, ApiError>({
    queryKey: ['rop-kanban-control'],
    queryFn: async () => {
      const r = await fetch('/api/rop-kanban/control');
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new ApiError(r.status, j.error ?? `Ошибка ${r.status}`);
      return j as ControlReport;
    },
    refetchInterval: 180_000, // сервер считает раз в 3 мин на всех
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

  const selSet = useMemo(() => new Set(sel), [sel]);
  const keep = useMemo(() => (mid: string) => {
    if (rop && data?.people[mid]?.ropId !== rop) return false;
    return selSet.size === 0 || selSet.has(mid);
  }, [rop, selSet, data]);
  const f = <T extends CDeal>(l: T[] | undefined) => (l ?? []).filter(d => keep(d.managerId));
  const scopeIds = useMemo(() => (data ? Object.keys(data.people).filter(keep) : []), [data, keep]);

  if (error?.status === 403) return <AccessDenied reason="«Висяки по РОПам» — доступ выдаётся лично (директорам по продажам)." />;

  const tiles: CTiles | null = data ? tilesFor(data, keep) : null;
  const unproc = f(data?.unprocessed);
  const repeat = f(data?.repeatNew);
  const name = (mid: string) => data?.people[mid]?.name ?? extraNames[mid] ?? `#${mid}`;
  const scopeLabel = rop ? `РОП: ${data?.people[rop]?.name ?? Object.values(data?.people ?? {}).find(p => p.ropId === rop)?.ropName ?? rop}`
    : sel.length ? `Выбрано менеджеров: ${sel.length}` : 'Вся компания';

  return (
    <div className="h-full min-w-0 overflow-y-auto overflow-x-hidden">
      <div className="mx-auto flex max-w-[1400px] min-w-0 flex-col gap-4 px-4 py-4 sm:px-6 sm:py-6">
        <header className="flex min-w-0 flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold text-[var(--color-text)]">Висяки по РОПам</h1>
            <p className="mt-1 text-sm text-[var(--color-text-muted)]">
              Контроль циклов: необработанные, брони, «Озвучил», повторные.{data ? ` Звонки учтены по ${fmtT(data.evalAt)} МСК.` : ''}
            </p>
            {headerExtra}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <StructureFilter selected={sel} onChange={v => { setSel(v); setRop(''); }} label={scopeLabel} />
            <button type="button" onClick={() => { setSendMsg(null); sendMe.mutate(); }} disabled={sendMe.isPending}
              className="flex min-h-11 items-center gap-2 rounded-lg bg-[var(--color-bg-surface)] px-3 text-sm text-[var(--color-text)] hover:bg-[var(--color-bg-hover)] disabled:opacity-60"
              title="Отчёт ботом — только вам">
              <Send size={16} /> <span>{sendMe.isPending ? 'Отправляю…' : 'Прислать мне'}</span>
            </button>
            <button type="button" onClick={() => refetch()} aria-label="Обновить" title="Обновить"
              className="tap-target flex min-h-11 min-w-11 items-center justify-center rounded-lg bg-[var(--color-bg-surface)] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]">
              <RefreshCw size={16} className={isFetching ? 'animate-spin' : ''} />
            </button>
          </div>
        </header>

        {rop && (
          <button type="button" onClick={() => setRop('')} className="-mt-2 self-start text-sm text-[var(--color-accent)] hover:underline min-h-11">
            Показан один РОП из ссылки бота — показать всю компанию
          </button>
        )}
        {sendMsg && <div className="rounded-lg bg-[var(--color-bg-surface)] p-3 text-sm text-[var(--color-text)]">{sendMsg}</div>}
        {error && error.status !== 403 && <div className="rounded-lg bg-[var(--color-bg-surface)] p-4 text-sm text-[var(--color-negative)]">{error.message}</div>}
        {data?.callsStale && (
          <div className="rounded-lg bg-[var(--color-bg-surface)] p-3 text-sm text-[var(--color-negative)]">
            Звонки доезжают с опозданием (последний {data.callsFrontier ? fmtDT(data.callsFrontier) : '—'}) — часть «без звонка» может быть ложной.
          </div>
        )}
        {canSettings && <SettingsCard />}

        {isLoading || !data || !tiles ? (
          <div className="py-16 text-center text-sm text-[var(--color-text-muted)]">Считаю…</div>
        ) : (
          <>
            <section className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" aria-label="Показатели за сегодня">
              <Tile label="Необработанные" value={tiles.unprocessed} tone={RED} onClick={() => setDrill({ title: 'Необработанные (все текущие)', deals: unproc })} />
              <Tile label="Есть цена дешевле" value={tiles.betterPrice} onClick={() => setDrill({ title: 'Есть цена дешевле', deals: f(data.betterPrice) })} />
              <Tile label="Запрос логисту" value={tiles.logistRequest} onClick={() => setDrill({ title: 'Запрос логисту (сделал запрос снабженцу)', deals: f(data.logistRequest) })} />
              <Tile label="Кол-во звонков (все)" value={tiles.callsAll} onClick={() => setDrill({ title: 'Звонки сегодня (все)', calls: { out: false } })} />
              <Tile label="Кол-во звонков (исх)" value={tiles.callsOut} onClick={() => setDrill({ title: 'Звонки сегодня (исходящие)', calls: { out: true } })} />
              <Tile label="Звонки, время (все)" text={fmtDur(tiles.callsSec)} onClick={() => setDrill({ title: 'Звонки сегодня (все)', calls: { out: false } })} />
              <Tile label="Продажи, кол-во" value={tiles.salesN} tone="var(--color-positive)" onClick={() => setDrill({ title: 'Продажи сегодня', deals: f(data.salesToday) })} />
              <Tile label="Продажи, сумма" text={`${rub.format(tiles.salesSum)} ₽`} tone="var(--color-positive)" onClick={() => setDrill({ title: 'Продажи сегодня', deals: f(data.salesToday) })} />
              <Tile label="Брони, кол-во" value={tiles.resN} onClick={() => setDrill({ title: 'Брони сегодня', deals: f(data.resToday) })} />
              <Tile label="Брони, сумма" text={`${rub.format(tiles.resSum)} ₽`} onClick={() => setDrill({ title: 'Брони сегодня', deals: f(data.resToday) })} />
            </section>
            <p className="-mt-2 text-xs text-[var(--color-text-muted)]">Сегодня, {scopeLabel.toLowerCase()}. Звонки — привязанные к сделкам. Нажмите на плитку — список.</p>

            <UnprocBlock title="Необработанные" sub="«Срочно обработать» ЧЛ и ЮЛ" list={unproc} name={name} data={data} />
            <ReserveBlock data={data} reservations={f(data.reservations)} share={f(data.reserveShare)} name={name} />
            <PricedBlock list={f(data.priced)} name={name} />
            <UnprocBlock title="Необработанные повторные" sub="«Сделка» B2C и B2B повторных воронок" list={repeat} name={name} data={data} />
            <ResultsBlock sel={selSet} rop={rop} onDrill={setDrill} onNames={setExtraNames} />
          </>
        )}
      </div>
      <DrillModal drill={drill} onClose={() => setDrill(null)} name={name} managerIds={sel.length || rop ? scopeIds : []} />
    </div>
  );
}

function Tile({ label, value, text, sub, tone, onClick }: { label: string; value?: number; text?: string; sub?: string; tone?: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="min-h-11 min-w-0 rounded-xl bg-[var(--color-bg-surface)] px-3 py-2 text-left hover:bg-[var(--color-bg-hover)]">
      <div className="truncate text-xs text-[var(--color-text-muted)]">{label}</div>
      <div className="truncate text-xl font-semibold tabular-nums sm:text-2xl" style={{ color: tone ?? 'var(--color-text)' }}>{text ?? rub.format(value ?? 0)}</div>
      {sub && <div className="truncate text-xs tabular-nums text-[var(--color-text-muted)]">{sub}</div>}
    </button>
  );
}

function Section({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return (
    <section className="min-w-0 rounded-xl bg-[var(--color-bg-surface)] p-3 sm:p-4">
      <h2 className="text-base font-semibold text-[var(--color-text)]">{title}</h2>
      {sub && <p className="text-xs text-[var(--color-text-muted)]">{sub}</p>}
      <div className="mt-2 min-w-0">{children}</div>
    </section>
  );
}

function Chip({ on, onClick, children, tone }: { on: boolean; onClick: () => void; children: React.ReactNode; tone?: string }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on}
      className={`min-h-11 rounded-lg px-3 text-sm ${on ? 'bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'bg-[var(--color-bg)] hover:bg-[var(--color-bg-hover)]'}`}
      style={!on && tone ? { color: tone } : undefined}>
      {children}
    </button>
  );
}

function UnprocBlock({ title, sub, list, name, data }: { title: string; sub: string; list: CUnprocDeal[]; name: (m: string) => string; data: ControlReport }) {
  const s = summarizeUnproc(list);
  const [b, setB] = useState<Exclude<Bucket, 'fresh'> | 'all1h'>('untouched');
  const shown = list.filter(d => d.bucket !== 'fresh' && (b === 'all1h' || d.bucket === b));
  // «Не раскидано»: > 1 ч на РОПе/руководителе, на неактивных, на менеджерах без действий сегодня.
  const nd = list.filter(d => d.bucket !== 'fresh' && d.bucket !== 'talked' && (() => {
    const p = data.people[d.managerId];
    return !p || p.holder !== 'manager' || p.idleToday;
  })());
  // По РОПам
  const byRop = new Map<string, { name: string; over: number; untouched: number; noAnswer: number; nd: number }>();
  for (const d of list) {
    if (d.bucket === 'fresh') continue;
    const p = data.people[d.managerId];
    const k = p?.ropId ?? '';
    const e = byRop.get(k) ?? { name: p?.ropName ?? 'Без РОПа', over: 0, untouched: 0, noAnswer: 0, nd: 0 };
    e.over++; if (d.bucket === 'untouched') e.untouched++; if (d.bucket === 'noAnswer') e.noAnswer++;
    if (nd.includes(d)) e.nd++;
    byRop.set(k, e);
  }
  const rops = [...byRop.values()].sort((a, c) => c.over - a.over);
  return (
    <Section title={title} sub={sub}>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
        <span>Всего сейчас: <b className="tabular-nums">{s.total}</b></span>
        <span style={{ color: RED }}>Больше 1 ч: <b className="tabular-nums text-xl">{s.over1h}</b></span>
        {nd.length > 0 && <span style={{ color: RED }}>не раскидано: <b>{nd.length}</b> (на РОПе / уволенных / не работающих сегодня)</span>}
      </div>
      <div className="mt-2 flex min-w-0 flex-wrap gap-2">
        {(['untouched', 'noAnswer', 'talked'] as const).map(k => (
          <Chip key={k} on={b === k} onClick={() => setB(k)} tone={k === 'talked' ? undefined : RED}>{BUCKET_LABEL[k]} · {s[k]}</Chip>
        ))}
        <Chip on={b === 'all1h'} onClick={() => setB('all1h')}>Все &gt; 1 ч · {s.over1h}</Chip>
      </div>
      {b !== 'all1h' && <p className="mt-1 text-xs text-[var(--color-text-muted)]">{BUCKET_LABEL[b]}: {BUCKET_HINT[b]}.</p>}
      {rops.length > 1 && (
        <div className="scroll-x mt-3">
          <table className="w-full min-w-[480px] text-sm">
            <thead><tr className="text-left text-xs text-[var(--color-text-muted)]">
              <th className="py-1 pr-2 font-normal">РОП</th><th className="px-2 font-normal">&gt; 1 ч</th><th className="px-2 font-normal">не трогали</th>
              <th className="px-2 font-normal">недозвон</th><th className="px-2 font-normal">не раскидано</th>
            </tr></thead>
            <tbody>
              {rops.map(r => (
                <tr key={r.name} className="border-t border-[var(--color-border)] tabular-nums">
                  <td className="py-1 pr-2">{r.name}</td><td className="px-2 font-semibold" style={{ color: RED }}>{r.over}</td>
                  <td className="px-2">{r.untouched}</td><td className="px-2">{r.noAnswer}</td><td className="px-2">{r.nd || ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <DealsByManager deals={shown} name={name} data={data} extra={d => `в стадии ${fmtWorkAge(d.workMin)} раб.`} />
    </Section>
  );
}

function ReserveBlock({ data, reservations, share, name }: { data: ControlReport; reservations: CDeal[]; share: CDeal[]; name: (m: string) => string }) {
  const [view, setView] = useState<'shareNo' | 'shareYes' | 'allNo' | 'allYes'>('shareNo');
  const sYes = share.filter(d => d.calledToday), sNo = share.filter(d => !d.calledToday);
  const aYes = reservations.filter(d => d.calledToday), aNo = reservations.filter(d => !d.calledToday);
  const pct = share.length ? Math.round((sYes.length / share.length) * 100) : null;
  const list = view === 'shareNo' ? sNo : view === 'shareYes' ? sYes : view === 'allNo' ? aNo : aYes;
  return (
    <Section title="Прозвон броней" sub="Бронь и подтверждённая бронь всех воронок; звонок сегодня — по сделке или контакту">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div className="rounded-lg bg-[var(--color-bg)] p-3">
          <div className="text-xs text-[var(--color-text-muted)]">Доля прозвона: в бронь за {ddmm(data.reserveDay)} → прозвонены сегодня</div>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-3">
            <span className="text-3xl font-semibold tabular-nums" style={{ color: pct != null && pct < 80 ? RED : 'var(--color-positive)' }}>{pct == null ? '—' : `${pct}%`}</span>
            <span className="text-sm tabular-nums text-[var(--color-text-muted)]">{sYes.length} из {share.length}</span>
          </div>
        </div>
        <div className="rounded-lg bg-[var(--color-bg)] p-3">
          <div className="text-xs text-[var(--color-text-muted)]">Все брони сейчас</div>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-3">
            <span className="text-3xl font-semibold tabular-nums">{reservations.length}</span>
            <span className="text-sm tabular-nums text-[var(--color-text-muted)]">прозвонены сегодня {aYes.length}, нет {aNo.length}</span>
          </div>
        </div>
      </div>
      <div className="mt-2 flex min-w-0 flex-wrap gap-2">
        <Chip on={view === 'shareNo'} onClick={() => setView('shareNo')} tone={RED}>За {ddmm(data.reserveDay)}: не прозвонены · {sNo.length}</Chip>
        <Chip on={view === 'shareYes'} onClick={() => setView('shareYes')}>За {ddmm(data.reserveDay)}: прозвонены · {sYes.length}</Chip>
        <Chip on={view === 'allNo'} onClick={() => setView('allNo')}>Все: без звонка сегодня · {aNo.length}</Chip>
        <Chip on={view === 'allYes'} onClick={() => setView('allYes')}>Все: со звонком · {aYes.length}</Chip>
      </div>
      <DealsByManager deals={list} name={name} data={data} extra={d => `${d.stageName} · ${d.days} дн.`} />
    </Section>
  );
}

const DAY_BUCKETS: { key: string; label: string; test: (d: number) => boolean }[] = [
  { key: 'd1', label: 'до 1 дн.', test: d => d <= 1 },
  { key: 'd7', label: '2–7 дн.', test: d => d >= 2 && d <= 7 },
  { key: 'd30', label: '8–30 дн.', test: d => d >= 8 && d <= 30 },
  { key: 'dx', label: 'больше 30 дн.', test: d => d > 30 },
];

function PricedBlock({ list, name }: { list: CDeal[]; name: (m: string) => string }) {
  const [b, setB] = useState('d7');
  const cur = DAY_BUCKETS.find(x => x.key === b)!;
  const avg = list.length ? Math.round(list.reduce((s, d) => s + d.days, 0) / list.length) : 0;
  return (
    <Section title="Зависшие в «Созвонился и озвучил»" sub="ЧЛ «Созвонился и озвучил цены» + ЮЛ/B2B «Отправил КП и позвонил»; дни — с попадания в стадию">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-4 text-sm">
        <span>Всего: <b className="tabular-nums text-xl">{list.length}</b></span>
        <span className="text-[var(--color-text-muted)]">в среднем {avg} дн.</span>
      </div>
      <div className="mt-2 flex min-w-0 flex-wrap gap-2">
        {DAY_BUCKETS.map(x => <Chip key={x.key} on={b === x.key} onClick={() => setB(x.key)}>{x.label} · {list.filter(d => x.test(d.days)).length}</Chip>)}
      </div>
      <DealsByManager deals={list.filter(d => cur.test(d.days))} name={name} extra={d => `${d.days} дн. в стадии`} />
    </Section>
  );
}

/** Сделки, сгруппированные по менеджеру (свёрнуто; первые 3 менеджера раскрыты). */
function DealsByManager({ deals, name, data, extra }: { deals: CDeal[]; name: (m: string) => string; data?: ControlReport; extra: (d: CDeal) => string }) {
  const [showAll, setShowAll] = useState(false);
  const groups = useMemo(() => {
    const m = new Map<string, CDeal[]>();
    for (const d of deals) m.set(d.managerId, [...(m.get(d.managerId) ?? []), d]);
    return [...m].sort((a, b) => b[1].length - a[1].length);
  }, [deals]);
  if (!deals.length) return <p className="mt-3 text-sm text-[var(--color-text-muted)]">Пусто ✅</p>;
  const vis = showAll ? groups : groups.slice(0, 15);
  return (
    <div className="mt-3 flex min-w-0 flex-col divide-y divide-[var(--color-border)]">
      {vis.map(([mid, list], i) => <ManagerGroup key={mid || '-'} mid={mid} list={list} name={name} data={data} extra={extra} open0={i < 3} />)}
      {groups.length > vis.length && (
        <button type="button" onClick={() => setShowAll(true)} className="min-h-11 text-left text-sm text-[var(--color-accent)] hover:underline">
          Показать ещё {groups.length - vis.length} менеджеров
        </button>
      )}
    </div>
  );
}

function ManagerGroup({ mid, list, name, data, extra, open0 }: { mid: string; list: CDeal[]; name: (m: string) => string; data?: ControlReport; extra: (d: CDeal) => string; open0: boolean }) {
  const [open, setOpen] = useState(open0);
  const p = data?.people[mid];
  const badge = p?.holder === 'leader' ? 'РОП/руководитель' : p?.holder === 'inactive' ? 'неактивен' : p?.idleToday ? 'сегодня без действий' : null;
  return (
    <div className="min-w-0 py-1">
      <button type="button" onClick={() => setOpen(v => !v)} aria-expanded={open}
        className="flex min-h-11 w-full min-w-0 flex-wrap items-center justify-between gap-x-3 rounded-lg px-1 text-left hover:bg-[var(--color-bg-hover)]">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm text-[var(--color-text)]">{name(mid)}</span>
          {p?.ropName && <span className="hidden truncate text-xs text-[var(--color-text-muted)] sm:inline">· {p.ropName}</span>}
          {badge && <span className="shrink-0 rounded-full px-2 py-0.5 text-[11px]" style={{ color: RED, background: `${RED}1a` }}>{badge}</span>}
        </span>
        <span className="text-sm font-semibold tabular-nums">{list.length}</span>
      </button>
      {open && <DealList deals={list} extra={extra} />}
    </div>
  );
}

function DealList({ deals, extra }: { deals: CDeal[]; extra: (d: CDeal) => string }) {
  const [n, setN] = useState(30);
  return (
    <ul className="mt-1 flex min-w-0 flex-col gap-1 pl-2">
      {deals.slice(0, n).map(d => (
        <li key={d.id} className="min-w-0 text-sm">
          <a href={d.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 max-w-full items-center gap-1 text-[var(--color-accent)] hover:underline sm:min-h-0">
            <span className="truncate">{d.title}</span><ExternalLink size={12} className="shrink-0" />
          </a>
          <div className="text-xs text-[var(--color-text-muted)]">
            {extra(d)} · {d.lastCall ? `последний звонок ${fmtDT(d.lastCall)}` : 'звонков не было'}{d.amount > 0 ? ` · ${rub.format(d.amount)} ₽` : ''}
          </div>
        </li>
      ))}
      {deals.length > n && (
        <li><button type="button" onClick={() => setN(n + 100)} className="min-h-11 text-sm text-[var(--color-accent)] hover:underline">Ещё {deals.length - n}</button></li>
      )}
    </ul>
  );
}

function DrillModal({ drill, onClose, name, managerIds }: { drill: Drill; onClose: () => void; name: (m: string) => string; managerIds: string[] }) {
  const calls = useQuery<{ calls: CCall[] }>({
    queryKey: ['rop-kanban-control-calls', drill?.calls?.out, managerIds.join(',')],
    enabled: !!drill?.calls,
    queryFn: async () => {
      const qs = new URLSearchParams({ m: managerIds.join(','), out: drill?.calls?.out ? '1' : '0' });
      const r = await fetch(`/api/rop-kanban/control/calls?${qs}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return j;
    },
    staleTime: 120_000,
  });
  return (
    <Modal open={!!drill} onOpenChange={v => { if (!v) onClose(); }} title={drill?.title} desktopWidth="sm:max-w-2xl">
      {drill?.items && (drill.items.length ? <ItemsByManager items={drill.items} name={name} /> : <p className="text-sm text-[var(--color-text-muted)]">Пусто</p>)}
      {drill?.deals && (
        drill.deals.length
          ? <DealsByManager deals={drill.deals} name={name} extra={d => `${d.stageName}`} />
          : <p className="text-sm text-[var(--color-text-muted)]">Пусто</p>
      )}
      {drill?.calls && (
        calls.isLoading ? <p className="text-sm text-[var(--color-text-muted)]">Загрузка…</p>
          : calls.error ? <p className="text-sm text-[var(--color-negative)]">{(calls.error as Error).message}</p>
          : (
            <ul className="flex min-w-0 flex-col divide-y divide-[var(--color-border)]">
              {(calls.data?.calls ?? []).map((c, i) => (
                <li key={i} className="flex min-w-0 flex-wrap items-baseline gap-x-2 py-1.5 text-sm">
                  <span className="tabular-nums text-[var(--color-text-muted)]">{fmtT(c.at)}</span>
                  <span>{c.dir === 'outbound' ? '↗' : '↙'}</span>
                  <span className="truncate">{name(c.managerId)}</span>
                  <span className="tabular-nums" style={c.missed ? { color: RED } : undefined}>{c.missed ? 'не дозвонился' : `${Math.floor(c.sec / 60)}:${String(c.sec % 60).padStart(2, '0')}`}</span>
                  {c.url && <a href={c.url} target="_blank" rel="noreferrer" className="min-w-0 truncate text-[var(--color-accent)] hover:underline">{c.dealTitle?.trim() || `#${c.dealId}`}</a>}
                </li>
              ))}
              {calls.data && calls.data.calls.length === 0 && <li className="py-2 text-sm text-[var(--color-text-muted)]">Звонков нет</li>}
            </ul>
          )
      )}
    </Modal>
  );
}

function StructureFilter({ selected, onChange, label }: { selected: string[]; onChange: (v: string[]) => void; label: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const { data, isLoading } = useQuery<{ tree: OrgTreeNode[] }>({
    queryKey: ['rop-kanban-control-org-tree'],
    queryFn: () => fetch('/api/rop-kanban/control/org-tree').then(r => r.json()),
    staleTime: 10 * 60_000, enabled: open,
  });
  const sel = useMemo(() => new Set(selected.map(Number)), [selected]);
  const toggle = (ids: number[], on: boolean) => {
    const next = new Set(sel);
    ids.forEach(id => (on ? next.add(id) : next.delete(id)));
    onChange([...next].map(String));
  };
  const total = useMemo(() => (data?.tree ?? []).reduce((n, t) => n + subtreeManagerIds(t).length, 0), [data]);
  const qq = q.trim().toLowerCase();
  return (
    <Popover open={open} onOpenChange={setOpen} align="end" className="w-[360px] max-w-[calc(100vw-16px)] p-2"
      trigger={
        <button type="button" className="flex min-h-11 max-w-[70vw] items-center gap-2 rounded-lg bg-[var(--color-bg-surface)] px-3 text-sm text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]">
          <Filter size={16} className="shrink-0" /><span className="truncate">{label}</span>
        </button>
      }>
      <div className="mb-2 flex items-center justify-between gap-2 text-[13px]">
        <span className="text-[var(--color-text-muted)]">выбрано <b className="text-[var(--color-text)]">{selected.length || 'все'}</b>{total ? ` из ${total}` : ''}</span>
        {selected.length > 0 && <button type="button" onClick={() => onChange([])} className="min-h-11 text-[var(--color-accent)] hover:underline">Вся компания</button>}
      </div>
      <div className="relative mb-2">
        <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]" />
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Отдел или менеджер…"
          className="h-11 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] pl-9 pr-3 text-base sm:text-sm" />
      </div>
      <div className="max-h-[60vh] overflow-y-auto rounded-lg border border-[var(--color-border)] py-1">
        {isLoading && <div className="px-3 py-2 text-xs text-[var(--color-text-muted)]">Загрузка оргструктуры…</div>}
        {data?.tree?.filter(n => nodeMatches(n, qq)).map(n => (
          <OrgNodeRow key={n.id} node={n} depth={0} selected={sel} onToggle={toggle} q={qq} />
        ))}
      </div>
      <p className="mt-2 text-xs text-[var(--color-text-muted)]">Пусто — вся компания (включая сделки на РОПах и неактивных аккаунтах).</p>
    </Popover>
  );
}

// ── п.6–7: обучения и задачи с результатами за период ─────────────────────────────────────────────────────────────

function ResultsBlock({ sel, rop, onDrill, onNames }: {
  sel: Set<string>; rop: string; onDrill: (d: Drill) => void; onNames: (n: Record<string, string>) => void;
}) {
  const [period, setPeriod] = useUrlState<RPeriod>('p', enumParam<RPeriod>(R_PERIODS, 'day'));
  // Лениво (инцидент 01.12): тяжёлые источники считаются только по раскрытию блока; сервер держит кэш 10 мин.
  const [open, setOpen] = useState(false);
  const { data, isLoading, error } = useQuery<ResultsReport>({
    enabled: open,
    queryKey: ['rop-kanban-control-results', period],
    queryFn: async () => {
      const r = await fetch(`/api/rop-kanban/control/results?period=${period}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return j as ResultsReport;
    },
    refetchInterval: open ? 600_000 : false,
    staleTime: 600_000,
    retry: false,
  });
  useEffect(() => {
    if (data) onNames(Object.fromEntries(Object.entries(data.people).map(([id, p]) => [id, p.name])));
  }, [data, onNames]);
  const keep = (mid: string) => (!rop || data?.people[mid]?.ropId === rop) && (sel.size === 0 || sel.has(mid));
  const k = (l: RItem[] | undefined) => (l ?? []).filter(x => keep(x.managerId));
  const groups: { key: keyof Pick<ResultsReport, 'trainings' | 'big' | 'repeat' | 'tests' | 'trainerTasks'>; title: string; total: string; outs: string[]; money?: boolean }[] = [
    { key: 'trainings', title: 'Обучения', total: 'Назначено', outs: ['attended', 'missed', 'unmarked', 'upcoming'] },
    { key: 'big', title: 'Канбан больших чеков', total: 'Поставлено задач', outs: ['sold', 'lost', 'open'], money: true },
    { key: 'repeat', title: 'Канбан повторных', total: 'Выдано задач', outs: ['sold', 'brak', 'open'], money: true },
    { key: 'tests', title: 'Тесты', total: 'Назначено', outs: ['passed', 'failed', 'overdue', 'open'] },
    { key: 'trainerTasks', title: 'Задачи «Теория» / «Практика»', total: 'Поставлено', outs: ['done', 'overdue', 'open'] },
  ];
  const bad = new Set(['missed', 'unmarked', 'lost', 'brak', 'failed', 'overdue']);
  return (
    <Section title="Обучения и задачи" sub={data ? `${R_PERIOD_LABEL[period]}: ${ddmm(data.fromDate)}–${ddmm(data.toDate)}; по дате занятия / постановки` : 'Обучения, канбаны больших и повторных, тесты, задачи «Теория»/«Практика»'}>
      {!open ? (
        <button type="button" onClick={() => setOpen(true)}
          className="min-h-11 rounded-lg bg-[var(--color-bg)] px-4 text-sm text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]">
          Показать обучения и задачи
        </button>
      ) : <>
      <div className="flex min-w-0 flex-wrap gap-2">
        {R_PERIODS.map(p => <Chip key={p} on={period === p} onClick={() => setPeriod(p)}>{R_PERIOD_LABEL[p]}</Chip>)}
      </div>
      {error && <p className="mt-2 text-sm text-[var(--color-negative)]">{(error as Error).message}</p>}
      {data?.warnings.map(w => <p key={w} className="mt-2 text-sm text-[var(--color-negative)]">{w}</p>)}
      {isLoading || !data ? <p className="mt-3 text-sm text-[var(--color-text-muted)]">Считаю…</p> : (
        <div className="mt-3 flex min-w-0 flex-col gap-3">
          {groups.map(g => {
            const list = k(data[g.key]);
            const c = countBy(list);
            return (
              <div key={g.key} className="min-w-0">
                <div className="mb-1 text-sm font-medium text-[var(--color-text)]">{g.title}</div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                  <Tile label={g.total} value={list.length} onClick={() => onDrill({ title: `${g.title}: ${g.total.toLowerCase()}`, items: list })} />
                  {g.outs.map(o => (
                    <Tile key={o} label={`${OUTCOME_LABEL[o][0].toUpperCase()}${OUTCOME_LABEL[o].slice(1)}`}
                      sub={g.money && o === 'sold' && c[o]?.sum ? `${rub.format(c[o].sum)} ₽` : undefined}
                      value={c[o]?.n ?? 0} tone={bad.has(o) && c[o]?.n ? RED : o === 'sold' || o === 'attended' || o === 'passed' || o === 'done' ? 'var(--color-positive)' : undefined}
                      onClick={() => onDrill({ title: `${g.title}: ${OUTCOME_LABEL[o]}`, items: list.filter(x => x.outcome === o) })} />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
      </>}
    </Section>
  );
}

function ItemsByManager({ items, name }: { items: RItem[]; name: (m: string) => string }) {
  const groups = useMemo(() => {
    const m = new Map<string, RItem[]>();
    for (const x of items) m.set(x.managerId, [...(m.get(x.managerId) ?? []), x]);
    return [...m].sort((a, b) => b[1].length - a[1].length);
  }, [items]);
  return (
    <div className="flex min-w-0 flex-col divide-y divide-[var(--color-border)]">
      {groups.map(([mid, list]) => (
        <div key={mid || '-'} className="min-w-0 py-2">
          <div className="flex items-baseline justify-between gap-2 text-sm"><span className="truncate">{name(mid)}</span><b className="tabular-nums">{list.length}</b></div>
          <ul className="mt-1 flex min-w-0 flex-col gap-1 pl-2">
            {list.slice(0, 100).map(x => (
              <li key={x.id} className="min-w-0 text-sm">
                {x.url
                  ? <a href={x.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 max-w-full items-center gap-1 text-[var(--color-accent)] hover:underline sm:min-h-0"><span className="truncate">{x.title}</span><ExternalLink size={12} className="shrink-0" /></a>
                  : <span className="truncate">{x.title}</span>}
                <div className="text-xs text-[var(--color-text-muted)]">{OUTCOME_LABEL[x.outcome] ?? x.outcome} · {fmtDT(x.at)}{x.amount > 0 ? ` · ${rub.format(x.amount)} ₽` : ''}</div>
              </li>
            ))}
            {list.length > 100 && <li className="text-xs text-[var(--color-text-muted)]">… и ещё {list.length - 100}</li>}
          </ul>
        </div>
      ))}
    </div>
  );
}
