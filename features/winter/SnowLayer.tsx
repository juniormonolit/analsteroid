'use client';
// Падающий снег + накапливающийся сугроб + уборка Монолитиком (BACKLOG «Зимнее
// оформление», п.4). Два canvas без библиотек:
//   - снег: на весь экран поверх контента, pointer-events: none; число снежинок — по
//     силе снегопада за окном (/api/winter → Open-Meteo); снега за окном нет — идёт
//     лёгкий фоновый снег AMBIENT_SNOW (02.12: модель погоды отстаёт от реального неба);
//   - сугроб: полоса внизу высотой до ⅓ экрана (на телефоне ниже и над нижним меню),
//     полупрозрачный, клики проходят насквозь; высота — из WinterProvider (localStorage).
// Оба цикла стоят, пока вкладка скрыта (visibilitychange), и не запускаются без
// движения (личный выбор «без анимации», prefers-reduced-motion, iframe Битрикса).

import { useEffect, useRef, useState } from 'react';
import { Monolitik } from '@/components/mascot/Monolitik';
import { useWinter } from './WinterProvider';
import { AMBIENT_SNOW } from './season';

const COLS = 96;
// Уборка (просьба РОПа 07.12: «пиздец быстро, я не успел разглядеть»): ~0,4 px/мс вместо
// прежних ~1, проход туда или обратно — 2,4…4,5 с в зависимости от ширины экрана.
const RUN_PX_PER_MS = 0.4;
const PASS_MIN_MS = 2400;
const PASS_MAX_MS = 4500;
// Перекур посередине первого прохода (идея владельца 07.12). Маленький сугроб — без перекура.
const BREAK_MS = 2800;
const BREAK_MIN_LEVEL = 0.05; // 08.12: было 0,25 — перекур почти никто не видел

// Неровный, но постоянный профиль сугроба (без Math.random — одинаков после перезагрузки).
const SHAPE = Array.from({ length: COLS + 1 }, (_, i) =>
  0.8 + 0.2 * (Math.sin(i * 0.21 + 1) * 0.5 + Math.sin(i * 0.07 + 2) * 0.35 + Math.sin(i * 0.53) * 0.15),
);

const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

function cssVar(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

interface Spray { x: number; y: number; vx: number; vy: number; r: number; life: number }

export function SnowLayer() {
  const w = useWinter();
  const snowRef = useRef<HTMLCanvasElement>(null);
  const driftRef = useRef<HTMLCanvasElement>(null);
  const runnerRef = useRef<HTMLDivElement>(null);
  const [cleaning, setCleaning] = useState(false);
  // фаза уборки для разметки: бег / перекур (сначала «перекур!», потом «щас, щас…»)
  const [phase, setPhase] = useState<'run' | 'smoke' | 'soon'>('run');
  const [toast, setToast] = useState<string | null>(null);
  const clear = useRef<number[]>(Array(COLS + 1).fill(1));
  const spray = useRef<Spray[]>([]);
  const levelRef = useRef(0);
  const drawRef = useRef<() => void>(() => {});

  const on = !!w?.active && !w.embedded;
  const moving = on && w?.motion === 'full';
  // Сила снегопада за окном — для сугроба; падающим снежинкам — не меньше фонового.
  // «Ясно» в песочнице админа честно убирает снег (чтобы было видно разницу).
  const intensity = w?.intensity ?? 0;
  const fall = !on ? 0 : w?.sandbox?.weather === 'clear' ? intensity : Math.max(intensity, AMBIENT_SNOW);
  // Ветер: от 30 км/ч снег заметно несёт вбок, в метель (≥ 50) — почти горизонтально.
  const wind = Math.min(1, Math.max(0, ((w?.weather?.windKmh ?? 0) - 15) / 40));
  const level = w?.level ?? 0;

  // ---------- падающий снег ----------
  useEffect(() => {
    const cv = snowRef.current;
    if (!cv || !moving || fall <= 0) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    let W = 0, H = 0, raf = 0, last = 0;
    const small = innerWidth < 768;
    const count = Math.round((small ? 28 : 64) * (0.35 + fall) * (1 + wind));
    const mk = (top: boolean) => ({
      x: Math.random() * W, y: top ? -8 : Math.random() * H,
      r: 1.2 + Math.random() * 2.2, v: 0.35 + Math.random() * 0.7 + fall * 0.4, p: Math.random() * 6.28,
      a: 0.45 + Math.random() * 0.45,
    });
    let flakes: ReturnType<typeof mk>[] = [];
    const resize = () => {
      const dpr = Math.min(devicePixelRatio || 1, 2);
      W = innerWidth; H = innerHeight;
      cv.width = W * dpr; cv.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    flakes = Array.from({ length: count }, () => mk(false));
    // Снежинка — заранее нарисованный спрайт: мягкое белое пятно без чёткого края и, в светлой
    // теме, едва заметная тёмная «тень» вокруг (иначе белое на белом не видно). Синие точки с
    // чётким краем над таблицами читались как мусор на данных (Попов, 02.12: «отвлекают,
    // глаза устают»). drawImage спрайта дешевле, чем shadowBlur на каждой снежинке.
    const SPR = 32;
    const sprite = document.createElement('canvas');
    sprite.width = sprite.height = SPR;
    const paintSprite = () => {
      const sc = sprite.getContext('2d');
      if (!sc) return;
      sc.clearRect(0, 0, SPR, SPR);
      const core = cssVar('--w-flake', 'rgba(255,255,255,.9)');
      const shade = cssVar('--w-flake-shade', 'rgba(0,0,0,0)');
      const h = SPR / 2;
      const gs = sc.createRadialGradient(h, h, 0, h, h, h);
      gs.addColorStop(0, shade); gs.addColorStop(1, 'rgba(0,0,0,0)');
      sc.fillStyle = gs; sc.fillRect(0, 0, SPR, SPR);
      const gc = sc.createRadialGradient(h, h, 0, h, h, h * 0.62);
      gc.addColorStop(0, core); gc.addColorStop(0.6, core); gc.addColorStop(1, 'rgba(255,255,255,0)');
      sc.fillStyle = gc; sc.fillRect(0, 0, SPR, SPR);
    };
    paintSprite();
    // смена темы меняет цвета снежинок
    const mo = new MutationObserver(paintSprite);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const frame = (t: number) => {
      raf = requestAnimationFrame(frame);
      if (t - last < 33) return; // ~30 к/с — снегу больше не нужно
      last = t;
      ctx.clearRect(0, 0, W, H);
      for (const f of flakes) {
        f.y += f.v * 1.6; f.p += 0.02; f.x += Math.sin(f.p) * 0.35 + wind * f.v * 3.2;
        if (f.y > H + 5) Object.assign(f, mk(true));
        else if (f.x > W + 8) { f.x = -8; f.y = Math.random() * H; }
        const d = f.r * 3.2; // спрайт: ядро ~⅔ радиуса, дальше мягкий край
        ctx.globalAlpha = f.a;
        ctx.drawImage(sprite, f.x - d / 2, f.y - d / 2, d, d);
      }
      ctx.globalAlpha = 1;
    };
    const start = () => { cancelAnimationFrame(raf); if (!document.hidden) raf = requestAnimationFrame(frame); };
    const onVis = () => (document.hidden ? cancelAnimationFrame(raf) : start());
    start();
    addEventListener('resize', resize);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelAnimationFrame(raf);
      mo.disconnect();
      removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVis);
      ctx.clearRect(0, 0, W, H);
    };
  }, [moving, fall, wind]);

  // ---------- сугроб: отрисовка ----------
  useEffect(() => {
    const cv = driftRef.current;
    if (!cv || !on) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    let W = 0, H = 0;
    const resize = () => {
      const dpr = Math.min(devicePixelRatio || 1, 2);
      W = cv.clientWidth; H = cv.clientHeight;
      cv.width = W * dpr; cv.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw();
    };
    const draw = () => {
      ctx.clearRect(0, 0, W, H);
      const lv = levelRef.current;
      const step = W / COLS;
      const hs = SHAPE.map((s, i) => lv * H * 0.94 * s * clear.current[i]);
      if (hs.some(h => h > 0.5)) {
        const top = cssVar('--w-drift-top', '#ffffff');
        const bottom = cssVar('--w-drift-bottom', '#dbe8f4');
        const g = ctx.createLinearGradient(0, H - Math.max(...hs), 0, H);
        g.addColorStop(0, top); g.addColorStop(1, bottom);
        ctx.beginPath();
        ctx.moveTo(0, H);
        ctx.lineTo(0, H - hs[0]);
        for (let i = 1; i <= COLS; i++) {
          const x0 = (i - 1) * step, x1 = i * step;
          ctx.quadraticCurveTo(x0, H - hs[i - 1], (x0 + x1) / 2, H - (hs[i - 1] + hs[i]) / 2);
        }
        ctx.lineTo(W, H - hs[COLS]);
        ctx.lineTo(W, H);
        ctx.closePath();
        ctx.fillStyle = g;
        ctx.fill();
        // холодная кромка по гребню
        ctx.strokeStyle = cssVar('--w-drift-rim', 'rgba(255,255,255,.9)');
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      // комья снега из-под лопаты
      if (spray.current.length) {
        ctx.fillStyle = cssVar('--w-drift-top', '#ffffff');
        for (const p of spray.current) {
          ctx.globalAlpha = Math.max(0, p.life);
          ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.283); ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
    };
    drawRef.current = draw;
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(cv);
    // смена темы меняет цвета сугроба — перерисовать
    const mo = new MutationObserver(draw);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => { ro.disconnect(); mo.disconnect(); };
  }, [on]);

  useEffect(() => {
    levelRef.current = level;
    if (!cleaning) drawRef.current();
  }, [level, cleaning]);

  // ---------- уборка ----------
  const seq = w?.cleanSeq ?? 0;
  const seen = useRef(seq);
  const finishClean = w?.finishClean;
  useEffect(() => {
    if (seq === seen.current) return;
    seen.current = seq;
    if (!on || !finishClean) return;
    if (!moving) { finishClean(); return; } // без анимации — сразу чисто
    setCleaning(true);
  }, [seq, on, moving, finishClean]);

  useEffect(() => {
    if (!cleaning) return;
    const cv = driftRef.current, runner = runnerRef.current;
    if (!cv || !runner) return;
    let raf = 0;
    const t0 = performance.now();
    let lastT = t0;
    const W = cv.clientWidth;
    const H = cv.clientHeight;
    const step = W / COLS;
    const span = W + 120;
    const pass = Math.min(PASS_MAX_MS, Math.max(PASS_MIN_MS, span / RUN_PX_PER_MS));
    // Таймлайн: [до середины][перекур][от середины до края] = первый проход, затем обратный.
    // С перекуром каждая половина первого прохода — свой разгон и торможение (останавливается
    // плавно, а не на полном ходу); без перекура первый проход — одна дуга, как раньше.
    const brk = levelRef.current >= BREAK_MIN_LEVEL ? BREAK_MS : 0;
    const total = pass + brk + pass;
    let shown: typeof phase = 'run';
    const show = (p: typeof phase) => { if (p !== shown) { shown = p; setPhase(p); } };
    const frame = (now: number) => {
      const e = Math.min(total, now - t0);
      const dt = Math.min(50, now - lastT) / 16; lastT = now;
      const first = e < pass + brk;
      let x: number;
      let resting = false;
      if (!first) x = W + 60 - span * ease((e - pass - brk) / pass);
      else if (!brk) x = -60 + span * ease(e / pass);
      else if (e < pass / 2) x = -60 + (span / 2) * ease(e / (pass / 2));
      else if (e < pass / 2 + brk) { x = W / 2; resting = true; }
      else x = W / 2 + (span / 2) * ease((e - pass / 2 - brk) / (pass / 2));
      show(!resting ? 'run' : e - pass / 2 < brk * 0.5 ? 'smoke' : 'soon');
      runner.style.transform = `translateX(${x - 26}px) scaleX(${first ? 1 : -1})`;
      // первый проход снимает верх, обратный — всё до земли
      for (let i = 0; i <= COLS; i++) {
        const cx = i * step;
        if (first && cx < x) clear.current[i] = Math.min(clear.current[i], 0.4);
        if (!first && cx > x) clear.current[i] = 0;
      }
      // комья из-под лопаты, летят назад (на перекуре лопата стоит)
      const lv = levelRef.current;
      if (!resting && lv > 0.02 && Math.random() < 0.7) {
        const dir = first ? -1 : 1;
        spray.current.push({
          x: x + (first ? 22 : -22), y: H - 6 - Math.random() * 8,
          vx: dir * (1 + Math.random() * 2.2), vy: -(2 + Math.random() * 2.5), r: 1.5 + Math.random() * 2.5, life: 1,
        });
      }
      for (const p of spray.current) { p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 0.18 * dt; p.life -= 0.025 * dt; }
      spray.current = spray.current.filter(p => p.life > 0 && p.y < H + 5);
      drawRef.current();
      if (e < total) raf = requestAnimationFrame(frame);
      else {
        clear.current = Array(COLS + 1).fill(1);
        spray.current = [];
        show('run');
        finishClean?.();
        setCleaning(false);
      }
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [cleaning, finishClean]);

  // Пасхалка: бейдж «Дворник года» за 10 уборок.
  const cleans = w?.cleans ?? 0;
  const prevCleans = useRef(cleans);
  useEffect(() => {
    if (cleans === prevCleans.current) return;
    prevCleans.current = cleans;
    if (cleans === 10) {
      setToast('Бейдж «Дворник года» — 10 уборок сугроба!');
      const t = setTimeout(() => setToast(null), 5000);
      return () => clearTimeout(t);
    }
  }, [cleans]);

  if (!on) return null;
  const peek = level >= 0.7 && !cleaning;

  return (
    <>
      <canvas ref={snowRef} className="winter-snow" aria-hidden="true" />
      <div className="winter-drift" aria-hidden="true">
        {/* Монолитик выглядывает из большого сугроба (пасхалка п.4) */}
        {peek && (
          <img
            src="/brand/monolitik-head.png" alt="" width={58} height={30}
            className="winter-peek"
            style={{ bottom: `calc(${level * 94 * 0.8}% - 14px)` }}
          />
        )}
        <canvas ref={driftRef} className="winter-drift-canvas" />
        {cleaning && (
          <div ref={runnerRef} className={`winter-runner${phase === 'run' ? '' : ' is-break'}`}>
            {phase !== 'run' && (
              <>
                {/* пар изо рта — зима же */}
                <span className="winter-puff" />
                <span className="winter-puff" />
                <span className="winter-puff" />
                <span className="winter-bubble">{phase === 'smoke' ? 'перекур!' : 'щас, щас…'}</span>
              </>
            )}
            <div className="winter-runner-bob">
              <Monolitik pose="wink" size={52} animated={false} />
              <svg className="winter-runner-gear" viewBox="0 0 120 150" aria-hidden="true">
                {/* шарф */}
                <path d="M30 74 H90 V84 H30Z" fill="#c62f38" />
                <path d="M34 82 h12 v26 h-12z" fill="#c62f38" />
                <path d="M34 98h12M34 103h12" stroke="#fff" strokeWidth="2" />
                {phase === 'run' ? (
                  <>
                    {/* лопата: черенок и ковш у земли впереди */}
                    <path d="M96 96 L136 140" stroke="#8a5a2b" strokeWidth="6" strokeLinecap="round" />
                    <path d="M126 132 L158 132 L154 150 L130 150 Z" fill="#9aa5b1" stroke="#5f6b78" strokeWidth="2" />
                  </>
                ) : (
                  <>
                    {/* перекур: лопата воткнута в снег, Монолитик опирается на черенок */}
                    <path d="M104 98 L116 140" stroke="#8a5a2b" strokeWidth="6" strokeLinecap="round" />
                    <path d="M98 96 h14" stroke="#6e4620" strokeWidth="6" strokeLinecap="round" />
                    <path d="M106 138 L128 136 L130 152 L110 154 Z" fill="#9aa5b1" stroke="#5f6b78" strokeWidth="2" />
                  </>
                )}
              </svg>
            </div>
          </div>
        )}
      </div>
      {toast && <div className="winter-toast" role="status">{toast}</div>}
    </>
  );
}
