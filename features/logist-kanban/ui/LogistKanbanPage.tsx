'use client';
// «Канбан логиста» v2 — запросы менеджеров = задачи Битрикса из 29 проектов снабжения (LOGIST_REQUESTS_SPEC.md, «v2 (04.12)»).
// Битрикс — источник правды; данные — GET /api/logist-kanban/v2/board (контракт engine/tasks/contract.ts).
// С 17.12 — вид как «[MLT] Канбан логиста» в Битриксе: сверху плитки-метрики (MetricTiles), колонки запросов — статус ×
// тип («Новые (Есть цена дешевле)», «Новые (запрос снабженцу)», … «Завершены» за период), за ними «Свои задачи»,
// «Дебиторка», «Курьеры», «Коррекция» (engine/tasks/sections.ts). Вкладка «Сделки» — исход сделок (проданы / забракованы).
// Десктоп (lg+) — колонки фиксированной ширины в горизонтальной прокрутке (scroll-x), как в Битриксе.
// Видимость режет сервер (logistScope): логист — свои задачи, руководитель логистов — подчинённых и свои проекты.
// Фильтры — в URL (useBoardFilters), открытая задача — ?task=<id> (LogistTaskDrawer — та же карточка у менеджера),
// настройки — ?modal=settings (оргструктура + шаблоны, только canManage). Черновик 19.11 (своя сущность «запрос»,
// engine/requests) этим экраном больше не используется.
// Телефон/планшет (< lg): одна колонка за раз, переключатель — чипы с переносом строки (правило 12 — без ленты);
// пустые колонки «не запросов» в чипах не показываются, чтобы не раздувать переключатель.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { FileText, HelpCircle, RefreshCw, Search, Settings, X } from 'lucide-react';
import { enumParam, intParam, stringParam, useUrlModal, useUrlState } from '@/lib/hooks/useUrlState';
import {
  LOGIST_BOARD_COLUMNS, LOGIST_DEAL_COLUMNS,
  type LogistBoardColumnKey, type LogistBoardResponse, type LogistColumnData, type LogistDealOutcome, type LogistTask,
} from '../engine/tasks/contract';
import { LogistV2Error, V2, qk, v2Fetch } from './tasks/api';
import { ActiveChips, BTN_IDLE, FiltersButton, useBoardFilters } from './tasks/BoardFilters';
import { colHint, colShort, colTone, fmtDT, kindHint } from './tasks/format';
import { LogistTaskDrawer } from './tasks/LogistTaskDrawer';
import { MetricTiles } from './tasks/MetricTiles';
import { SettingsPanel } from './tasks/SettingsPanel';
import { ExtraCardView, TaskCardView } from './tasks/TaskCardView';
import { installLogistV2Mock } from './tasks/mock';

const VIEWS = ['board', 'deals'] as const;
type ColKey = LogistBoardColumnKey | LogistDealOutcome;
type Col = LogistColumnData<ColKey>;
const EXTRA_KEYS = new Set<string>(['own', 'debt', 'couriers', 'correction']);

export function LogistKanbanPage({ canManage = false, mock = false }: { canManage?: boolean; mock?: boolean }) {
  // Превью вёрстки без входа и БД (/bx/logist-kanban?mock=1 — только dev-сборка).
  if (mock && typeof window !== 'undefined') installLogistV2Mock();
  const [view, setView] = useUrlState('view', { ...enumParam(VIEWS, 'board'), mode: 'push' });
  const [taskId, setTaskId] = useUrlState('task', { ...intParam(0), mode: 'push' });
  const [colParam, setColParam] = useUrlState('col', stringParam(''));
  const settings = useUrlModal();
  const f = useBoardFilters();

  // Поиск: печатаем локально, в URL — с паузой (не дёргать API каждой буквой).
  const [qInput, setQInput] = useState(f.q);
  useEffect(() => { setQInput(f.q); }, [f.q]);
  useEffect(() => {
    const v = qInput.trim();
    if (v === f.q) return;
    const t = setTimeout(() => f.setQ(v), 400);
    return () => clearTimeout(t);
  }, [qInput]); // eslint-disable-line react-hooks/exhaustive-deps

  const qs = `view=${view}${f.queryString ? `&${f.queryString}` : ''}`;
  const { data, error, isLoading, isFetching, refetch } = useQuery<LogistBoardResponse, LogistV2Error>({
    queryKey: qk.board(qs),
    queryFn: () => v2Fetch<LogistBoardResponse>(`${V2}/board?${qs}`),
    placeholderData: prev => (prev?.view === view ? prev : undefined),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });

  const skeleton: Col[] = (view === 'board' ? LOGIST_BOARD_COLUMNS : LOGIST_DEAL_COLUMNS).map(c => ({ key: c.key, title: c.title, count: 0, tasks: [] }));
  const columns: Col[] = (data?.columns as Col[] | undefined) ?? skeleton;
  const activeCol = columns.find(c => c.key === colParam)?.key ?? columns[0]?.key;
  // Чипы на телефоне: пустые «не запросы» прячем (кроме выбранной).
  const chipCols = columns.filter(c => !EXTRA_KEYS.has(c.key) || c.count > 0 || c.key === activeCol);
  const wide = view === 'board';
  const v = data?.viewer;
  const hint = taskId ? findTask(columns, taskId) : null;
  const chip = (on: boolean) => `inline-flex min-h-11 min-w-0 items-center gap-1.5 rounded-2xl border px-3 py-1 text-left text-sm ${on ? 'border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent)]' : 'border-[var(--color-border)] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`;
  const tabCls = (on: boolean) => `inline-flex min-h-11 items-center gap-1 rounded-md px-3 text-sm ${on ? 'bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`;
  const who = !v ? null : v.all ? 'все логисты' : v.isLogistLead ? 'руководитель логистов — задачи подчинённых и ваших проектов' : v.isLogist ? 'ваши задачи' : 'ваши запросы';

  return (
    <div className="flex h-full min-w-0 flex-col overflow-y-auto overflow-x-hidden">
      <div className="flex min-w-0 shrink-0 flex-col gap-3 px-4 pt-4 sm:px-6 sm:pt-6">
        <header className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="text-xl font-semibold text-[var(--color-text)]">Канбан логиста</h1>
          {who && <span className="text-xs text-[var(--color-text-muted)]">{who}</span>}
          {data && (
            <span className="inline-flex items-center gap-1 text-xs text-[var(--color-text-muted)]" title="Открытые задачи читаются из Битрикса снимком раз в 2–3 минуты">
              {(isFetching || data.stale) && <RefreshCw size={11} className="animate-spin" aria-hidden />}
              данные Битрикса на {fmtDT(data.snapshotAt).split(', ').pop()}{data.stale ? ', обновляются…' : ''}
            </span>
          )}
        </header>

        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <div className="flex gap-1 rounded-lg border border-[var(--color-border)] p-0.5" role="tablist" aria-label="Вид">
            <button type="button" role="tab" aria-selected={view === 'board'} onClick={() => { setView('board'); setColParam(''); }} className={tabCls(view === 'board')}>Доска</button>
            <button type="button" role="tab" aria-selected={view === 'deals'} onClick={() => { setView('deals'); setColParam(''); }} className={tabCls(view === 'deals')}
              title="Исход сделок по запросам за период: проданы и забракованы">Сделки</button>
          </div>
          <label className="relative flex min-w-0 flex-1 basis-56 items-center sm:max-w-80">
            <Search size={15} className="pointer-events-none absolute left-3 text-[var(--color-text-muted)]" aria-hidden />
            <input value={qInput} onChange={e => setQInput(e.target.value)} placeholder="№ задачи или сделки, товар, заказчик"
              aria-label="Поиск по запросам" inputMode="search"
              className="min-h-11 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] pl-9 pr-9 text-base text-[var(--color-text)] outline-none focus:border-[var(--color-border-focus)] sm:text-sm" />
            {qInput && (
              <button type="button" onClick={() => { setQInput(''); f.setQ(''); }} aria-label="Очистить поиск"
                className="tap-target absolute right-2 rounded p-1 text-[var(--color-text-muted)] hover:text-[var(--color-text)]"><X size={14} /></button>
            )}
          </label>
          <FiltersButton s={f} options={data?.options} period={data ? { from: data.filters.from, to: data.filters.to } : null} />
          {f.anyActive && (
            <button type="button" onClick={() => { f.resetAll(); setQInput(''); }} className={BTN_IDLE}><X size={14} aria-hidden />Сбросить</button>
          )}
          <span className="flex flex-wrap gap-1.5 sm:ml-auto">
            {(v?.isLogist || v?.isLogistLead || canManage) && (
              <Link href="/logist-kanban/templates" className={BTN_IDLE} title="Шаблоны ответов: общие и ваши личные" aria-label="Шаблоны ответов">
                <FileText size={16} aria-hidden /> <span className="hidden min-[420px]:inline">Шаблоны</span>
              </Link>
            )}
            {canManage && (
              <button type="button" onClick={() => settings.open('settings')} className={BTN_IDLE} title="Оргструктура логистики и шаблоны ответов" aria-label="Настройки">
                <Settings size={16} aria-hidden /> <span className="hidden min-[420px]:inline">Настройки</span>
              </button>
            )}
            <Link href="/logist-kanban/guide" className={BTN_IDLE} title="Инструкция: как работать с канбаном логиста" aria-label="Как работать?">
              <HelpCircle size={16} aria-hidden /> <span className="hidden min-[420px]:inline">Как работать?</span>
            </Link>
          </span>
        </div>

        <ActiveChips s={f} options={data?.options} />

        <MetricTiles m={data?.metrics ?? null} from={data?.filters.from ?? null} to={data?.filters.to ?? null} />

        {error && (
          <div className="rounded-lg bg-[var(--color-bg-surface)] p-4 text-sm text-[var(--color-negative)]">
            {error.status === 403 ? 'Недостаточно прав для канбана логиста.' : error.message}
            {error.status !== 403 && <button type="button" onClick={() => refetch()} className="ml-2 min-h-11 underline">Повторить</button>}
          </div>
        )}
        {isLoading && !data && !error && (
          <div className="rounded-lg bg-[var(--color-bg-surface)] p-4 text-sm text-[var(--color-text-muted)]">Собираю доску из задач Битрикса…</div>
        )}

        {/* Телефон/планшет: какая колонка видна. */}
        <div className="grid min-w-0 grid-cols-2 gap-1.5 sm:flex sm:flex-wrap lg:hidden" role="tablist" aria-label="Колонка">
          {chipCols.map(col => (
            <button key={col.key} type="button" role="tab" aria-selected={activeCol === col.key} onClick={() => setColParam(col.key === columns[0].key ? '' : col.key)}
              className={chip(activeCol === col.key)} title={col.title}>
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: colTone(col.key) }} aria-hidden />
              <span className="flex min-w-0 flex-col leading-tight">
                <span className="truncate">{colShort(col.key, col.title).main}</span>
                {colShort(col.key, col.title).sub && <span className="truncate text-[11px] opacity-75">{colShort(col.key, col.title).sub}</span>}
              </span>
              <span className="ml-auto shrink-0 tabular-nums opacity-70 sm:ml-0">{col.count}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Доска: < lg — одна колонка (выбор чипами); lg+ — все колонки фиксированной ширины в горизонтальной прокрутке
          (12 колонок, как в Битриксе). Родитель — min-w-0 (правило 12), прокрутка — scroll-x. */}
      <div className={`min-w-0 flex-1 px-4 pb-6 pt-3 sm:px-6 ${wide ? 'scroll-x' : ''}`}>
        <div className={`flex min-w-0 flex-col gap-2.5 ${wide ? 'lg:w-max lg:flex-row lg:items-start' : 'lg:grid lg:grid-cols-2'}`}>
        {columns.map(col => (
          <section key={col.key} aria-label={col.title}
            className={`${activeCol === col.key ? 'flex' : 'hidden'} min-w-0 flex-col overflow-hidden rounded-xl bg-[var(--color-bg-surface)] lg:flex ${wide ? 'lg:w-64 lg:shrink-0' : ''}`}>
            <div className="flex min-w-0 items-start gap-2 border-t-[3px] px-3 pb-1.5 pt-2"
              style={{ borderTopColor: colTone(col.key), background: `color-mix(in srgb, ${colTone(col.key)} 16%, transparent)` }}>
              <h2 className="min-w-0 flex-1 text-[13px] font-semibold leading-snug text-[var(--color-text)]" title={kindHint(col.key)}>{col.title}</h2>
              <span className="shrink-0 text-xs font-medium tabular-nums text-[var(--color-text-secondary)]">({col.count})</span>
            </div>
            <div className="px-3 pt-1 text-[11px] text-[var(--color-text-muted)]">{colHint(col.key)}</div>
            <div className="flex min-w-0 flex-col gap-2 p-2">
              {col.tasks.map(t => (t.section === 'request'
                ? <TaskCardView key={t.id} task={t} onOpen={x => setTaskId(x.id)} />
                : <ExtraCardView key={t.id} task={t} onOpen={x => setTaskId(x.id)} />))}
              {data && col.tasks.length === 0 && <div className="px-1 py-3 text-center text-xs text-[var(--color-text-muted)]">пусто</div>}
              {col.count > col.tasks.length && (
                <div className="px-1 text-center text-xs text-[var(--color-text-muted)]">ещё {col.count - col.tasks.length} — уточните фильтр</div>
              )}
            </div>
          </section>
        ))}
        </div>
      </div>

      {taskId > 0 && (
        <LogistTaskDrawer key={taskId} taskId={taskId} hint={hint} logists={data?.options.logists ?? []} navSection="logist" onClose={() => setTaskId(0)} />
      )}
      {settings.isOpen('settings') && canManage && <SettingsPanel onClose={settings.close} />}
    </div>
  );
}

function findTask(cols: Col[], id: number): LogistTask | null {
  for (const c of cols) for (const t of c.tasks) if (t.id === id) return t;
  return null;
}
