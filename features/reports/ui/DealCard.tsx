'use client';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { X, ExternalLink, ArrowDownLeft, ArrowUpRight, Mic, AlertTriangle, MapPin } from 'lucide-react';
import { format } from 'date-fns';
import { ru } from 'date-fns/locale';
import { useSlideClose } from '@/lib/hooks/useSlideClose';
import { useEscapeClose } from '@/lib/hooks/useEscapeClose';
import { PanelCloseTab } from '@/components/ui/PanelCloseTab';
import { SlideBackdrop } from '@/components/ui/SlideBackdrop';
import { branchLabel } from '@/lib/org/branchLabel';
import dynamic from 'next/dynamic';
import { LogistRequestButton } from '@/features/logist-kanban/form/LogistRequestForm';

// Карточка заказчика — динамически: карточки ссылаются друг на друга (сделка →
// заказчик → сделка, задача 17.08), статический импорт в обе стороны — цикл модулей.
const CustomerCardLoader = dynamic(
  () => import('@/features/customers/ui/CustomerCardLoader').then(m => m.CustomerCardLoader),
  { ssr: false },
);

interface Product {
  name: string; type?: string; price: number; quantity: number; sum: number;
  product_id?: number; head_group_id?: number; head_group_name?: string;
}

interface DealFull {
  deal_id: number; deal_name: string; amount: string | number; is_reserved: boolean | null;
  created_at: string | null; updated_at: string | null; reserved_at: string | null;
  confirmed_at: string | null; sold_at: string | null; delivered_at: string | null;
  lost_at: string | null; expected_close_date: string | null;
  manager_id: string | null; lead_id: number | null; contact_id: number | null; company_id: number | null;
  source_id: string | null; products: Product[] | null;
  product_group_id: number | null; product_group_name: string | null;
  head_group_id: number | null; head_group_name: string | null;
  stage_name: string | null; stage_event_type: string | null; funnel_name: string | null; funnel_is_repeat: boolean | null;
}
// LTV карточки сделки (задача 1561, владелец приложения Серёга): А — «LTV клиента»
// (вся история продаж клиента), Б — «LTV от этой сделки» (эта продажа + все
// последующие). null — у сделки нет contact_id (блок скрывается, не ошибка).
interface LtvInfo { customerLtv: number; dealLtv: number }
interface ManagerInfo { name: string; login: string | null; branch: string; department: string | null }
// Полная история переходов по стадиям (sa.deal_events; ведётся с 2026-04-03).
interface StageHistoryItem {
  eventAt: string;
  stageId: string;
  stageName: string;
  eventType: string | null;
  managerName: string | null;
}
interface SourceInfo {
  name: string; category: string; contact_type: string | null; branch: string | null;
  platform: string | null; brand: string | null; ad_channel: string | null; channel_group: string | null;
}

// Таб «Звонки» (задача КОЛСТАТ, п.B, 10.07) — список звонков сделки, va.calls.
interface DealCall {
  id: string;
  calledAt: string;
  direction: 'inbound' | 'outbound';
  result: 'completed' | 'missed' | 'voicemail' | 'operator_error';
  durationSeconds: number | null;
  managerId: string | null;
  managerName: string | null;
  hasRecording: boolean;
}

const CALL_RESULT_LABEL: Record<DealCall['result'], string> = {
  completed: 'Разговор',
  missed: 'Недозвон',
  voicemail: 'Автоответчик',
  operator_error: 'Ошибка оператора',
};
// Бейдж результата — зелёный (успех) / красный (недозвон, отказ) / серый (автоответчик,
// нейтрально — звонок формально состоялся, просто без живого собеседника).
const CALL_RESULT_CLASS: Record<DealCall['result'], string> = {
  completed: 'bg-[color-mix(in_srgb,var(--color-positive,#2f9e44)_12%,var(--color-mix-base,white))] text-[var(--color-positive,#2f9e44)]',
  missed: 'bg-[color-mix(in_srgb,var(--color-negative,#e03131)_12%,var(--color-mix-base,white))] text-[var(--color-negative,#e03131)]',
  operator_error: 'bg-[color-mix(in_srgb,var(--color-negative,#e03131)_12%,var(--color-mix-base,white))] text-[var(--color-negative,#e03131)]',
  voicemail: 'bg-[var(--color-bg)] text-[var(--color-text-muted)]',
};

function fmtDuration(sec: number | null): string {
  if (sec === null || sec === undefined) return '—';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
function fmtDateTimeMsk(iso: string): string {
  // called_at приходит как timestamptz (UTC) из PG-драйвера в виде Date-строки;
  // toLocaleString с явной МСК-таймзоной — тот же приём, что и остальные
  // МСК-отображения в приложении (владелец всегда смотрит время в МСК).
  return new Date(iso).toLocaleString('ru-RU', {
    timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

function fmtMoney(v: number | string | null | undefined) {
  const n = Number(v);
  if (v === null || v === undefined || isNaN(n)) return '—';
  return n.toLocaleString('ru-RU', { maximumFractionDigits: 0 }) + ' ₽';
}
function fmtDate(s: string | null | undefined, withYear = true) {
  if (!s) return null;
  return format(new Date(s), withYear ? 'd MMM yyyy' : 'd MMM', { locale: ru });
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider mb-2">{title}</div>
      {children}
    </div>
  );
}

function Row({ label, value, strong, title }: { label: string; value: React.ReactNode; strong?: boolean; title?: string }) {
  if (value === null || value === undefined || value === '—') return null;
  return (
    <div className="flex items-baseline justify-between gap-4 py-1">
      {/* title — нативный тултип с расшифровкой формулы, тот же паттерн, что и
          title={p.name}/compactTooltip(...) в остальной карточке/ReportTable
          (в проекте нет реально используемого Radix Tooltip, только native title). */}
      <span className="text-sm text-[var(--color-text-muted)] shrink-0" title={title}>{label}</span>
      <span className={`text-sm text-right text-[var(--color-text)] ${strong ? 'font-semibold' : ''}`}>{value}</span>
    </div>
  );
}

// Этапы жизни сделки в хронологии — заполненные подсвечены
const STAGES: { key: keyof DealFull; label: string }[] = [
  { key: 'created_at',   label: 'Создана' },
  { key: 'reserved_at',  label: 'Бронь' },
  { key: 'confirmed_at', label: 'Подтверждена' },
  { key: 'sold_at',      label: 'Продана' },
  { key: 'delivered_at', label: 'Отгружена' },
  { key: 'lost_at',      label: 'Проиграна' },
];

// Табы карточки (правка собрания 09.07/2, п.1) — «как в Битриксе»: раньше вся
// карточка была одной вертикальной простынёй, при большом числе товарных позиций
// превращавшейся в бесконечный скролл. Теперь «Основное» (хронология + товарные
// группы + менеджер + источник + служебное, 2 колонки без вертикального скролла
// панели), «Товары» (список позиций + итого) и «Звонки» (задача КОЛСТАТ, 10.07 —
// история звонков сделки, va.calls, грузится лениво только при открытии таба).
interface DealActivity {
  activityId: string;
  type: string;
  typeLabel: string;
  isTask: boolean;
  name: string | null;
  dateCreate: string | null;
  dateEnd: string | null;
  responsibleId: string | null;
  responsibleName: string | null;
  overdue: boolean;
  taskUrl: string | null;
}

type DealCardTab = 'main' | 'products' | 'calls' | 'activities';

/** Рендер в <body>: панель не должна зависеть от transform/backdrop-filter предка
 *  (Radix Dialog.Content), иначе fixed-позиционирование считается от окна модала. */
function usePortalToBody(): (node: React.ReactNode) => React.ReactNode {
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  return node => (mounted && typeof document !== 'undefined' ? createPortal(node, document.body) : null);
}

export function DealCard({ dealId, onClose, stackZ }: {
  dealId: number; onClose: () => void;
  /** Слой наложения поверх других панелей: из карточки клиента, открытой поверх
   *  сделки (z-80), вложенная сделка должна лечь ещё выше. */
  stackZ?: number;
}) {
  const portal = usePortalToBody();
  const { data, isLoading } = useQuery({
    queryKey: ['deal-card', dealId],
    queryFn: () => fetch(`/api/reports/deal?id=${dealId}`).then(r => r.json()) as Promise<{ deal: DealFull; manager: ManagerInfo | null; source: SourceInfo | null; callsCount: number; activitiesCount: number; ltv: LtvInfo | null; stageHistory: StageHistoryItem[] }>,
    staleTime: 60_000,
  });
  const deal = data?.deal;
  const products = deal?.products ?? [];
  const productsTotal = products.reduce((s, p) => s + (Number(p.sum) || 0), 0);
  // Задача #2367: раньше красный бейдж стадии красился по факту наличия lost_at
  // (навсегда, даже после реактивации сделки). Теперь — по ТЕКУЩЕЙ стадии сделки
  // (event_type='lost'), тем же правилом, что и dealStage() в DrilldownDrawer.tsx.
  // Если стадия не резолвилась (стадия/JOIN пуст) — не lost (нейтрально), а не
  // фолбэк на lost_at — иначе воспроизвели бы тот же баг «шрама».
  const isLostDeal = deal?.stage_event_type === 'lost';
  const { closing, requestClose } = useSlideClose(onClose);
  useEscapeClose(requestClose);
  const [tab, setTab] = useState<DealCardTab>('main');
  // Карточка заказчика поверх карточки сделки (задача 17.08). Сырые id — правильный
  // ключ (c/k/x) и менеджера-владельца считает /api/customers/resolve: слать ключ и
  // менеджера отсюда нельзя (живой баг «не найден в списке» — юр-ключи и владелец
  // по последней сделке, см. CustomerCardLoader).
  const [openCustomer, setOpenCustomer] = useState<{ contactId?: number; companyId?: number } | null>(null);

  // Список звонков — лениво, только когда таб «Звонки» реально открыт (enabled),
  // чтобы не бить va.calls на каждое открытие карточки (счётчик N в лейбле таба
  // приходит дёшево вместе с основным запросом, см. /api/reports/deal callsCount).
  const { data: callsData, isLoading: callsLoading } = useQuery({
    queryKey: ['deal-card-calls', dealId],
    queryFn: () => fetch(`/api/reports/deal/calls?id=${dealId}`).then(r => r.json()) as Promise<{ calls: DealCall[] }>,
    enabled: tab === 'calls',
    staleTime: 60_000,
  });
  const calls = callsData?.calls ?? [];
  const callsCount = data?.callsCount ?? 0;

  // Дела и задачи — так же лениво, как звонки: список ходит в Битрикс за id
  // задач (см. /api/reports/deal/activities), на каждое открытие карточки это
  // ни к чему. Цифра на табе приходит с основным запросом.
  const { data: actData, isLoading: actLoading } = useQuery({
    queryKey: ['deal-card-activities', dealId],
    queryFn: () => fetch(`/api/reports/deal/activities?id=${dealId}`).then(r => r.json()) as Promise<{ activities: DealActivity[] }>,
    enabled: tab === 'activities',
    staleTime: 60_000,
  });

  // Адрес объекта (задача владельца 21.09: «Давай быстро запрашивать при заходе
  // в карточку сделки… чтобы было видно по его объектам»). Отдельным лёгким
  // запросом: адреса нет в sa-БД, он живёт в Битриксе (UF_ADDRESS_COORDS) и
  // кэшируется в deal_addresses — первый показ дозаполняет кэш.
  const { data: addrData } = useQuery({
    queryKey: ['deal-address', dealId],
    queryFn: () => fetch(`/api/deals/addresses?ids=${dealId}`).then(r => r.json()) as Promise<{
      addresses: Record<string, { address: string | null; lat: number | null; lon: number | null; pickup?: boolean }>
    }>,
    staleTime: 5 * 60_000,
  });
  const addr = addrData?.addresses?.[String(dealId)] ?? null;
  const activities = useMemo(() => actData?.activities ?? [], [actData]);
  const activitiesCount = data?.activitiesCount ?? 0;
  // Фильтр по типу: владелец просил «сортировать по типу», а типов в снимке
  // всего 6–8 и у одной сделки обычно 1–3 — выбор типа полезнее сортировки,
  // которая на трёх строках ничего не даёт и ломает хронологию.
  const [actType, setActType] = useState<string>('');
  const actTypes = useMemo(() => {
    const m = new Map<string, { label: string; n: number }>();
    for (const a of activities) {
      const cur = m.get(a.type);
      m.set(a.type, { label: a.typeLabel, n: (cur?.n ?? 0) + 1 });
    }
    return [...m.entries()].sort((x, y) => y[1].n - x[1].n);
  }, [activities]);
  const shownActivities = useMemo(
    () => (actType ? activities.filter(a => a.type === actType) : activities),
    [activities, actType],
  );

  // Хронология — только заполненные этапы (+ ожидаемое закрытие, если сделка ещё
  // открыта), в порядке жизненного цикла. Собираем один раз здесь, чтобы вертикальная
  // соединительная линия между точками (макет deal-card-redesign-mock.html) знала,
  // какой пункт последний, не считая null-этапы.
  const timelineItems: { key: string; label: string; date: string; isLost?: boolean; future?: boolean }[] = [];
  if (deal) {
    for (const s of STAGES) {
      const v = deal[s.key] as string | null;
      if (!v) continue;
      timelineItems.push({ key: s.key, label: s.label, date: fmtDate(v)!, isLost: s.key === 'lost_at' });
    }
    if (deal.expected_close_date && !deal.sold_at && !deal.lost_at) {
      timelineItems.push({ key: 'expected_close_date', label: 'Ожид. закрытие', date: fmtDate(deal.expected_close_date)!, future: true });
    }
  }

  // ПОРТАЛ В <body> (правка владельца 10.09: карточка сделки, открытая из модала
  // «Матрицы переходов», сжималась в его коробку). Панель позиционируется fixed, но
  // у Radix Dialog.Content стоят transform (центрирование на десктопе) и
  // backdrop-filter — оба делают его containing block для position:fixed потомков,
  // и «на весь экран» превращалось в «внутри окна». Портал уносит панель из-под
  // трансформированного предка — во всех местах (дрилл отчёта, разбор метрики,
  // карточка заказчика) она снова во весь экран.
  return portal(
    <div style={stackZ ? { position: 'relative', zIndex: stackZ } : undefined}>
      {/* Затемнение: клик мимо карточки закрывает её. z-[65] — выше z-50 дрилл-дауна
          (карточка может открываться поверх него), ниже z-[70] самой карточки. */}
      <SlideBackdrop closing={closing} onClick={requestClose} className="z-[65]" />
      {/* Ширина ~70vw (п.1 правок 09.07/2, было 48vw) — при большом числе товарных
          позиций панели банально не хватало места по горизонтали для двух колонок
          «Основного» без сжатия текста. */}
      <div className={`fixed inset-y-0 right-0 z-[70] w-full sm:w-[70vw] sm:min-w-[860px] sm:max-w-[1400px] bg-[var(--color-bg-surface)] shadow-2xl border-l border-[var(--color-border)] flex flex-col ${closing ? 'slide-panel-out-right' : 'slide-panel-in-right'}`}>
        <PanelCloseTab onClick={requestClose} />
        {/* Header — на всю ширину панели */}
        <div className="shrink-0 border-b border-[var(--color-border)]">
          <div className="flex items-start justify-between gap-3 px-6 sm:px-9 pt-5 sm:pt-6 pb-4 sm:pb-5">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-xs text-[var(--color-text-muted)]">
                <span>Сделка #{dealId}</span>
                {deal?.funnel_name && (
                  <span className="px-1.5 py-0.5 rounded bg-[var(--color-bg)] border border-[var(--color-border)]">
                    {deal.funnel_name}{deal.funnel_is_repeat ? ' · повторная' : ''}
                  </span>
                )}
              </div>
              {deal && (
                <a
                  href={`https://td.monolit-crm.ru/crm/deal/details/${deal.deal_id}/`}
                  target="_blank" rel="noopener noreferrer"
                  className="font-semibold text-base leading-snug text-[var(--color-text)] hover:text-[var(--color-accent)] hover:underline inline-flex items-start gap-1.5 mt-1.5"
                >
                  <span>{deal.deal_name || 'Без названия'}</span>
                  <ExternalLink size={14} className="shrink-0 mt-1 opacity-60" />
                </a>
              )}
              {deal && (
                <div className="flex flex-wrap items-baseline gap-3 mt-2">
                  <span className="text-2xl font-bold tabular-nums text-[var(--color-text)]">{fmtMoney(deal.amount)}</span>
                  {deal.stage_name && (
                    <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${isLostDeal
                      ? 'bg-[color-mix(in_srgb,var(--color-negative,#e03131)_12%,var(--color-mix-base,white))] text-[var(--color-negative,#e03131)]'
                      : 'bg-[color-mix(in_srgb,var(--color-accent)_12%,var(--color-mix-base,white))] text-[var(--color-accent)]'}`}>
                      {deal.stage_name}
                    </span>
                  )}
                  {/* S2 канбана запросов логистам: форма поверх панели (z-[75]) */}
                  <LogistRequestButton dealId={deal.deal_id} overPanel />
                </div>
              )}
            </div>
            <button onClick={requestClose} className="sm:hidden p-2 hover:bg-[var(--color-bg-hover)] rounded-lg transition-colors shrink-0"><X size={18} /></button>
          </div>
        </div>

        {isLoading && (
          <div className="p-6 space-y-3">{Array.from({ length: 8 }).map((_, i) => <div key={i} className="h-10 bg-[var(--color-border)] rounded animate-pulse" />)}</div>
        )}

        {deal && (
          <>
            {/* Табы «Основное»/«Товары»/«Звонки» (п.1 правок 09.07/2, «как в Битриксе» +
                КОЛСТАТ п.B 10.07): шапка выше остаётся общей для всех табов,
                переключатель — сразу под ней. Стиль пилюль — вариант C, тот же
                паттерн, что и переключатель режима подсветки в HighlightEditor
                (единый визуальный язык табов приложения). max-w-md (было max-w-xs) —
                третья пилюля «Звонки N» иначе не помещалась на 375px без переноса. */}
            <div className="shrink-0 px-6 sm:px-9 pt-4 pb-1 border-b border-[var(--color-border)]">
              <div className="flex flex-wrap bg-[var(--color-bg)] rounded-xl p-1 gap-1 max-w-lg">
                {([
                  { v: 'main', label: 'Основное' },
                  { v: 'products', label: `Товары${products.length ? ` · ${products.length}` : ''}` },
                  { v: 'calls', label: `Звонки${callsCount ? ` · ${callsCount}` : ''}` },
                  { v: 'activities', label: `Дела${activitiesCount ? ` · ${activitiesCount}` : ''}` },
                ] as { v: DealCardTab; label: string }[]).map(o => (
                  <button
                    key={o.v}
                    type="button"
                    onClick={() => setTab(o.v)}
                    className={`flex-1 min-w-[84px] min-h-11 text-center px-3 py-2 rounded-lg text-sm font-semibold transition-colors ${
                      tab === o.v ? 'bg-[var(--color-accent)] text-[var(--color-text-inverse)] shadow-sm' : 'text-[var(--color-text-muted)] hover:text-[var(--color-text)]'
                    }`}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            </div>

            {tab === 'main' && (
              // «Основное»: хронология + товарные группы слева, менеджер + источник +
              // служебное справа — 2 колонки специально скомпонованы так, чтобы обычная
              // сделка помещалась БЕЗ вертикального скролла панели (скролл — только у
              // «Товаров», см. ниже). overflow-y-auto оставлен предохранителем на случай
              // очень маленького окна/длинных значений — не основной сценарий.
              <div className="flex-1 overflow-y-auto px-6 sm:px-9 py-5 sm:py-7">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-9 gap-y-7">
                  <div className="flex flex-col gap-7 min-w-0">
                    <Section title="Хронология">
                      <div className="border border-[var(--color-border)] rounded-xl p-4">
                        <div className="flex flex-col">
                          {timelineItems.map((it, i) => (
                            <div key={it.key} className="relative flex items-center gap-3 py-1.5">
                              {i < timelineItems.length - 1 && (
                                <span className="absolute left-[4px] top-[18px] bottom-[-6px] w-px bg-[var(--color-border)]" />
                              )}
                              <span className={`relative z-[1] w-2.5 h-2.5 rounded-full shrink-0 ${
                                it.future ? 'bg-transparent border-2 border-[var(--color-text-muted)]' : it.isLost ? 'bg-[var(--color-negative,#e03131)]' : 'bg-[var(--color-accent)]'
                              }`} />
                              <span className={`text-sm flex-1 ${it.future ? 'text-[var(--color-text-muted)]' : it.isLost ? 'text-[var(--color-negative,#e03131)] font-medium' : 'text-[var(--color-text)]'}`}>
                                {it.label}
                              </span>
                              <span className="text-sm tabular-nums text-[var(--color-text-muted)]">{it.date}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </Section>

                    <Section title="Товарные группы">
                      <Row label="Категория КЦ" value={deal.product_group_name ?? 'Без группы'} />
                      <Row label="По наибольшему" value={deal.head_group_name ?? 'Без группы'} />
                    </Section>

                    {/* Объект — адрес доставки из Битрикса. Координаты есть не
                        всегда (иногда менеджер пишет просто «Выборг») — тогда
                        показываем адрес без ссылки на карту. */}
                    {addr?.address && (
                      <Section title="Объект">
                        <div className="flex items-start gap-2 text-sm text-[var(--color-text)]">
                          <MapPin size={14} className="mt-0.5 shrink-0 text-[var(--color-text-muted)]" />
                          {/* «Париж» в адресном поле — это НАЗВАНИЕ ТОЧКИ САМОВЫВОЗА
                              (правило владельца 21.09), а геокодер разносит его по
                              случайным улицам Североморска и даже по Франции.
                              Показывать это как адрес доставки — враньё. */}
                          {addr.pickup
                            ? <span className="min-w-0 flex-1" title={addr.address}>Самовывоз</span>
                            : <span className="min-w-0 flex-1 break-words">{addr.address}</span>}
                          {!addr.pickup && addr.lat !== null && addr.lon !== null && (
                            <a href={`https://yandex.ru/maps/?pt=${addr.lon},${addr.lat}&z=16&l=map`}
                              target="_blank" rel="noopener noreferrer" title="Открыть на карте"
                              className="tap-target shrink-0 text-[var(--color-accent)] hover:underline">
                              <ExternalLink size={13} className="inline" />
                            </a>
                          )}
                        </div>
                      </Section>
                    )}

                    <Section title={`История стадий${data?.stageHistory?.length ? ` · ${data.stageHistory.length}` : ''}`}>
                      {data?.stageHistory?.length ? (
                        // Полная история переходов (deal_events), в отличие от «Хронологии»
                        // выше, где только ключевые вехи. max-h + скролл: у долгих сделок
                        // десятки переходов, они не должны раздувать колонку.
                        <div className="border border-[var(--color-border)] rounded-xl p-4 max-h-72 overflow-y-auto">
                          <div className="flex flex-col">
                            {data.stageHistory.map((h, i) => (
                              <div key={`${h.eventAt}-${i}`} className="relative flex items-start gap-3 py-1.5">
                                {i < data.stageHistory.length - 1 && (
                                  <span className="absolute left-[4px] top-[18px] bottom-[-6px] w-px bg-[var(--color-border)]" />
                                )}
                                <span className={`relative z-[1] mt-1.5 w-2.5 h-2.5 rounded-full shrink-0 ${
                                  h.eventType === 'lost' ? 'bg-[var(--color-negative,#e03131)]'
                                    : h.eventType === 'sold' || h.eventType === 'delivered' ? 'bg-[var(--color-positive,#2f9e44)]'
                                    : 'bg-[var(--color-accent)]'
                                }`} />
                                <span className="text-sm flex-1 min-w-0 text-[var(--color-text)]">
                                  {h.stageName}
                                  {h.managerName && <span className="text-[var(--color-text-muted)]"> · {h.managerName}</span>}
                                </span>
                                <span className="text-xs tabular-nums text-[var(--color-text-muted)] shrink-0 mt-0.5">{fmtDateTimeMsk(h.eventAt)}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <div className="text-sm text-[var(--color-text-muted)]">
                          Нет данных — история переходов ведётся с 03.04.2026
                        </div>
                      )}
                    </Section>
                  </div>

                  <div className="flex flex-col gap-7 min-w-0">
                    <Section title="Менеджер">
                      {data?.manager ? (
                        <>
                          <Row label="Имя" value={`${data.manager.name}${data.manager.login ? ` ${data.manager.login}` : ''}`} strong />
                          <Row label="Отдел" value={data.manager.department} />
                          <Row label="Филиал" value={branchLabel(data.manager.branch)} />
                        </>
                      ) : (
                        <div className="text-sm text-[var(--color-text-muted)]">{deal.manager_id ? `#${deal.manager_id} (вне активной оргструктуры)` : 'Не назначен'}</div>
                      )}
                    </Section>

                    <Section title="Источник">
                      {data?.source ? (
                        <>
                          <Row label="Название" value={data.source.name} strong />
                          <Row label="ID в Битриксе" value={deal.source_id} />
                          <Row label="Тип контакта" value={data.source.contact_type} />
                          <Row label="Канал" value={data.source.channel_group === data.source.ad_channel ? data.source.ad_channel : [data.source.channel_group, data.source.ad_channel].filter(Boolean).join(' · ')} />
                          <Row label="Бренд" value={data.source.brand} />
                          <Row label="Витрина" value={data.source.platform} />
                        </>
                      ) : (
                        <div className="text-sm text-[var(--color-text-muted)]">{deal.source_id ? `Неизвестный источник (${deal.source_id})` : 'Без источника'}</div>
                      )}
                    </Section>

                    <Section title="Служебное">
                      <Row label="Лид" value={deal.lead_id ? `#${deal.lead_id}` : null} />
                      {/* Контакт/Компания — ссылки в карточку заказчика (задача 17.08:
                          «в карточке сделки создай поле Контакта, чтобы из одного другое
                          выгружать»). Ключ заказчика: юрлицо — k<company_id>, физик —
                          c<contact_id> (та же схема, что в разделе «Мои заказчики»).
                          Открываем глазами ТЕКУЩЕГО менеджера сделки — доступ проверит
                          сервер (canViewManager). */}
                      <Row label="Контакт" value={deal.contact_id ? (
                        <button
                          onClick={() => setOpenCustomer({ contactId: deal.contact_id! })}
                          className="text-[var(--color-accent)] hover:underline tap-target"
                          title="Открыть карточку заказчика"
                        >#{deal.contact_id}</button>
                      ) : null} />
                      <Row label="Компания" value={deal.company_id ? (
                        <button
                          onClick={() => setOpenCustomer({ companyId: deal.company_id! })}
                          className="text-[var(--color-accent)] hover:underline tap-target"
                          title="Открыть карточку заказчика (юрлицо)"
                        >#{deal.company_id}</button>
                      ) : null} />
                      <Row label="Обновлена" value={fmtDate(deal.updated_at)} />
                    </Section>

                    {/* LTV клиента (задача 1561, владелец приложения Серёга) — только если
                        у сделки есть contact_id, иначе блок целиком скрыт (не ошибка, просто
                        нет клиента для сопоставления). Обе суммы — по тому же предикату
                        «продажи» (sold_at IS NOT NULL, сумма = amount), что и остальные
                        отчётные движки приложения (см. app/api/reports/deal/route.ts). */}
                    {deal.contact_id && data?.ltv && (
                      <Section title="LTV клиента">
                        <Row
                          label="LTV клиента (вся история)"
                          value={fmtMoney(data.ltv.customerLtv)}
                          strong
                          title="Сумма всех продаж клиента (contact_id) по всем его сделкам, включая эту, если она продана"
                        />
                        <Row
                          label="LTV от этой сделки"
                          value={fmtMoney(data.ltv.dealLtv)}
                          strong
                          title={deal.sold_at
                            ? 'Продажа этой сделки + все последующие продажи этому же клиенту после неё (по дате продажи)'
                            : 'Сделка ещё не продана: продажи этому же клиенту после даты создания этой сделки'}
                        />
                      </Section>
                    )}
                  </div>
                </div>
              </div>
            )}

            {tab === 'products' && (
              // «Товары»: единственный таб, где вертикальный скролл ожидаем и допустим
              // (список позиций может быть длинным) — итог по товарам прибит снизу
              // контейнера секции, как и раньше.
              <div className="flex-1 overflow-y-auto px-6 sm:px-9 py-5 sm:py-7">
                <Section title={`Товары · ${products.length}`}>
                  {products.length === 0 ? (
                    <div className="text-sm text-[var(--color-text-muted)]">Нет позиций</div>
                  ) : (
                    <div className="border border-[var(--color-border)] rounded-xl overflow-hidden">
                      {products.map((p, i) => (
                        <div key={i} className={`px-4 py-2.5 ${i > 0 ? 'border-t border-[var(--color-border)]' : ''}`}>
                          <div className="text-sm text-[var(--color-text)] leading-snug" title={p.name}>{p.name}</div>
                          <div className="flex items-baseline justify-between mt-1">
                            <span className="text-xs text-[var(--color-text-muted)]">
                              {p.quantity} × {fmtMoney(p.price)}
                              {p.head_group_name ? ` · ${p.head_group_name}` : ''}
                            </span>
                            <span className="text-sm font-medium tabular-nums text-[var(--color-text)]">{fmtMoney(p.sum)}</span>
                          </div>
                        </div>
                      ))}
                      <div className="px-4 py-2.5 border-t border-[var(--color-border)] bg-[var(--color-bg)] flex items-baseline justify-between">
                        <span className="text-sm text-[var(--color-text-muted)]">Итого по товарам</span>
                        <span className="text-sm font-bold tabular-nums text-[var(--color-accent)]">{fmtMoney(productsTotal)}</span>
                      </div>
                    </div>
                  )}
                </Section>
              </div>
            )}

            {tab === 'activities' && (
              // «Дела» (правка владельца 14.09): хронология дел и задач сделки из
              // снимка sa.deals.activities — того же, по которому считаются метрики
              // раздела «Дела и задачи». Свежие сверху (по сроку, а без срока — по
              // дате создания): это независимые события, «последнее сверху»
              // читается лучше, чем «с начала», как и в табе «Звонки».
              //
              // Ссылка ведёт в Битрикс ТОЛЬКО у задач и только если бэкенд смог
              // достать настоящий id задачи (ASSOCIATED_ENTITY_ID): в снимке лежит
              // id ДЕЛА CRM, сквозной для всех типов, — ссылка по нему открыла бы
              // чужую задачу. Нет id — нет ссылки, это осознанно.
              <div className="flex-1 overflow-y-auto px-6 sm:px-9 py-5 sm:py-7">
                <Section title={`Дела и задачи · ${activities.length}`}>
                  {actLoading ? (
                    <div className="space-y-2">{Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-16 bg-[var(--color-border)] rounded-xl animate-pulse" />)}</div>
                  ) : activities.length === 0 ? (
                    <div className="text-sm text-[var(--color-text-muted)]">Дел и задач по сделке нет</div>
                  ) : (
                    <>
                      {actTypes.length > 1 && (
                        <div className="flex flex-wrap gap-1.5 mb-3">
                          <button
                            type="button"
                            onClick={() => setActType('')}
                            className={`min-h-11 sm:min-h-0 sm:py-1.5 px-3 rounded-full text-xs font-medium border transition-colors ${
                              actType === ''
                                ? 'bg-[var(--color-accent)] border-[var(--color-accent)] text-[var(--color-text-inverse)]'
                                : 'border-[var(--color-border)] text-[var(--color-text-muted)] hover:text-[var(--color-text)]'
                            }`}
                          >
                            Все · {activities.length}
                          </button>
                          {actTypes.map(([type, info]) => (
                            <button
                              key={type}
                              type="button"
                              onClick={() => setActType(type)}
                              className={`min-h-11 sm:min-h-0 sm:py-1.5 px-3 rounded-full text-xs font-medium border transition-colors ${
                                actType === type
                                  ? 'bg-[var(--color-accent)] border-[var(--color-accent)] text-[var(--color-text-inverse)]'
                                  : 'border-[var(--color-border)] text-[var(--color-text-muted)] hover:text-[var(--color-text)]'
                              }`}
                            >
                              {info.label} · {info.n}
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="border border-[var(--color-border)] rounded-xl overflow-hidden">
                        {shownActivities.map((a, i) => (
                          <div key={a.activityId} className={`px-4 py-3 ${i > 0 ? 'border-t border-[var(--color-border)]' : ''}`}>
                            <div className="flex items-baseline justify-between gap-2">
                              <span className="text-xs font-medium text-[var(--color-text-muted)] shrink-0">{a.typeLabel}</span>
                              <span className="flex items-center gap-1.5 shrink-0">
                                {a.overdue && (
                                  <span className="flex items-center gap-1 text-[11px] font-medium text-[var(--color-negative,#d33)]">
                                    <AlertTriangle size={11} aria-hidden />просрочено
                                  </span>
                                )}
                                <span className="text-sm tabular-nums text-[var(--color-text)]">
                                  {a.dateEnd ? fmtDateTimeMsk(a.dateEnd) : <span className="text-[var(--color-text-muted)]">без срока</span>}
                                </span>
                              </span>
                            </div>
                            <div className="mt-1 text-sm text-[var(--color-text)] break-words">
                              {a.taskUrl ? (
                                <a
                                  href={a.taskUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-start gap-1 hover:text-[var(--color-accent)] hover:underline"
                                >
                                  <span>{a.name || 'Без названия'}</span>
                                  <ExternalLink size={12} className="shrink-0 mt-1" aria-label="Открыть задачу в Битриксе" />
                                </a>
                              ) : (
                                a.name || <span className="text-[var(--color-text-muted)]">Без названия</span>
                              )}
                            </div>
                            <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-xs text-[var(--color-text-muted)]">
                              <span>{a.responsibleName ?? (a.responsibleId ? `id ${a.responsibleId}` : 'ответственный не указан')}</span>
                              {a.dateCreate && <span className="tabular-nums">создано {fmtDateTimeMsk(a.dateCreate)}</span>}
                            </div>
                          </div>
                        ))}
                      </div>
                      <p className="mt-3 text-xs text-[var(--color-text-muted)]">
                        Снимок из Битрикса, обновляется сверкой 4 раза в сутки; история дел не хранится —
                        видно то, что открыто сейчас. Ссылка есть только у задач.
                      </p>
                    </>
                  )}
                </Section>
              </div>
            )}

            {tab === 'calls' && (
              // «Звонки» (задача КОЛСТАТ, п.B, 10.07): плоский список, новые сверху
              // (called_at DESC) — в отличие от «Хронологии» это НЕ связанные точки
              // жизненного цикла сделки, а независимые события одного типа, для
              // которых «последнее сверху» интуитивнее «по порядку с начала».
              <div className="flex-1 overflow-y-auto px-6 sm:px-9 py-5 sm:py-7">
                <Section title={`Звонки · ${calls.length}`}>
                  {callsLoading ? (
                    <div className="space-y-2">{Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-14 bg-[var(--color-border)] rounded-xl animate-pulse" />)}</div>
                  ) : calls.length === 0 ? (
                    <div className="text-sm text-[var(--color-text-muted)]">Звонков по сделке нет</div>
                  ) : (
                    <div className="border border-[var(--color-border)] rounded-xl overflow-hidden">
                      {calls.map((c, i) => (
                        <div key={c.id} className={`px-4 py-2.5 flex items-center gap-3 ${i > 0 ? 'border-t border-[var(--color-border)]' : ''}`}>
                          {c.direction === 'inbound' ? (
                            <ArrowDownLeft size={16} className="shrink-0 text-[var(--color-accent)]" aria-label="Входящий" />
                          ) : (
                            <ArrowUpRight size={16} className="shrink-0 text-[var(--color-text-muted)]" aria-label="Исходящий" />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-baseline justify-between gap-2">
                              <span className="text-sm text-[var(--color-text)] tabular-nums">{fmtDateTimeMsk(c.calledAt)}</span>
                              <span className="text-sm font-medium tabular-nums text-[var(--color-text)] shrink-0">{fmtDuration(c.durationSeconds)}</span>
                            </div>
                            <div className="flex items-center justify-between gap-2 mt-1">
                              <span className="text-xs text-[var(--color-text-muted)] truncate">{c.managerName ?? '—'}</span>
                              <span className="flex items-center gap-1.5 shrink-0">
                                {c.hasRecording && (
                                  <Mic size={12} className="text-[var(--color-text-muted)]" aria-label="Есть запись разговора" />
                                )}
                                <span className={`px-1.5 py-0.5 rounded-full text-[11px] font-medium ${CALL_RESULT_CLASS[c.result]}`}>
                                  {CALL_RESULT_LABEL[c.result]}
                                </span>
                              </span>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </Section>
              </div>
            )}
          </>
        )}
      </div>
      {openCustomer && (
        <CustomerCardLoader
          contactId={openCustomer.contactId}
          companyId={openCustomer.companyId}
          onClose={() => setOpenCustomer(null)}
          zIndex={80}
        />
      )}
    </div>,
  );
}