import type { Second } from '../sim/types.ts';
import type { Paint } from './player.ts';

/** Launch day as one chart: requests answered and requests failed, second by second. */
const smooth = (a: Second[], f: (s: Second) => number) => a.map((_, i) => { let sum = 0; let k = 0; for (let j = Math.max(0, i - 3); j <= Math.min(a.length - 1, i + 3); j++) { sum += f(a[j]); k++; } return sum / k; });
export const peak = (...runs: Second[][]) => Math.max(10, ...runs.flatMap((r) => smooth(r, (s) => s.ok + s.fallback + s.fail))) * 1.2;

export interface DayView { max: number; /** The run without the fix, as a dashed line. */ before: Second[] | null }
export function dayChart(view: () => DayView): Paint {
  return (g, w, h, sim) => {
    const { max, before } = view(); const { w: world, seconds: secs } = sim;
    const top = 36; const base = h - 34; const X = (t: number) => (w * t) / world.end; const Y = (v: number) => base - ((base - top) * v) / max;
    const x0 = X(world.launchAt); const x1 = X(world.launchEnd);
    const text = (t: string, x: number, y: number, color: string, weight = 500, align: CanvasTextAlign = 'left') => { g.font = `${weight} 16px "Inter Variable", system-ui, sans-serif`; g.textAlign = align; g.fillStyle = color; g.fillText(t, x, y); };
    g.fillStyle = 'rgba(255,255,255,.025)'; g.fillRect(x0, 0, x1 - x0, base);
    text('OpenAI launch', x0 + 14, 24, '#8b8c95');
    g.fillStyle = 'rgba(255,255,255,.06)'; for (let i = 1; i < 4; i++) g.fillRect(0, Math.round(base - ((base - top) * i) / 4), w, 1);
    g.fillStyle = 'rgba(255,255,255,.14)'; g.fillRect(0, base, w, 1);
    for (let t = 0; t <= world.launchEnd - world.launchAt; t += 30) text(`${t} s`, X(world.launchAt + t), h - 8, '#8a8b92', 500, 'center');

    const ok = smooth(secs, (s) => s.ok); const mid = smooth(secs, (s) => s.ok + s.fallback); const all = smooth(secs, (s) => s.ok + s.fallback + s.fail);
    const trace = (v: number[], s: Second[]) => v.forEach((y, i) => (i ? g.lineTo(X(s[i].t), Y(y)) : g.moveTo(X(s[i].t), Y(y))));
    const area = (lo: number[] | null, hi: number[], fill: string, line: string) => {
      if (secs.length < 2) return;
      g.beginPath(); trace(hi, secs); for (let i = secs.length - 1; i >= 0; i--) g.lineTo(X(secs[i].t), lo ? Y(lo[i]) : base); g.fillStyle = fill; g.fill();
      g.beginPath(); trace(hi, secs); g.strokeStyle = line; g.lineWidth = 2; g.lineJoin = 'round'; g.stroke();
    };
    if (secs.some((s) => s.fail)) area(mid, all, 'rgba(229,83,75,.28)', '#e5534b');
    if (secs.some((s) => s.fallback)) area(ok, mid, 'rgba(255,255,255,.07)', '#7c7d84');
    area(null, ok, 'rgba(255,255,255,.2)', '#f2f2f3');
    if (before) {
      g.setLineDash([5, 5]); g.beginPath(); trace(smooth(before, (s) => s.ok), before); g.strokeStyle = '#e5534b'; g.lineWidth = 2; g.stroke(); g.setLineDash([]);
      text('Before the fix', X(world.launchAt + 45), base - 14, '#f0716a', 600);
    }
    if (sim.diedAt !== null) {
      const x = X(sim.diedAt); g.fillStyle = '#ededf0'; g.fillRect(x, top, 1.5, base - top);
      const label = `Down after ${Math.round(sim.diedAt - world.launchAt)} s`; g.font = '600 16px "Inter Variable", system-ui, sans-serif'; const lw = g.measureText(label).width;
      g.beginPath(); g.roundRect(x, top, lw + 20, 30, 0); g.fill(); text(label, x + 10, top + 20.5, '#111216', 600);
    }
    return [];
  };
}
