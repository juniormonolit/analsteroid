'use client';
// Статичные зимние украшения (BACKLOG «Зимнее оформление», п.1–3, 5). Все видны только
// при data-season="winter" на <html> — это решает CSS (app/styles/season-winter.css,
// класс .winter-only), поэтому компоненты можно рендерить всегда: вне сезона они
// display:none и ничего не стоят.

import { useEffect, useRef, useState } from 'react';
import { Snowflake } from 'lucide-react';
import { daysToNewYear, pluralDays } from './season';
import { useWinter } from './WinterProvider';

/** Шапка и шарф поверх PNG-робота лочапа (public/brand/monolitik-robot.png, 216×192):
 *  координаты — в пикселях исходной картинки, SVG растянут ровно на неё. */
export function WinterRobotGear() {
  return (
    <svg className="winter-only winter-gear" viewBox="0 0 216 192" aria-hidden="true">
      {/* шарф по шее и хвост на груди слева */}
      <path d="M58 86 Q110 100 168 84 L170 100 Q110 116 56 102 Z" fill="#c62f38" />
      <path d="M64 98 l22 4 -6 40 -20 -4 z" fill="#c62f38" />
      <path d="M62 124 l20 4 M60 132 l20 4" stroke="#fff" strokeWidth="3" opacity=".85" />
      <path d="M58 92 Q110 106 168 90" stroke="#fff" strokeWidth="3" fill="none" opacity=".5" />
      {/* шапка: колпак, отворот, помпон */}
      <path d="M62 10 C78 -36 150 -44 178 -18 C160 -18 152 -8 156 6 Z" fill="#c62f38" />
      <rect x="54" y="0" width="112" height="16" rx="8" fill="#f4f7fb" />
      <circle cx="180" cy="-18" r="11" fill="#f4f7fb" />
    </svg>
  );
}

/** Шапка и шарф на голове-плитке (KulikovHead: плитка, голова 40×21 по центру). */
export function WinterHeadGear() {
  return (
    <svg className="winter-only winter-gear" viewBox="0 0 44 44" aria-hidden="true">
      <path d="M10 13 C13 3 28 1 35 6 C31 6 30 8 31 12 Z" fill="#c62f38" />
      <rect x="8" y="10.5" width="26" height="4" rx="2" fill="#f4f7fb" />
      <circle cx="35.5" cy="6" r="2.6" fill="#f4f7fb" />
      <path d="M11 33 H33 V36.5 H11 Z" fill="#c62f38" />
      <path d="M27 35 h4 v6 h-4 z" fill="#c62f38" />
    </svg>
  );
}

const BULBS = ['#e8590c', '#d4a017', '#2f9e44', '#1c7ed6', '#c62f38'];

/** Гирлянда по нижней кромке верхней панели. Ширину берёт у родителя (ResizeObserver),
 *  лампочки мигают только при data-season-motion="full". */
export function WinterGarland({ className = '' }: { className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Первый замер — сразу: ResizeObserver в фоновой вкладке молчит до первой отрисовки.
    setW(Math.round(el.clientWidth));
    const ro = new ResizeObserver(() => setW(Math.round(el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const n = Math.max(4, Math.floor(w / 28));
  const seg = w / n;
  let d = 'M0 3';
  const bulbs: React.ReactNode[] = [];
  for (let i = 0; i < n; i++) {
    const x0 = i * seg;
    d += ` Q${x0 + seg / 2} 11 ${x0 + seg} 3`;
    const bx = x0 + seg / 2;
    bulbs.push(
      <g key={i} className={`winter-bulb winter-bulb-${(i % 3) + 1}`}>
        <rect x={bx - 1.6} y={6} width={3.2} height={3} rx={0.6} fill="#6b7280" />
        <ellipse cx={bx} cy={13} rx={3.4} ry={4.6} fill={BULBS[i % BULBS.length]} />
        <ellipse cx={bx - 1} cy={11.6} rx={1} ry={1.6} fill="#fff" opacity={0.55} />
      </g>,
    );
  }
  return (
    <div ref={ref} className={`winter-only winter-garland ${className}`} aria-hidden="true">
      {w > 0 && (
        <svg viewBox={`0 0 ${w} 22`} width={w} height={22} preserveAspectRatio="none">
          <path d={d} stroke="#6b7280" strokeWidth={1} fill="none" opacity={0.7} />
          {bulbs}
        </svg>
      )}
    </div>
  );
}

/** Газоблоковик — снеговик из трёх газоблоков (пустые состояния, п.3). */
export function WinterSnowman({ size = 72 }: { size?: number }) {
  return (
    <svg className="winter-only" width={size} height={size * 96 / 84} viewBox="0 0 84 96" aria-hidden="true">
      <g stroke="var(--color-border-strong, var(--color-border))" strokeWidth="1.2">
        <rect x="14" y="62" width="56" height="30" rx="2" fill="var(--color-bg-muted, var(--color-bg-hover))" />
        <rect x="20" y="36" width="44" height="26" rx="2" fill="var(--color-bg-muted, var(--color-bg-hover))" />
        <rect x="26" y="14" width="32" height="22" rx="2" fill="var(--color-bg-muted, var(--color-bg-hover))" />
      </g>
      <g fill="var(--color-text-muted)" opacity=".35">
        <circle cx="24" cy="70" r="1.2" /><circle cx="40" cy="82" r="1" /><circle cx="58" cy="72" r="1.3" />
        <circle cx="30" cy="48" r="1" /><circle cx="52" cy="52" r="1.2" />
      </g>
      <path d="M14 62h56M20 36h44" stroke="#fff" strokeWidth="3" strokeLinecap="round" opacity=".9" />
      <circle cx="36" cy="23" r="2" fill="var(--color-text)" /><circle cx="48" cy="23" r="2" fill="var(--color-text)" />
      <path d="M42 26 l10 3 -10 1z" fill="#f97316" />
      <circle cx="42" cy="45" r="2" fill="var(--color-text)" /><circle cx="42" cy="53" r="2" fill="var(--color-text)" />
      <rect x="28" y="6" width="28" height="9" rx="2" fill="var(--color-accent)" />
      <path d="M34 6 l3-5 h10 l3 5" fill="var(--color-accent)" />
      <path d="M20 44 L6 34M64 44 L78 34" stroke="var(--color-text-muted)" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function fmtRub(v: number): string {
  if (v >= 1e6) return `${(v / 1e6).toFixed(1).replace('.', ',')} млн ₽`;
  return `${Math.round(v / 1000).toLocaleString('ru-RU')} тыс. ₽`;
}

/** Счётчик до Нового года + остаток плана декабря (п.5). Без плана — только дни.
 *  В январе (до 15.01) — «С Новым годом!». Вне сезона — ничего. */
export function NewYearCountdown({ planLeftRub, planLeftM3 }: { planLeftRub?: number | null; planLeftM3?: number | null }) {
  const w = useWinter();
  const [days, setDays] = useState<number | null>(null);
  useEffect(() => { setDays(daysToNewYear()); }, []);
  if (!w?.active || days == null) return null;
  const hasPlan = planLeftRub != null || planLeftM3 != null;
  return (
    <div className="frost-card relative flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-4 py-3">
      <Snowflake size={22} className="shrink-0 text-[var(--color-accent)]" aria-hidden="true" />
      {days > 0 ? (
        <span className="text-sm text-[var(--color-text)]">
          <b className="text-xl tabular-nums">{days}</b> {pluralDays(days)} до Нового года
        </span>
      ) : (
        <span className="text-sm font-semibold text-[var(--color-text)]">С Новым годом!</span>
      )}
      {hasPlan && days > 0 && (
        <span className="text-sm text-[var(--color-text-muted)]">
          До плана декабря:{' '}
          {planLeftRub != null && <b className="text-[var(--color-text)] tabular-nums">{fmtRub(planLeftRub)}</b>}
          {planLeftRub != null && planLeftM3 != null && ' · '}
          {planLeftM3 != null && <b className="text-[var(--color-text)] tabular-nums">{Math.round(planLeftM3).toLocaleString('ru-RU')} м³ D500</b>}
        </span>
      )}
    </div>
  );
}

/** Выключатель «Зимняя тема» (02.12, владелец: «всем выключатель зимней темы, по умолчанию
 *  включен, там же, где и тема, вторым рядом»). Второй ряд под строкой пользователя сайдбара
 *  (она же — в мобильном меню «Ещё»), сразу под переключателем светлой/тёмной темы.
 *  Это тот же личный выбор, что в ЛК (winter.pref, localStorage): «Выключено» против
 *  прежнего значения — второго хранилища нет. Выкл убирает зиму целиком: снег, гирлянду,
 *  иней, сугроб. Включение возвращает «Без анимации», если до выключения было оно.
 *  Отдельная кнопка ❄ (вкл/выкл одного снега) убрана: два выключателя рядом путают;
 *  «без анимации» осталось в ЛК. Вне сезона не рисуется. */
export function WinterThemeToggle({ collapsed }: { collapsed: boolean }) {
  const w = useWinter();
  const prevOn = useRef<'full' | 'static'>('full');
  if (!w || !w.seasonOn) return null;
  const on = w.pref !== 'off';
  const toggle = () => {
    if (on) { prevOn.current = w.pref === 'static' ? 'static' : 'full'; w.setPref('off'); }
    else w.setPref(prevOn.current);
  };
  const label = on ? 'Выключить зимнюю тему' : 'Включить зимнюю тему';
  if (collapsed) {
    return (
      <button type="button" role="switch" aria-checked={on} onClick={toggle} title={label} aria-label={label}
        className={`inline-flex h-9 w-9 items-center justify-center rounded-full transition-colors hover:bg-[var(--color-sidebar-hover-bg)] ${
          on ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-muted)] opacity-60 hover:opacity-100'}`}>
        <Snowflake size={15} strokeWidth={1.75} aria-hidden />
      </button>
    );
  }
  return (
    <button type="button" role="switch" aria-checked={on} onClick={toggle} title={label}
      className="mt-1 flex min-h-11 w-full items-center gap-2 rounded-[9px] px-2 text-left text-[12.5px] text-[var(--color-sidebar-text)] transition-colors hover:bg-[var(--color-sidebar-hover-bg)]">
      <Snowflake size={15} strokeWidth={1.75} aria-hidden
        className={on ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-muted)]'} />
      <span className="flex-1 min-w-0 truncate">Зимняя тема</span>
      <span aria-hidden className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
        on ? 'bg-[var(--color-accent)]' : 'bg-[var(--color-bg-hover)] shadow-[inset_0_0_0_1px_var(--color-border)]'}`}>
        <span className={`absolute h-4 w-4 rounded-full bg-[var(--color-bg-surface)] shadow-[0_1px_2px_rgba(0,0,0,0.25)] transition-transform ${
          on ? 'translate-x-[18px]' : 'translate-x-0.5'}`} />
      </span>
    </button>
  );
}
