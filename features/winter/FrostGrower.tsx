'use client';
// Выращивает процедурный иней (features/winter/frost.ts) на всех блоках .frost-card /
// .frost-panel страницы. Рисунок кладётся маской в CSS-переменную --frost-img блока
// (dataURL PNG), сила матовости и кромки — в --frost-k (0..1). Цвет — токены темы
// (app/styles/season-winter.css), поэтому смена темы ничего не перерисовывает.
//
// Производительность: геометрия строится один раз на блок (пересобирается только при
// заметном изменении размера); готовые картинки кэшируются по (сид, размер, ступень).
// Постоянной анимации нет: кадры идут только ~1,5 с при смене ступени мороза, и только
// с движением (не при «без анимации» / prefers-reduced-motion).

import { useEffect, useRef } from 'react';
import { FROST_STEPS, buildFrost, drawFrost, hashSeed, type FrostGeom } from './frost';

const SELECTOR = '.frost-card, .frost-panel';
const GROW_MS = 1500;
const CACHE_MAX = 300;

interface Entry { seed: number; w: number; h: number; geom: FrostGeom; shown: number }

const imgCache = new Map<string, string>();
let scratch: HTMLCanvasElement | null = null;

function render(e: Entry, L: number, cacheable: boolean): string {
  const key = `${e.seed}|${e.w}|${e.h}|${L.toFixed(4)}`;
  if (cacheable) { const hit = imgCache.get(key); if (hit) return hit; }
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  scratch ??= document.createElement('canvas');
  scratch.width = Math.max(1, Math.round(e.w * dpr));
  scratch.height = Math.max(1, Math.round(e.h * dpr));
  const ctx = scratch.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawFrost(ctx, e.geom, L, e.w, e.h);
  const url = scratch.toDataURL('image/png');
  if (cacheable) {
    if (imgCache.size >= CACHE_MAX) imgCache.delete(imgCache.keys().next().value as string);
    imgCache.set(key, url);
  }
  return url;
}

function apply(el: HTMLElement, e: Entry, L: number, cacheable: boolean) {
  e.shown = L;
  if (L <= 0 || e.w < 8 || e.h < 8) {
    el.style.removeProperty('--frost-img');
    el.style.setProperty('--frost-k', '0');
    return;
  }
  el.style.setProperty('--frost-img', `url("${render(e, L, cacheable)}")`);
  el.style.setProperty('--frost-k', L.toFixed(3));
}

function seedFor(el: HTMLElement, index: number): number {
  // Сид — явный data-frost-seed, иначе id, иначе позиция блока среди морозных на странице.
  return hashSeed(el.dataset.frostSeed || el.id || `frost#${index}`);
}

export function FrostGrower({ step, animate }: { step: number; animate: boolean }) {
  const entries = useRef(new Map<HTMLElement, Entry>());
  const target = useRef(0);
  const raf = useRef(0);

  // Слежение за блоками: появились, исчезли, поменяли размер.
  useEffect(() => {
    const map = entries.current;
    const ro = new ResizeObserver(list => {
      for (const it of list) {
        const el = it.target as HTMLElement;
        const e = map.get(el);
        if (!e) continue;
        const w = el.clientWidth, h = el.clientHeight;
        if (Math.abs(w - e.w) < 4 && Math.abs(h - e.h) < 4) continue;
        e.w = w; e.h = h; e.geom = buildFrost(e.seed, w, h);
        apply(el, e, target.current, true);
      }
    });
    const scan = () => {
      const els = Array.from(document.querySelectorAll<HTMLElement>(SELECTOR));
      els.forEach((el, i) => {
        if (map.has(el)) return;
        const w = el.clientWidth, h = el.clientHeight;
        const seed = seedFor(el, i);
        const e: Entry = { seed, w, h, geom: buildFrost(seed, w, h), shown: 0 };
        map.set(el, e);
        ro.observe(el);
        apply(el, e, target.current, true); // новый блок — сразу на текущей ступени
      });
      for (const el of map.keys()) if (!el.isConnected) { ro.unobserve(el); map.delete(el); }
    };
    let t = 0;
    const mo = new MutationObserver(() => { clearTimeout(t); t = window.setTimeout(scan, 200); });
    mo.observe(document.body, { childList: true, subtree: true });
    scan();
    return () => {
      mo.disconnect(); ro.disconnect(); clearTimeout(t); cancelAnimationFrame(raf.current);
      for (const el of map.keys()) { el.style.removeProperty('--frost-img'); el.style.removeProperty('--frost-k'); }
      map.clear();
    };
  }, []);

  // Смена ступени: плавный рост/таяние из тех же точек или мгновенно без движения.
  useEffect(() => {
    const to = Math.max(0, Math.min(FROST_STEPS, step)) / FROST_STEPS;
    target.current = to;
    cancelAnimationFrame(raf.current);
    const map = entries.current;
    if (!animate) {
      for (const [el, e] of map) apply(el, e, to, true);
      return;
    }
    const from = new Map<HTMLElement, number>();
    for (const [el, e] of map) from.set(el, e.shown);
    const t0 = performance.now();
    let last = 0;
    const frame = (now: number) => {
      const k = Math.min(1, (now - t0) / GROW_MS);
      // ~20 кадров/с: каждый кадр — новый PNG на блок, чаще глазу не нужно
      if (k < 1 && now - last < 50) { raf.current = requestAnimationFrame(frame); return; }
      last = now;
      const ease = 1 - (1 - k) ** 3;
      for (const [el, e] of map) {
        const f = from.get(el) ?? to;
        apply(el, e, f + (to - f) * ease, k >= 1);
      }
      if (k < 1) raf.current = requestAnimationFrame(frame);
    };
    raf.current = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf.current);
  }, [step, animate]);

  return null;
}
