'use client';
// «Висяки по РОПам» v3 — контроль циклов (итерация 3, владелец 01.12: «хурма» → подача как в основных отчётах).
// Каждый блок — таблица ReportTable с иерархией Филиал → Отдел (РОП) → Менеджер (HierTable): при открытии всё свёрнуто до
// филиалов (17.12), итог внизу; цифра → список сделок (DealsListBody по явным id, как в отчётах) или звонков/записей в модалке.
// Учитываются только менеджеры «Отдела продаж» (движок). Списков под таблицами нет. Данные — /api/rop-kanban/control
// (один расчёт на всех раз в 3 мин) и лениво /control/results (п.6–7); фильтр-дерево по структуре — на клиенте.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ExternalLink, Filter, RefreshCw, Search, Send } from 'lucide-react';
import { boolParam, enumParam, listParam, stringParam, useUrlState } from '@/lib/hooks/useUrlState';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { Modal } from '@/components/ui/Modal';
import { Popover } from '@/components/ui/Popover';
import { OrgNodeRow, nodeMatches, subtreeManagerIds, type OrgTreeNode } from '@/components/org/OrgTreeChecklist';
import { CLIENT_LABEL, TALK_SEC, resKindMatch, type ClientKind, tilesFor, type ResFilter, type CCall, type CDeal, type CPerson, type ControlReport, type CTiles } from '../engine/controlShared';
import { OUTCOME_LABEL, R_PERIODS, R_PERIOD_LABEL, type RItem, type RPeriod, type ResultsReport } from '../engine/resultsShared';
import { SettingsCard } from './StaleSettingsCard';
import { Seg } from '@/features/reports/ui/FiltersMenu';
import { DealsPanel, HierTable, type Cell, type Col, type DrillTarget } from './HierTable';
import { dayLabel } from '../engine/staleRules';

class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }
const rub = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const fmtDT = (iso: string) => new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });
const fmtT = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });
const fmtDur = (sec: number) => { const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60); return h ? `${h} ч ${m} мин` : `${m} мин`; };
const ddmm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
/** Только токены темы (владелец 01.12: «тёмная тема тут уёбищная») — никаких hex. */
const RED = 'var(--color-negative)';

type Drill = { title: string; calls?: { out: boolean }; items?: RItem[] } | null;
type DealsDrill = { name: string; metric?: string; ids: number[]; mark?: { ids: number[]; title: string } } | null;

const ids = (l: CDeal[]) => l.map(d => d.id);
/** Сгруппировать сделки по менеджеру один раз (ячейки таблиц считаются по этому индексу). */
function byMgr<T extends { managerId: string }>(l: T[]): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of l) m.set(x.managerId, [...(m.get(x.managerId) ?? []), x]);
  return m;
}

const UNPROC_COLS: Col[] = [
  { id: 'all', name: 'Всего' }, { id: 'over', name: '> 1 ч' }, { id: 'noAnswer', name: 'Недозвон' },
  { id: 'untouched', name: 'Не трогали' }, { id: 'talked', name: 'Разговор, стадия не сменена' },
];
// ТЗ 03.12 + правка Осипова 04.12: «брони на сегодня и прозвоненные сегодня, брони поставленные вчера и прозвоненные
// со вчера, и чтоб было понятно, какие со вчера не прозвонены». «Броней всего» и «Без звонка сегодня» — под «ещё».
// «Вчера» — прошлый рабочий день (control.ts: prevWorkingDate); в понедельник это пятница, поэтому день подписан явно:
// «Поставлено пт, 11.12» (собрание 14.12: «вчера же воскресенье было… предыдущий рабочий день»).
const reserveCols = (day: string): Col[] => [
  { id: 'due', name: 'Брони на сегодня' }, { id: 'dueCalled', name: 'Прозвонено сегодня' },
  { id: 'dueShare', name: 'Доля прозвона (сегодня)', type: 'percent', pct: ['dueCalled', 'due'] },
  { id: 'moved', name: `Поставлено ${day}` }, { id: 'movedCalled', name: `Прозвонено с ${day}` },
  { id: 'movedMissed', name: `Не прозвонено с ${day}` },
  { id: 'movedShare', name: `Доля прозвона (${day})`, type: 'percent', pct: ['movedCalled', 'moved'] },
];
const NOT_CALLED_SINCE = 'Не прозвонены с перевода в бронь';
const NOT_CALLED_TODAY = 'Не прозвонены сегодня';
const reserveMoreCols = (day: string): Col[] => [
  ...reserveCols(day), { id: 'all', name: 'Броней всего' }, { id: 'noCall', name: 'Без звонка сегодня' },
];
const RES_FILTERS = ['all', 'r', 'c'] as const satisfies readonly ResFilter[];
// Фильтр ЧЛ / ЮЛ (владелец 17.12) — по воронке сделки, считает сервер (?client=); в URL — client=chl|ul.
const CLIENTS = ['all', 'chl', 'ul'] as const;
type ClientF = (typeof CLIENTS)[number];
const CLIENT_F_LABEL: Record<ClientF, string> = { all: 'Все', ...CLIENT_LABEL };
const clientQs = (c: ClientF) => (c === 'all' ? '' : `client=${c}`);
const RES_FILTER_LABEL: Record<ResFilter, string> = { all: 'Все', r: 'Бронь', c: 'Подтверждённая' };
const PRICED_COLS: Col[] = [
  { id: 'all', name: 'Всего' }, { id: 'd1', name: '≤ 1 дн.' }, { id: 'd7', name: '2–7 дн.' }, { id: 'd30', name: '8–30 дн.' },
  { id: 'dx', name: '> 30 дн.' }, { id: 'noCall', name: 'Без звонка сегодня' },
];

function unprocCells(m: Map<string, (CDeal & { bucket: string })[]>) {
  return (mid: string): Record<string, Cell> => {
    const l = m.get(mid) ?? [];
    const f = (b: string) => ({ ids: ids(l.filter(d => d.bucket === b)) });
    return { all: { ids: ids(l) }, over: { ids: ids(l.filter(d => d.bucket !== 'fresh')) }, noAnswer: f('noAnswer'), untouched: f('untouched'), talked: f('talked') };
  };
}

export function ControlView({ headerExtra, canSettings }: { headerExtra?: React.ReactNode; canSettings: boolean }) {
  const [sel, setSel] = useUrlState('m', listParam([]));
  const [rop, setRop] = useUrlState('rop', stringParam(''));
  const [resF, setResF] = useUrlState('rk', enumParam(RES_FILTERS, 'all'));
  const [resMore, setResMore] = useUrlState('rmore', boolParam(false));
  const [client, setClient] = useUrlState('client', enumParam(CLIENTS, 'all'));
  const [drill, setDrill] = useState<Drill>(null);
  const [dealsDrill, setDealsDrill] = useState<DealsDrill>(null);
  const [sendMsg, setSendMsg] = useState<string | null>(null);
  const [extraPeople, setExtraPeople] = useState<Record<string, CPerson>>({});

  const { data, isLoading, error, refetch, isFetching } = useQuery<ControlReport, ApiError>({
    queryKey: ['rop-kanban-control', client],
    queryFn: async () => {
      const r = await fetch(`/api/rop-kanban/control${client === 'all' ? '' : `?${clientQs(client)}`}`);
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

  const people = useMemo(() => ({ ...extraPeople, ...(data?.people ?? {}) }), [data, extraPeople]);
  const selSet = useMemo(() => new Set(sel), [sel]);
  const keep = useCallback((mid: string) => (!rop || people[mid]?.ropId === rop) && (selSet.size === 0 || selSet.has(mid)), [rop, selSet, people]);
  const scopeIds = useMemo(() => Object.keys(people).filter(keep), [people, keep]);
  const onDrill = useCallback((t: DrillTarget) => {
    if (t.cell.ids) setDealsDrill({ name: t.rowName, metric: t.colName, ids: t.cell.ids, mark: t.cell.mark });
    else if (t.cell.items) setDrill({ title: t.title, items: t.cell.items });
  }, []);

  const m = useMemo(() => data ? {
    un: byMgr(data.unprocessed), rep: byMgr(data.repeatNew), priced: byMgr(data.priced),
    res: byMgr(data.reservations.filter(d => resKindMatch(resF, d.resKind))),
    share: byMgr(data.reserveShare.filter(d => resKindMatch(resF, d.resKind))),
  } : null, [data, resF]);
  const unCells = useMemo(() => (m ? unprocCells(m.un) : () => ({})), [m]);
  const repCells = useMemo(() => (m ? unprocCells(m.rep) : () => ({})), [m]);
  const resCells = useCallback((mid: string): Record<string, Cell> => {
    if (!m) return {};
    const r = m.res.get(mid) ?? [], s = m.share.get(mid) ?? [];
    const due = r.filter(d => d.dueToday);
    const sinceMissed = ids(s.filter(d => !d.calledSince)), dueMissed = ids(due.filter(d => !d.calledToday));
    return {
      due: { ids: ids(due), mark: { ids: dueMissed, title: NOT_CALLED_TODAY } }, dueCalled: { ids: ids(due.filter(d => d.calledToday)) },
      moved: { ids: ids(s), mark: { ids: sinceMissed, title: NOT_CALLED_SINCE } }, movedCalled: { ids: ids(s.filter(d => d.calledSince)) },
      movedMissed: { ids: sinceMissed, mark: { ids: sinceMissed, title: NOT_CALLED_SINCE } },
      all: { ids: ids(r), mark: { ids: ids(r.filter(d => !d.calledToday)), title: NOT_CALLED_TODAY } }, noCall: { ids: ids(r.filter(d => !d.calledToday)) },
    };
  }, [m]);
  const pricedCells = useCallback((mid: string): Record<string, Cell> => {
    if (!m) return {};
    const l = m.priced.get(mid) ?? [];
    const f = (t: (d: number) => boolean) => ({ ids: ids(l.filter(d => t(d.days))) });
    return { all: { ids: ids(l) }, d1: f(d => d <= 1), d7: f(d => d >= 2 && d <= 7), d30: f(d => d >= 8 && d <= 30), dx: f(d => d > 30), noCall: { ids: ids(l.filter(d => !d.calledToday)) } };
  }, [m]);

  if (error?.status === 403) return <AccessDenied reason="«Висяк монитор» — доступ открыт админам, директорам и РОПам; остальным — в «Настройки → Матрица прав»." />;

  const tiles: CTiles | null = data ? tilesFor(data, keep) : null;
  const f = (l: CDeal[] | undefined) => (l ?? []).filter(d => keep(d.managerId));
  const name = (mid: string) => people[mid]?.name ?? `#${mid}`;
  const scopeLabel = rop ? `РОП: ${Object.values(people).find(p => p.ropId === rop)?.ropName ?? rop}`
    : sel.length ? `Выбрано менеджеров: ${sel.length}` : 'Вся компания';
  const dealsTile = (title: string, l: CDeal[]) => () => setDealsDrill({ name: scopeLabel, metric: title, ids: ids(l) });

  return (
    <div className="h-full min-w-0 overflow-y-auto overflow-x-hidden">
      <div className="mx-auto flex max-w-[1400px] min-w-0 flex-col gap-4 px-4 py-4 sm:px-6 sm:py-6">
        <header className="flex min-w-0 flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold text-[var(--color-text)]">Висяк монитор</h1>
            <p className="mt-1 text-sm text-[var(--color-text-muted)]">
              Менеджеры отдела продаж.{data ? ` Звонки учтены по ${fmtT(data.evalAt)} МСК.` : ''} Нажмите на цифру — список сделок.
            </p>
            {headerExtra}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <StructureFilter selected={sel} onChange={v => { setSel(v); setRop(''); }} label={scopeLabel} />
            <Seg tall options={[...CLIENTS]} labels={CLIENT_F_LABEL} value={client} onChange={setClient} />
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
          <button type="button" onClick={() => setRop('')} className="-mt-2 min-h-11 self-start text-sm text-[var(--color-accent)] hover:underline">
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
              <Tile label="Необработанные" value={tiles.unprocessed} tone={RED} onClick={dealsTile('Необработанные (все текущие)', f(data.unprocessed))} />
              <Tile label="Есть цена дешевле" value={tiles.betterPrice} onClick={dealsTile('Есть цена дешевле', f(data.betterPrice))} />
              <Tile label="Запрос логисту" value={tiles.logistRequest} onClick={dealsTile('Запрос логисту', f(data.logistRequest))} />
              <Tile label="Кол-во звонков (все)" value={tiles.callsAll} onClick={() => setDrill({ title: 'Звонки сегодня (все)', calls: { out: false } })} />
              <Tile label="Кол-во звонков (исх)" value={tiles.callsOut} onClick={() => setDrill({ title: 'Звонки сегодня (исходящие)', calls: { out: true } })} />
              <Tile label="Звонки, время (все)" text={fmtDur(tiles.callsSec)} onClick={() => setDrill({ title: 'Звонки сегодня (все)', calls: { out: false } })} />
              <Tile label="Продажи, кол-во" value={tiles.salesN} tone="var(--color-positive)" onClick={dealsTile('Продажи сегодня', f(data.salesToday))} />
              <Tile label="Продажи, сумма" text={`${rub.format(tiles.salesSum)} ₽`} tone="var(--color-positive)" onClick={dealsTile('Продажи сегодня', f(data.salesToday))} />
              <Tile label="Брони, кол-во" value={tiles.resN} onClick={dealsTile('Брони сегодня', f(data.resToday))} />
              <Tile label="Брони, сумма" text={`${rub.format(tiles.resSum)} ₽`} onClick={dealsTile('Брони сегодня', f(data.resToday))} />
            </section>
            <p className="-mt-2 text-xs text-[var(--color-text-muted)]">Сегодня, {scopeLabel.toLowerCase()}{client !== 'all' ? `, только ${CLIENT_LABEL[client]}` : ''}. Звонки — привязанные к сделкам{client !== 'all' ? ` ${CLIENT_LABEL[client]}` : ''}.</p>

            <Section title="Необработанные" sub={`«Срочно обработать» ЧЛ и ЮЛ. > 1 ч — рабочих; недозвон — исходящие без разговора > ${TALK_SEC} с; не трогали — ни одного исходящего`}>
              <HierTable people={people} managerIds={scopeIds} cols={UNPROC_COLS} cells={unCells} onDrill={onDrill} />
            </Section>
            <Section title="Прозвон броней" sub={`Звонок — по сделке или контакту. «Брони на сегодня» — текущие брони с делом на сегодня или просроченным, прозвон — сегодня. «Поставлено ${dayLabel(data.reserveDay)}» — переведённые в бронь (не в подтверждённую) в прошлый рабочий день, кроме уже проданных; прозвон — любой звонок с момента перевода. В списке сделок непрозвоненные — красным`}>
              <div className="mb-2 flex min-w-0 flex-wrap items-center gap-2">
                <Seg tall options={[...RES_FILTERS]} labels={RES_FILTER_LABEL} value={resF} onChange={setResF} />
                <button type="button" onClick={() => setResMore(!resMore)} aria-pressed={resMore}
                  className="min-h-11 rounded-lg px-3 text-sm text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]">
                  {resMore ? 'Скрыть «всего» и «без звонка»' : 'Ещё: броней всего, без звонка'}
                </button>
              </div>
              <HierTable people={people} managerIds={scopeIds} cols={resMore ? reserveMoreCols(dayLabel(data.reserveDay)) : reserveCols(dayLabel(data.reserveDay))} cells={resCells} onDrill={onDrill} />
            </Section>
            <Section title="Зависшие в «Созвонился и озвучил»" sub="ЧЛ «Созвонился и озвучил цены» + ЮЛ/B2B «Отправил КП и позвонил»; дни — с попадания в стадию">
              <HierTable people={people} managerIds={scopeIds} cols={PRICED_COLS} cells={pricedCells} onDrill={onDrill} />
            </Section>
            <Section title="Необработанные повторные" sub="«Сделка» B2C и B2B повторных воронок">
              <HierTable people={people} managerIds={scopeIds} cols={UNPROC_COLS} cells={repCells} onDrill={onDrill} />
            </Section>
            <ResultsBlock scopeOf={keep} onDrill={onDrill} onPeople={setExtraPeople} client={client} />
          </>
        )}
      </div>
      <DrillModal drill={drill} onClose={() => setDrill(null)} name={name} managerIds={sel.length || rop ? scopeIds : []} client={client} />
      {dealsDrill && <DealsPanel name={dealsDrill.name} metricName={dealsDrill.metric} ids={dealsDrill.ids} mark={dealsDrill.mark} onClose={() => setDealsDrill(null)} />}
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

function DrillModal({ drill, onClose, name, managerIds, client }: { drill: Drill; onClose: () => void; name: (m: string) => string; managerIds: string[]; client: ClientF }) {
  const calls = useQuery<{ calls: CCall[] }>({
    queryKey: ['rop-kanban-control-calls', drill?.calls?.out, managerIds.join(','), client],
    enabled: !!drill?.calls,
    queryFn: async () => {
      const qs = new URLSearchParams({ m: managerIds.join(','), out: drill?.calls?.out ? '1' : '0' });
      if (client !== 'all') qs.set('client', client);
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

type RKey = 'trainings' | 'big' | 'repeat' | 'tests' | 'trainerTasks';
const R_BLOCKS: { key: RKey; title: string; cols: Col[]; outs: Record<string, string> }[] = [
  { key: 'trainings', title: 'Обучения', outs: { attended: 'attended', missed: 'missed', unmarked: 'unmarked', upcoming: 'upcoming' },
    cols: [{ id: 'all', name: 'Назначено' }, { id: 'attended', name: 'Пройдено' }, { id: 'missed', name: 'Прогуляно' }, { id: 'unmarked', name: 'Не отмечено' }, { id: 'upcoming', name: 'Предстоит' }] },
  { key: 'big', title: 'Канбан больших чеков', outs: { sold: 'sold', lost: 'lost', open: 'open' },
    cols: [{ id: 'all', name: 'Поставлено' }, { id: 'sold', name: 'Продано' }, { id: 'soldSum', name: 'Продано, сумма', type: 'money' }, { id: 'lost', name: 'Отказ' }, { id: 'open', name: 'В работе' }] },
  { key: 'repeat', title: 'Канбан повторных', outs: { sold: 'sold', brak: 'brak', open: 'open' },
    cols: [{ id: 'all', name: 'Выдано' }, { id: 'sold', name: 'Продано' }, { id: 'soldSum', name: 'Продано, сумма', type: 'money' }, { id: 'brak', name: 'Брак' }, { id: 'open', name: 'В работе' }] },
  { key: 'tests', title: 'Тесты', outs: { passed: 'passed', failed: 'failed', overdue: 'overdue', open: 'open' },
    cols: [{ id: 'all', name: 'Назначено' }, { id: 'passed', name: 'Сдан' }, { id: 'failed', name: 'Не сдан' }, { id: 'overdue', name: 'Просрочено' }, { id: 'open', name: 'В работе' }] },
  { key: 'trainerTasks', title: 'Задачи «Теория» / «Практика»', outs: { done: 'done', overdue: 'overdue', open: 'open' },
    cols: [{ id: 'all', name: 'Поставлено' }, { id: 'done', name: 'Выполнено' }, { id: 'overdue', name: 'Просрочено' }, { id: 'open', name: 'В работе' }] },
];

/** Ячейка записей: у больших/повторки — сделки (дрилл-даун сделок), у остальных — сами записи. */
function itemCell(l: RItem[], deals: boolean, money = false): Cell {
  if (money) return { value: l.reduce((s, x) => s + x.amount, 0), ids: l.map(x => x.dealId).filter((d): d is number => !!d) };
  if (deals) return { ids: [...new Set(l.map(x => x.dealId).filter((d): d is number => !!d))], items: l };
  return { items: l };
}

function ResultsBlock({ scopeOf, onDrill, onPeople, client }: {
  scopeOf: (mid: string) => boolean; onDrill: (t: DrillTarget) => void; onPeople: (p: Record<string, CPerson>) => void; client: ClientF;
}) {
  const [period, setPeriod] = useUrlState<RPeriod>('p', enumParam<RPeriod>(R_PERIODS, 'day'));
  // Лениво (инцидент 01.12): тяжёлые источники считаются только по раскрытию блока; сервер держит кэш 10 мин.
  const [open, setOpen] = useState(false);
  const { data, isLoading, error } = useQuery<ResultsReport>({
    enabled: open,
    queryKey: ['rop-kanban-control-results', period, client],
    queryFn: async () => {
      const r = await fetch(`/api/rop-kanban/control/results?period=${period}${client === 'all' ? '' : `&${clientQs(client)}`}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return j as ResultsReport;
    },
    refetchInterval: open ? 600_000 : false,
    staleTime: 600_000,
    retry: false,
  });
  useEffect(() => { if (data) onPeople(data.people); }, [data, onPeople]);
  const ids = useMemo(() => (data ? Object.keys(data.people).filter(scopeOf) : []), [data, scopeOf]);
  const cellsFor = useMemo(() => {
    const out = {} as Record<RKey, (mid: string) => Record<string, Cell>>;
    for (const b of R_BLOCKS) {
      const m = byMgr(data?.[b.key] ?? []);
      const deals = b.key === 'big' || b.key === 'repeat';
      out[b.key] = (mid: string) => {
        const l = m.get(mid) ?? [];
        const cs: Record<string, Cell> = { all: itemCell(l, deals) };
        for (const o of Object.keys(b.outs)) cs[o] = itemCell(l.filter(x => x.outcome === o), deals);
        if (deals) cs.soldSum = itemCell(l.filter(x => x.outcome === 'sold'), true, true);
        return cs;
      };
    }
    return out;
  }, [data]);
  return (
    <Section title="Обучения и задачи" sub={data ? `${R_PERIOD_LABEL[period]}: ${ddmm(data.fromDate)}–${ddmm(data.toDate)}; по дате занятия / постановки` : 'Обучения, канбаны больших и повторных, тесты, задачи «Теория»/«Практика»'}>
      {!open ? (
        <button type="button" onClick={() => setOpen(true)}
          className="min-h-11 rounded-lg bg-[var(--color-bg)] px-4 text-sm text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]">
          Показать обучения и задачи
        </button>
      ) : (
        <>
          <div className="flex min-w-0 flex-wrap gap-2">
            <Seg tall options={[...R_PERIODS]} labels={R_PERIOD_LABEL} value={period} onChange={setPeriod} />
          </div>
          {client !== 'all' && (
            <p className="mt-2 text-xs text-[var(--color-text-muted)]">
              Фильтр {CLIENT_LABEL[client]} — только канбаны больших чеков и повторных; обучения, тесты и задачи тренера к сделкам не привязаны и показаны все.
            </p>
          )}
          {error && <p className="mt-2 text-sm text-[var(--color-negative)]">{(error as Error).message}</p>}
          {data?.warnings.map(w => <p key={w} className="mt-2 text-sm text-[var(--color-negative)]">{w}</p>)}
          {isLoading || !data ? <p className="mt-3 text-sm text-[var(--color-text-muted)]">Считаю…</p> : (
            <div className="mt-3 flex min-w-0 flex-col gap-4">
              {R_BLOCKS.map(b => (
                <div key={b.key} className="min-w-0">
                  <div className="mb-1 text-sm font-medium text-[var(--color-text)]">{b.title}</div>
                  <HierTable people={data.people} managerIds={ids} cols={b.cols} cells={cellsFor[b.key]}
                    onDrill={t => onDrill(b.key === 'big' || b.key === 'repeat' ? t : { ...t, cell: { items: t.cell.items } })} />
                </div>
              ))}
            </div>
          )}
        </>
      )}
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
