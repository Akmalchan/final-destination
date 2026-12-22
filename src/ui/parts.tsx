import { useEffect, useRef } from 'react';

export const Logo = () => <span className="logo"><b>Final Destination</b></span>;

/** Every fix we try is one square: it burns, or it survives. */
export function Futures({ total, list, best }: { total: number; list: { i: number; survived: boolean }[]; best: number | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const draw = () => {
      const c = ref.current; if (!c) return; const r = Math.min(2, devicePixelRatio || 1); const w = c.clientWidth; const h = c.clientHeight; if (!w || !h) return;
      c.width = w * r; c.height = h * r; const g = c.getContext('2d')!; g.scale(r, r);
      let cols = 1; while ((w / cols) * Math.ceil(total / cols) > h) cols++;
      const s = w / cols; const got = new Map(list.map((t) => [t.i, t.survived]));
      for (let i = 0; i < total; i++) {
        const x = (i % cols) * s; const y = Math.floor(i / cols) * s; const v = got.get(i);
        g.fillStyle = v === undefined ? 'rgba(255,255,255,.06)' : v ? '#8f9097' : '#3a1f1f';
        g.beginPath(); g.roundRect(x + 0.75, y + 0.75, s - 1.5, s - 1.5, 0); g.fill();
      }
      if (best !== null) { g.fillStyle = '#fff'; g.beginPath(); g.roundRect((best % cols) * s - 1.5, Math.floor(best / cols) * s - 1.5, s + 3, s + 3, 0); g.fill(); }
    };
    draw(); const ro = new ResizeObserver(draw); ro.observe(ref.current!); return () => ro.disconnect();
  }, [total, list, best]);
  return <canvas ref={ref} className="futures" role="img" aria-label={`${list.length} of ${total} fixes tried`} />;
}
