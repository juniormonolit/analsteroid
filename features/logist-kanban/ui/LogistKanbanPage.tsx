'use client';
// «Канбан логиста» v2 — запросы менеджеров = задачи Битрикса из 29 проектов снабжения (LOGIST_REQUESTS_SPEC.md, «v2 (04.12)»).
// Битрикс — источник правды; данные — GET /api/logist-kanban/v2/board (контракт engine/tasks/contract.ts).
// С 17.12 — вид как «[MLT] Канбан логиста» в Битриксе: сверху плитки-метрики (MetricTiles), колонки запросов — статус ×
// тип («Новые (Есть цена дешевле)», «Новые (запрос снабженцу)», … «Завершены» за период), за ними «Свои задачи»,
// «Дебиторка», «Курьеры», «Коррекция» (engine/tasks/sections.ts). Вкладка «Сделки» — исход сделок (проданы / забракованы).
// Видимость режет сервер (logistScope): логист — свои задачи, руководитель логистов — подчинённых и свои проекты.
// Фильтры — в URL (useBoardFilters), открытая задача — ?task=<id> (LogistTaskDrawer — та же карточка у менеджера),
// настройки — ?modal=settings (оргструктура + шаблоны, только canManage). Черновик 19.11 (своя сущность «запрос»,
// engine/requests) этим экраном больше не используется.
// Раскладка (UX-аудит 19.12, раздел 1):
//  • md+ (планшет и шире) — горизонтальная доска: колонки тянутся по ширине (не уже 12rem, пустые — уже), у края —
//    градиент, когда есть что листать; высота колонок одинаковая, прокрутка карточек — внутри колонки;
//  • < md (телефон) — одна колонка за раз: по умолчанию первая НЕПУСТАЯ колонка запросов, переключатель — 4 статуса +
//    тип запроса + строка непустых «не запросов» (вместо 12 чипов), плитки свёрнуты в строку-сводку.
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { FileText, HelpCircle, Info, MoreHorizontal, RefreshCw, Search, Settings, X } from 'lucide-react';
import { Popover } from '@/components/ui/Popover';
import { enumParam, intParam, stringParam, useUrlModal, useUrlState } from '@/lib/hooks/useUrlState';
import {
  LOGIST_BOARD_COLUMNS, LOGIST_DEAL_COLUMNS,
  type LogistBoardColumnKey, type LogistBoardResponse, type LogistColumnData, type LogistDealOutcome, type LogistTask,
} from '../engine/tasks/contract';
import { LogistV2Error, V2, qk, v2Fetch } from './tasks/api';
import { ActiveChips, BTN_IDLE, FiltersButton, LogistPicker, periodShort, useBoardFilters } from './tasks/BoardFilters';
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
const KINDS = ['cheaper', 'supply'] as const;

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
  // Телефон: колонка из URL, иначе — первая непустая колонка запросов (аудит 1.1: не открывать «пусто»), иначе первая.
  const activeCol = columns.find(c => c.key === colParam)?.key
    ?? (columns.find(c => !EXTRA_KEYS.has(c.key) && c.count > 0) ?? columns[0])?.key;
  const wide = view === 'board';
  const v = data?.viewer;
  const hint = taskId ? findTask(columns, taskId) : null;
  const period = data ? { from: data.filters.from, to: data.filters.to } : null;
  const per = periodShort(period);
  const tabCls = (on: boolean) => `inline-flex min-h-11 items-center gap-1 rounded-md px-3 text-sm ${on ? 'bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`;
  const who = !v ? null : v.all ? 'все логисты' : v.isLogistLead ? 'руководитель логистов — задачи подчинённых и ваших проектов' : v.isLogist ? 'ваши задачи' : 'ваши запросы';
  const links = [
    ...(v?.isLogist || v?.isLogistLead || canManage ? [{ key: 'tpl', href: '/logist-kanban/templates', icon: FileText, label: 'Шаблоны', title: 'Шаблоны ответов: общие и ваши личные' }] : []),
    ...(canManage ? [{ key: 'set', onClick: () => settings.open('settings'), icon: Settings, label: 'Настройки', title: 'Оргструктура логистики и шаблоны ответов' }] : []),
    { key: 'guide', href: '/logist-kanban/guide', icon: HelpCircle, label: 'Как работать?', title: 'Инструкция: как работать с канбаном логиста' },
  ];

  // Горизонтальная доска (md+): градиент у края — только когда правда есть что листать (как ленты, правило 12).
  const boardRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState({ left: false, right: false });
  const updateFade = useCallback(() => {
    const el = boardRef.current;
    if (!el) return;
    const next = { left: el.scrollLeft > 2, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 };
    setFade(p => (p.left === next.left && p.right === next.right ? p : next));
  }, []);
  useEffect(() => {
    const el = boardRef.current;
    if (!el) return;
    updateFade();
    el.addEventListener('scroll', updateFade, { passive: true });
    const ro = new ResizeObserver(updateFade);
    ro.observe(el);
    if (innerRef.current) ro.observe(innerRef.current);
    return () => { el.removeEventListener('scroll', updateFade); ro.disconnect(); };
  }, [updateFade, wide]);

  return (
    <div className="flex h-full min-w-0 flex-col overflow-y-auto overflow-x-hidden">
      <div className="flex min-w-0 shrink-0 flex-col gap-3 px-4 pt-4 sm:px-6 sm:pt-6">
        <header className="flex min-w-0 items-start gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="text-xl font-semibold text-[var(--color-text)]">Канбан логиста</h1>
            {who && <span className="text-xs text-[var(--color-text-muted)]">{who}</span>}
            {data && (
              <span className="inline-flex items-center gap-1 text-xs text-[var(--color-text-muted)]" title="Открытые задачи читаются из Битрикса снимком раз в 2–3 минуты">
                {(isFetching || data.stale) && <RefreshCw size={11} className="animate-spin" aria-hidden />}
                данные Битрикса на {fmtDT(data.snapshotAt).split(', ').pop()}{data.stale ? ', обновляются…' : ''}
              </span>
            )}
          </div>
          {/* Телефон: шаблоны / настройки / инструкция — меню с подписями, а не три иконки без слов (аудит, P3). */}
          <MoreMenu links={links} className="sm:hidden" />
        </header>

        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <div className="order-1 flex gap-1 rounded-lg border border-[var(--color-border)] p-0.5 sm:order-none" role="group" aria-label="Вид">
            <button type="button" aria-pressed={view === 'board'} onClick={() => { setView('board'); setColParam(''); }} className={tabCls(view === 'board')}>Доска</button>
            <button type="button" aria-pressed={view === 'deals'} onClick={() => { setView('deals'); setColParam(''); }} className={tabCls(view === 'deals')}
              title="Исход сделок по запросам за период: проданы и забракованы">Сделки</button>
          </div>
          <label className="relative order-3 flex min-w-0 flex-1 basis-40 items-center sm:order-none sm:basis-56 sm:max-w-80">
            <Search size={15} className="pointer-events-none absolute left-3 text-[var(--color-text-muted)]" aria-hidden />
            <input value={qInput} onChange={e => setQInput(e.target.value)} placeholder="Заказчик, товар, телефон…"
              title="Ищет везде: заказчик, товар и группа, менеджер, РОП, логист, № задачи или сделки, адрес, телефон, текст запроса, цена"
              aria-label="Поиск по запросам: заказчик, товар, люди, № задачи или сделки, адрес, телефон, текст, цена" inputMode="search"
              className="min-h-11 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] pl-9 pr-9 text-base text-[var(--color-text)] outline-none focus:border-[var(--color-border-focus)] sm:text-sm" />
            {qInput && (
              <button type="button" onClick={() => { setQInput(''); f.setQ(''); }} aria-label="Очистить поиск"
                className="tap-target absolute right-2 rounded p-1 text-[var(--color-text-muted)] hover:text-[var(--color-text)]"><X size={14} /></button>
            )}
          </label>
          <LogistPicker s={f} options={data?.options} className="order-3 w-[calc(50%-3px)] min-w-0 sm:order-none sm:w-56" />
          <span className="order-2 sm:order-none"><FiltersButton s={f} options={data?.options} period={period} /></span>
          {f.anyActive && (
            <button type="button" onClick={() => { f.resetAll(); setQInput(''); }} className={`${BTN_IDLE} order-2 sm:order-none`}><X size={14} aria-hidden />Сбросить</button>
          )}
          <span className="hidden flex-wrap gap-1.5 sm:ml-auto sm:flex">
            {links.map(l => {
              const Icon = l.icon;
              const body = <><Icon size={16} aria-hidden /> <span>{l.label}</span></>;
              return l.href
                ? <Link key={l.key} href={l.href} className={BTN_IDLE} title={l.title}>{body}</Link>
                : <button key={l.key} type="button" onClick={l.onClick} className={BTN_IDLE} title={l.title}>{body}</button>;
            })}
          </span>
        </div>

        <ActiveChips s={f} options={data?.options} />

        <MetricTiles m={data?.metrics ?? null} from={data?.filters.from ?? null} to={data?.filters.to ?? null} />

        {error && (
          <div role="alert" className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-[var(--color-negative)] bg-[var(--color-bg-surface)] px-4 py-3 text-sm">
            <span className="min-w-0 flex-1 break-words text-[var(--color-negative)]">{error.status === 403 ? 'Недостаточно прав для канбана логиста.' : `Не удалось загрузить доску: ${error.message}`}</span>
            {error.status !== 403 && <button type="button" onClick={() => refetch()} className={BTN_IDLE}><RefreshCw size={14} aria-hidden />Повторить</button>}
          </div>
        )}
        {isLoading && !data && !error && (
          <div className="rounded-lg bg-[var(--color-bg-surface)] p-4 text-sm text-[var(--color-text-muted)]">Собираю доску из задач Битрикса…</div>
        )}

        {/* Телефон: какая колонка видна. */}
        <PhoneColumnPicker columns={columns} active={activeCol} board={wide} onPick={setColParam} />
      </div>

      {/* Поиск ничего не нашёл (17.12) — говорим прямо и даём сбросить, а не показываем пустые колонки молча. */}
      {data && f.q && columns.every(c => c.count === 0) && (
        <div role="status" className="mx-4 mt-3 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-4 py-3 text-sm sm:mx-6">
          <span className="min-w-0 break-words">Ничего не нашлось по «{f.q}»{f.panelActive > 0 || f.logist.length > 0 ? ' с выбранными фильтрами' : ''}. <span className="text-[var(--color-text-muted)]">Завершённые ищутся за выбранный период.</span></span>
          <button type="button" onClick={() => { setQInput(''); f.setQ(''); }} className={BTN_IDLE}><X size={14} aria-hidden />Сбросить поиск</button>
          {(f.panelActive > 0 || f.logist.length > 0) && <button type="button" onClick={() => { f.resetAll(); setQInput(''); }} className={BTN_IDLE}>Сбросить всё</button>}
        </div>
      )}

      {/* Доска (порядок 17.12, правка владельца «зафиксируй названия, одинаковая высота»):
          • md+ — колонки в горизонтальной прокрутке: тянутся по ширине экрана (flex 1 0 13rem, пустые — 8.5rem), доска
            занимает всю оставшуюся высоту (не меньше 420 px), каждая колонка — на всю высоту и прокручивается ВНУТРИ,
            шапка стоит на месте; у краёв — градиент, если есть что листать;
          • < md — одна колонка (выбор — PhoneColumnPicker), прокручивается страница, шапка колонки липнет к верху (sticky).
          Шапка — одной высоты у всех: строка названия + строка подписи, без переносов; нажатие — что значит колонка.
          Горизонтальная прокрутка только с md: на телефоне overflow-x сломал бы sticky. */}
      <div className="relative flex min-w-0 flex-1 flex-col md:min-h-[420px]">
        <div ref={boardRef} className={`flex min-w-0 flex-1 flex-col px-4 pb-4 pt-3 sm:px-6 md:min-h-0 ${wide ? 'md:overflow-x-auto md:overscroll-x-contain' : ''}`}>
          <div ref={innerRef} className={`flex min-w-0 flex-col gap-2.5 md:min-h-0 md:flex-1 ${wide ? 'md:flex-row' : 'md:grid md:grid-cols-2'}`}>
            {columns.map(col => {
              const head = colShort(col.key, col.title);
              const sub = head.sub ?? colHint(col.key);
              const tone = colTone(col.key);
              const narrow = wide && !!data && col.count === 0;
              const dated = col.key.startsWith('control:') || col.key.startsWith('done:') || !wide;
              return (
                <section key={col.key} id={`logist-col-${col.key}`} aria-label={col.title}
                  className={`${activeCol === col.key ? 'flex' : 'hidden'} min-w-0 flex-col rounded-xl bg-[var(--color-bg-surface)] md:flex md:min-h-0 ${wide ? (narrow ? 'md:flex-[0_0_8.5rem]' : 'md:flex-[1_0_13rem]') : ''}`}>
                  <div className="sticky top-0 z-10 min-w-0 shrink-0 rounded-t-xl border-t-[3px] md:static"
                    style={{ borderTopColor: tone, background: `color-mix(in srgb, ${tone} 16%, var(--color-bg-surface))` }}>
                    <h2 className="sr-only">{col.title}</h2>
                    <Popover align="start" className="w-72 max-w-[calc(100vw-16px)] p-3 text-[12.5px] leading-snug text-[var(--color-text)]"
                      trigger={(
                        <button type="button" className="flex h-14 w-full min-w-0 flex-col justify-center rounded-t-xl px-3 text-left" aria-label={`${col.title}: ${col.count}. Что это за колонка`}>
                          <span className="flex w-full min-w-0 items-baseline gap-2">
                            <span className="min-w-0 flex-1 truncate text-[14px] font-semibold leading-tight text-[var(--color-text)]">{head.main}</span>
                            <span className="shrink-0 text-xs font-medium tabular-nums text-[var(--color-text-secondary)]">{col.count}</span>
                          </span>
                          <span className="flex w-full min-w-0 items-center gap-1 text-[11.5px] leading-tight text-[var(--color-text-secondary)]">
                            <span className="min-w-0 truncate">{sub}</span>
                            <Info size={11} className="shrink-0 opacity-50" aria-hidden />
                          </span>
                        </button>
                      )}>
                      <b className="mb-1 block font-semibold">{col.title}</b>
                      {[kindHint(col.key), colHint(col.key)].filter(Boolean).map((x, i) => <span key={i} className="block">{x}.</span>)}
                      {dated && per && <span className="mt-1.5 block text-[11.5px] text-[var(--color-text-muted)]">Период: {per} — меняется в «Фильтрах».</span>}
                    </Popover>
                  </div>
                  <div className="flex min-w-0 flex-col gap-2 p-2 md:min-h-0 md:flex-1 md:overflow-y-auto md:overscroll-contain">
                    {col.tasks.map(t => (t.section === 'request'
                      ? <TaskCardView key={t.id} task={t} onOpen={x => setTaskId(x.id)} />
                      : <ExtraCardView key={t.id} task={t} onOpen={x => setTaskId(x.id)} />))}
                    {data && col.tasks.length === 0 && <div className="px-1 py-3 text-center text-xs text-[var(--color-text-muted)]">Пусто</div>}
                    {col.count > col.tasks.length && (
                      <div className="px-1 text-center text-xs text-[var(--color-text-muted)]">ещё {col.count - col.tasks.length} — уточните фильтр</div>
                    )}
                  </div>
                </section>
              );
            })}
            {/* Отступ справа после последней колонки (у переполненного flex-ряда паддинг прокрутки не работает). */}
            {wide && <div className="hidden w-1 shrink-0 md:block" aria-hidden />}
          </div>
        </div>
        {wide && fade.left && (
          <div className="pointer-events-none absolute bottom-4 left-0 top-3 hidden w-8 md:block" aria-hidden
            style={{ background: 'linear-gradient(to right, var(--color-bg), transparent)' }} />
        )}
        {wide && fade.right && (
          <div className="pointer-events-none absolute bottom-4 right-0 top-3 hidden w-10 md:block" aria-hidden
            style={{ background: 'linear-gradient(to left, var(--color-bg), transparent)' }} />
        )}
      </div>

      {taskId > 0 && (
        <LogistTaskDrawer key={taskId} taskId={taskId} hint={hint} logists={data?.options.logists ?? []} navSection="logist" onClose={() => setTaskId(0)} />
      )}
      {settings.isOpen('settings') && canManage && <SettingsPanel onClose={settings.close} />}
    </div>
  );
}

/** Переключатель колонки на телефоне (< md). Доска: 4 статуса (счётчик — оба типа вместе) + тип запроса выбранного
 *  статуса + строка непустых «не запросов» — три ряда вместо шести (аудит 1.1). Вкладка «Сделки» — два чипа. */
function PhoneColumnPicker({ columns, active, board, onPick }: { columns: Col[]; active: string | undefined; board: boolean; onPick: (key: string) => void }) {
  const cell = (on: boolean, layout = 'items-center gap-1.5 px-2 text-[13px]') => `flex min-h-11 min-w-0 ${layout} rounded-xl border text-left leading-tight ${on ? 'border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent)]' : 'border-[var(--color-border)] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`;
  const dot = (key: string) => <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: colTone(key as ColKey) }} aria-hidden />;
  const byKey = new Map(columns.map(c => [c.key as string, c]));

  if (!board) {
    return (
      <div className="grid min-w-0 grid-cols-2 gap-1.5 md:hidden" role="group" aria-label="Колонка">
        {columns.map(c => (
          <button key={c.key} type="button" aria-pressed={active === c.key} aria-controls={`logist-col-${c.key}`} onClick={() => onPick(c.key)} className={cell(active === c.key)}>
            {dot(c.key)}<span className="min-w-0 flex-1 truncate">{c.title}</span><span className="shrink-0 tabular-nums opacity-70">{c.count}</span>
          </button>
        ))}
      </div>
    );
  }

  const [aSt, aKind] = (active ?? '').split(':') as [string, (typeof KINDS)[number] | undefined];
  const statuses = [...new Set(columns.filter(c => c.key.includes(':')).map(c => c.key.split(':')[0]))];
  const count = (key: string) => byKey.get(key)?.count ?? 0;
  const pickStatus = (st: string) => {
    // Тип оставляем прежним, но если в нём пусто, а в другом есть карточки — показываем непустой.
    const keep = aKind ?? 'cheaper';
    const other = keep === 'cheaper' ? 'supply' : 'cheaper';
    onPick(`${st}:${count(`${st}:${keep}`) === 0 && count(`${st}:${other}`) > 0 ? other : keep}`);
  };
  const extras = columns.filter(c => !c.key.includes(':') && (c.count > 0 || c.key === active));

  return (
    <div className="flex min-w-0 flex-col gap-1.5 md:hidden" role="group" aria-label="Колонка">
      <div className="flex min-w-0 gap-1">
        {statuses.map(st => {
          const on = aSt === st && !!aKind;
          const k = `${st}:${KINDS[0]}`;
          return (
            <button key={st} type="button" aria-pressed={on} onClick={() => pickStatus(st)}
              className={`${cell(on, 'flex-col items-start justify-center px-1.5 py-1')} flex-auto`}>
              <span className="w-full min-w-0 truncate text-[12px]">{colShort(k as ColKey, byKey.get(k)?.title ?? st).main}</span>
              <span className="flex items-center gap-1 text-[12px] tabular-nums">{dot(k)}<span className="opacity-75">{KINDS.reduce((n, kind) => n + count(`${st}:${kind}`), 0)}</span></span>
            </button>
          );
        })}
      </div>
      {aKind && (
        <div className="grid min-w-0 grid-cols-2 gap-1" role="group" aria-label="Тип запроса">
          {KINDS.map(kind => {
            const key = `${aSt}:${kind}`;
            const c = byKey.get(key);
            if (!c) return null;
            return (
              <button key={kind} type="button" aria-pressed={active === key} aria-controls={`logist-col-${key}`} onClick={() => onPick(key)} className={cell(active === key)}>
                <span className="min-w-0 flex-1 truncate">{colShort(c.key, c.title).sub}</span>
                <span className="shrink-0 tabular-nums opacity-70">{c.count}</span>
              </button>
            );
          })}
        </div>
      )}
      {extras.length > 0 && (
        <div className="flex min-w-0 flex-wrap gap-1">
          {extras.map(c => (
            <button key={c.key} type="button" aria-pressed={active === c.key} aria-controls={`logist-col-${c.key}`} onClick={() => onPick(c.key)} className={`${cell(active === c.key, 'items-center gap-1.5 px-2 text-[12.5px]')} flex-auto`}>
              <span className="min-w-0 truncate">{c.title}</span><span className="shrink-0 tabular-nums opacity-70">{c.count}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

type MenuLink = { key: string; href?: string; onClick?: () => void; icon: typeof FileText; label: string; title: string };

/** Меню «⋯» на телефоне: пункты с подписями (Popover — Radix прижимает панель к краю экрана). */
function MoreMenu({ links, className = '' }: { links: MenuLink[]; className?: string }) {
  const [open, setOpen] = useState(false);
  const item = 'flex min-h-11 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]';
  return (
    <span className={className}>
      <Popover open={open} onOpenChange={setOpen} align="end" className="w-56 max-w-[calc(100vw-16px)] p-1"
        trigger={<button type="button" className={`${BTN_IDLE} px-2.5`} aria-label="Ещё: шаблоны, настройки, инструкция"><MoreHorizontal size={18} aria-hidden /></button>}>
        <div className="flex flex-col">
          {links.map(l => {
            const Icon = l.icon;
            const body = <><Icon size={16} className="shrink-0 text-[var(--color-text-secondary)]" aria-hidden /><span>{l.label}</span></>;
            return l.href
              ? <Link key={l.key} href={l.href} className={item} onClick={() => setOpen(false)}>{body}</Link>
              : <button key={l.key} type="button" className={item} onClick={() => { setOpen(false); l.onClick?.(); }}>{body}</button>;
          })}
        </div>
      </Popover>
    </span>
  );
}

function findTask(cols: Col[], id: number): LogistTask | null {
  for (const c of cols) for (const t of c.tasks) if (t.id === id) return t;
  return null;
}
