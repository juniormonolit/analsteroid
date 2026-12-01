// Процедурный иней (правка владельца 01.12 к п.6): у каждого блока свой рисунок — свои углы
// и кромки, откуда растёт лёд, — и он ДОРАСТАЕТ с морозом из тех же точек, а не меняется
// на другую картинку. Без 'use client' и без DOM — чистая геометрия + отрисовка в canvas.
//
// Как устроено: buildFrost(seed, w, h) один раз строит все отрезки кристаллов и для
// каждого запоминает g — «сколько надо вырасти, чтобы дойти до этого места» (0 у точки
// зарождения, 1 — максимум при −15 °C и холоднее). drawFrost(ctx, geom, L) рисует только
// отрезки с g ≤ L (последний — частично), поэтому рост — тот же рисунок, просто длиннее.
// Сид — от id/позиции блока (FrostGrower), значит после перезагрузки узор тот же.

export interface FrostSeg { x1: number; y1: number; x2: number; y2: number; g1: number; g2: number; w: number }
export interface FrostHaze { x: number; y: number; r: number }
export interface FrostGeom { segs: FrostSeg[]; hazes: FrostHaze[] }

/** Ступень инея по температуре: 0 °C и теплее — 0, шаг 1 градус, −15 и холоднее — 15. */
export const FROST_STEPS = 15;
export function frostStep(temperature: number | null | undefined): number {
  if (temperature == null || !Number.isFinite(temperature)) return 0;
  return Math.max(0, Math.min(FROST_STEPS, Math.round(-temperature)));
}

/** FNV-1a — сид из строки (id блока или его порядковый номер). */
export function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rnd = () => number;
const W_BY_DEPTH = [1.4, 0.85, 0.5];

/** Папоротник льда: ствол с иглами ~60° в обе стороны, у игл — свои иглы (глубина 2). */
function fern(out: FrostSeg[], r: Rnd, x: number, y: number, ang: number, len: number, g0: number, gk: number, depth: number) {
  const step = depth === 0 ? 7 : depth === 1 ? 5 : 4;
  const n = Math.max(1, Math.ceil(len / step));
  let cx = x, cy = y, a = ang;
  for (let i = 0; i < n; i++) {
    a += (r() - 0.5) * (depth === 0 ? 0.16 : 0.1);
    const nx = cx + Math.cos(a) * step, ny = cy + Math.sin(a) * step;
    const ga = g0 + i * step * gk, gb = g0 + (i + 1) * step * gk;
    out.push({ x1: cx, y1: cy, x2: nx, y2: ny, g1: ga, g2: gb, w: W_BY_DEPTH[depth] });
    const chance = depth === 0 ? 0.9 : 0.55;
    if (depth < 2 && i >= 1 && r() < chance) {
      const rest = 1 - (i / n) * 0.75;
      for (const s of [-1, 1]) {
        if (depth === 1 && r() < 0.35) continue;
        const nl = len * (depth === 0 ? 0.24 + r() * 0.14 : 0.3 + r() * 0.15) * rest;
        if (nl > 3) fern(out, r, nx, ny, a + s * (0.95 + r() * 0.2), nl, gb, gk, depth + 1);
      }
    }
    cx = nx; cy = ny;
  }
}

/** Шестилучевой кристалл-дендрит; появляется, когда рост доходит до g0. */
function dendrite(out: FrostSeg[], r: Rnd, x: number, y: number, rad: number, g0: number, gk: number) {
  const rot = r() * Math.PI;
  for (let k = 0; k < 6; k++) {
    const a = rot + (k * Math.PI) / 3;
    const ex = x + Math.cos(a) * rad, ey = y + Math.sin(a) * rad;
    out.push({ x1: x, y1: y, x2: ex, y2: ey, g1: g0, g2: g0 + rad * gk, w: 0.8 });
    for (const t of [0.45, 0.72]) {
      const px = x + Math.cos(a) * rad * t, py = y + Math.sin(a) * rad * t;
      const gl = g0 + rad * t * gk, nl = rad * (1 - t) * 0.7;
      for (const s of [-1, 1]) {
        const b = a + s * 1.05;
        out.push({ x1: px, y1: py, x2: px + Math.cos(b) * nl, y2: py + Math.sin(b) * nl, g1: gl, g2: gl + nl * gk, w: 0.5 });
      }
    }
  }
}

type Corner = 'tl' | 'tr' | 'bl' | 'br';
type Edge = 'top' | 'bottom' | 'left' | 'right';

function cornerOrigin(c: Corner, w: number, h: number): { x: number; y: number; ang: number; ex: number; ey: number } {
  // ex/ey — направление «вдоль кромки», чтобы рассыпать стволы по краю, а не из одной точки
  switch (c) {
    case 'tl': return { x: 0, y: 0, ang: Math.PI / 4, ex: 1, ey: 1 };
    case 'tr': return { x: w, y: 0, ang: (3 * Math.PI) / 4, ex: -1, ey: 1 };
    case 'bl': return { x: 0, y: h, ang: -Math.PI / 4, ex: 1, ey: -1 };
    case 'br': return { x: w, y: h, ang: (-3 * Math.PI) / 4, ex: -1, ey: -1 };
  }
}

function growCorner(geom: FrostGeom, r: Rnd, c: Corner, w: number, h: number, reach: number) {
  const o = cornerOrigin(c, w, h);
  const gk = 1 / reach;
  const stems = 3 + Math.floor(r() * 3);
  for (let i = 0; i < stems; i++) {
    // стволы стартуют из угла или чуть сдвинуты по одной из кромок
    const alongX = r() < 0.5;
    const off = r() * reach * 0.18;
    const sx = o.x + (alongX ? o.ex * off : 0), sy = o.y + (alongX ? 0 : o.ey * off);
    const ang = o.ang + (r() - 0.5) * 1.25;
    const len = reach * (0.55 + r() * 0.45);
    fern(geom.segs, r, sx, sy, ang, len, off * gk * 0.5, gk, 0);
  }
  const dn = Math.floor(r() * 3);
  for (let i = 0; i < dn; i++) {
    const d = reach * (0.25 + r() * 0.5);
    const a = o.ang + (r() - 0.5) * 1.4;
    dendrite(geom.segs, r, o.x + Math.cos(a) * d, o.y + Math.sin(a) * d, 5 + r() * 9, d * gk, gk);
  }
  geom.hazes.push({ x: o.x, y: o.y, r: reach * 1.1 });
}

function growEdge(geom: FrostGeom, r: Rnd, e: Edge, w: number, h: number, reach: number) {
  const horiz = e === 'top' || e === 'bottom';
  const span = horiz ? w : h;
  const depth = Math.min((horiz ? h : w) * 0.42, 64);
  const n = Math.max(3, Math.round(span / 34));
  const inward = e === 'bottom' ? -Math.PI / 2 : e === 'top' ? Math.PI / 2 : e === 'left' ? 0 : Math.PI;
  // рост кромки нормирован на её собственную глубину: при −1 — щетина у края, при −15 — во всю глубину
  const gk = 1 / Math.max(depth, 20);
  for (let i = 0; i < n; i++) {
    const t = (i + 0.2 + r() * 0.6) / n;
    const x = horiz ? t * w : e === 'left' ? 0 : w;
    const y = horiz ? (e === 'top' ? 0 : h) : t * h;
    const len = depth * (0.35 + r() * 0.65);
    fern(geom.segs, r, x, y, inward + (r() - 0.5) * 0.9, len, r() * 0.15, gk, 1);
  }
  const hx = horiz ? w / 2 : e === 'left' ? 0 : w;
  const hy = horiz ? (e === 'top' ? 0 : h) : h / 2;
  geom.hazes.push({ x: hx, y: hy, r: Math.max(span * 0.6, reach * 0.8) });
  void reach;
}

const CORNERS: Corner[] = ['tl', 'tr', 'bl', 'br'];
const EDGES: Edge[] = ['bottom', 'top', 'left', 'right'];

/** Геометрия инея для блока w×h. Один сид — один и тот же рисунок. */
export function buildFrost(seed: number, w: number, h: number): FrostGeom {
  const r = mulberry32(seed);
  const geom: FrostGeom = { segs: [], hazes: [] };
  // охват при −15: у низкой широкой карточки — заметно больше её высоты (лёд ползёт вдоль края)
  const reach = Math.max(50, Math.min(Math.min(w, h) * 1.1 + Math.max(w, h) * 0.12, 260));
  const pick = <T,>(arr: T[]) => arr[Math.floor(r() * arr.length)];
  const layout = Math.floor(r() * 5);
  const c1 = pick(CORNERS);
  const opposite: Record<Corner, Corner> = { tl: 'br', tr: 'bl', bl: 'tr', br: 'tl' };
  const adjacent: Record<Corner, Corner> = { tl: 'tr', tr: 'tl', bl: 'br', br: 'bl' };
  switch (layout) {
    case 0: growCorner(geom, r, c1, w, h, reach); break; // один угол
    case 1: growCorner(geom, r, c1, w, h, reach); growCorner(geom, r, opposite[c1], w, h, reach * 0.8); break;
    case 2: growCorner(geom, r, c1, w, h, reach * 0.9); growCorner(geom, r, adjacent[c1], w, h, reach * 0.7); break;
    case 3: growEdge(geom, r, h > w * 1.6 ? pick(['left', 'right'] as Edge[]) : 'bottom', w, h, reach); growCorner(geom, r, c1, w, h, reach * 0.6); break;
    default: growEdge(geom, r, pick(EDGES), w, h, reach); growCorner(geom, r, c1, w, h, reach); break; // кромка + угол
  }
  return geom;
}

/** Рисует иней, выросший до L ∈ [0..1], в маску (цвет задаёт CSS, важна только альфа). */
export function drawFrost(ctx: CanvasRenderingContext2D, geom: FrostGeom, L: number, w: number, h: number) {
  ctx.clearRect(0, 0, w, h);
  if (L <= 0) return;
  // матовая дымка: растёт из тех же точек
  for (const z of geom.hazes) {
    const rr = Math.max(4, z.r * Math.min(1, L * 1.1));
    const g = ctx.createRadialGradient(z.x, z.y, 0, z.x, z.y, rr);
    g.addColorStop(0, `rgba(0,0,0,${0.22 + 0.2 * L})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#000';
  for (const width of W_BY_DEPTH.concat(0.8)) {
    ctx.beginPath();
    ctx.lineWidth = width;
    let any = false;
    for (const s of geom.segs) {
      if (s.w !== width || s.g1 >= L) continue;
      const t = s.g2 <= L ? 1 : (L - s.g1) / (s.g2 - s.g1);
      ctx.moveTo(s.x1, s.y1);
      ctx.lineTo(s.x1 + (s.x2 - s.x1) * t, s.y1 + (s.y2 - s.y1) * t);
      any = true;
    }
    if (any) ctx.stroke();
  }
}
