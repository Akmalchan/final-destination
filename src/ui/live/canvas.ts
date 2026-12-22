import { useEffect, useRef } from 'react';

/** Every colour the canvases use. live.css has the same values as --lv-* variables. */
export const K = { page: '#0a0a0b', panel: '#111113', ink: '#f2f2f3', ink2: '#c4c7cd', ink3: '#9a9ea7', line: 'rgba(255,255,255,.18)', faint: 'rgba(255,255,255,.08)', empty: 'rgba(255,255,255,.075)', red: '#e5534b', redText: '#f0716a', dead: '#8c3f3b', trouble: 'rgba(229,83,75,.10)' };
export type RGB = [number, number, number];
export const TONE: Record<'ok' | 'strained' | 'down', RGB> = { ok: [214, 215, 219], strained: [226, 184, 116], down: [229, 83, 75] };
export const rgb = (c: RGB, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
export const FONT = '"Inter Variable", system-ui, sans-serif';
export const stillMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const clock = (m: number) => { const x = clamp(Math.floor(m), 0, 1440); return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
export const int = (v: number) => Math.round(v).toLocaleString('en-US');
/** Short number: 940, 12.4k, 1.2M. */
export const short = (v: number) => (v >= 1e6 ? `${+(v / 1e6).toFixed(1)}M` : v >= 1e4 ? `${+(v / 1e3).toFixed(v >= 1e5 ? 0 : 1)}k` : int(v));
export const nice = (v: number) => { if (!(v > 0)) return 1; const p = 10 ** Math.floor(Math.log10(v)); for (const k of [1, 1.5, 2, 3, 5, 7.5, 10]) if (v <= k * p * 1.0001) return k * p; return 10 * p; };

export const font = (g: CanvasRenderingContext2D, size: number, weight = 500) => { g.font = `${weight} ${size}px ${FONT}`; };
export function text(g: CanvasRenderingContext2D, t: string, x: number, y: number, size: number, color: string, weight = 500, align: CanvasTextAlign = 'left') {
  font(g, size, weight); g.textAlign = align; g.textBaseline = 'alphabetic'; g.fillStyle = color; g.fillText(t, x, y);
}

export type Draw = (g: CanvasRenderingContext2D, w: number, h: number, dt: number, now: number) => boolean | void;

/** A canvas that fills its parent. `draw` runs on every change of `deps`, on resize, and each frame for as long as it returns true. */
export function useCanvas(draw: Draw, deps: unknown[]) {
  const ref = useRef<HTMLCanvasElement>(null);
  const fn = useRef(draw); fn.current = draw;
  const kick = useRef<() => void>(() => {});
  useEffect(() => {
    const c = ref.current!; const box = c.parentElement!;
    let raf = 0; let last = 0; let visible = true; let w = 0; let h = 0;
    const frame = (now: number) => {
      raf = 0;
      if (!visible || w < 2 || h < 2) { last = 0; return; }
      const r = Math.min(3, devicePixelRatio || 1);
      if (c.width !== Math.round(w * r) || c.height !== Math.round(h * r)) { c.width = Math.round(w * r); c.height = Math.round(h * r); }
      const g = c.getContext('2d')!; g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, w, h);
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 0; last = now;
      if (fn.current(g, w, h, dt, now / 1000)) raf = requestAnimationFrame(frame); else last = 0;
    };
    kick.current = () => { if (!raf) raf = requestAnimationFrame(frame); };
    const ro = new ResizeObserver(() => { w = box.clientWidth; h = box.clientHeight; kick.current(); }); ro.observe(box);
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) kick.current(); }); io.observe(box);
    document.fonts?.ready.then(() => kick.current());
    return () => { cancelAnimationFrame(raf); kick.current = () => {}; ro.disconnect(); io.disconnect(); };
  }, []);
  useEffect(() => { kick.current(); }, deps); // eslint-disable-line
  return ref;
}
