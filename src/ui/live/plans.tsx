import { useRef } from 'react';
import { type PlanScore, type SearchResult } from '../../company/types.ts';
import { K, clamp, font, int, nice, short, stillMotion, text, useCanvas } from './canvas.ts';

const usd = (v: number) => `$${short(v)}`;
interface Mem { key: string; taken: Set<number>; spot: Map<number, [number, number]>; shown: Map<number, { x: number; y: number; born: number }> }
/** Free cells around a point, nearest first. Sideways is cheaper than up or down, so the money axis stays close to true. */
const NEAR = (() => { const o: [number, number, number][] = []; for (let y = -30; y <= 30; y++) for (let x = -70; x <= 70; x++) o.push([x, y, Math.hypot(x, y * 3)]); return o.sort((a, b) => a[2] - b[2] || a[1] - b[1] || a[0] - b[0]); })();

export function PlanCloud({ scores, total, winner }: { scores: PlanScore[]; total: number; winner: number | null }) {
  const mem = useRef<Mem>({ key: '', taken: new Set(), spot: new Map(), shown: new Map() });
  const lived = scores.reduce((n, s) => n + (s.survived ? 1 : 0), 0);
  const ref = useCanvas((g, w, h, dt, now) => {
    const M = mem.current; const still = stillMotion(); const left = 62; const foot = h - 32; const top = 30; const right = w - 6;
    let mx = 0; let my = 0; for (const s of scores) { mx = Math.max(mx, s.extraCost); my = Math.max(my, s.lostMoney); }
    const xMax = mx > 0 ? nice(mx) : 0; const yMax = nice(my); const cell = Math.floor(clamp(Math.sqrt(((right - left) * (foot - top)) / Math.max(200, total) / 3), 6, 14));
    /* Plans often share a few prices. Then each price gets its own lane, as wide as its share of the plans, so nothing hides. */
    const count = new Map<number, number>(); for (const s of scores) count.set(s.extraCost, (count.get(s.extraCost) ?? 0) + 1);
    const prices = [...count.keys()].sort((a, b) => a - b); const lanes = prices.length > 1 && prices.length <= 6; const lane = new Map<number, [number, number]>();
    if (lanes) { const part = prices.map((p) => Math.max(0.12, Math.round((count.get(p)! / scores.length) * 10) / 10)); const all = part.reduce((a, b) => a + b, 0); let x = left; prices.forEach((p, i) => { const wide = (part[i] / all) * (right - left); lane.set(p, [x + 10, x + wide - 10]); x += wide; }); }
    const X = (v: number) => lanes ? (lane.get(v)![0] + lane.get(v)![1]) / 2 : left + 40 + (xMax ? v / xMax : 0.45) * (right - left - 90); const Y = (v: number) => foot - cell * 0.6 - Math.sqrt(clamp(v / yMax, 0, 1)) * (foot - top - cell * 1.2);
    /* axes; money is on a square-root scale so the good plans do not squash together */
    for (const v of [0, yMax / 4, yMax]) { const y = v ? Y(v) : foot; g.fillStyle = v ? K.faint : K.line; g.fillRect(left, Math.round(y), right - left, 1); text(g, usd(v), left - 10, y + 5, 14, K.ink3, 500, 'right'); }
    text(g, 'Money lost', 0, 14, 14, K.ink2, 600);
    if (lanes) prices.forEach((p, i) => { const [a, b] = lane.get(p)!; if (i) { g.fillStyle = K.faint; g.fillRect(Math.round(a - 10), top, 1, foot - top); } const t = `${p ? `+${usd(p)}` : '$0'} extra`; font(g, 14, 550); text(g, g.measureText(t).width < b - a + 16 ? t : p ? `+${usd(p)}` : '$0', (a + b) / 2, h - 8, 14, K.ink2, 550, 'center'); });
    else if (xMax) { for (const v of [0, xMax / 2, xMax]) text(g, `+${usd(v)}`, X(v), h - 8, 14, K.ink3, 500, 'center'); text(g, 'Extra cost', X(xMax * 0.75), h - 8, 14, K.ink2, 600, 'center'); } else text(g, 'No extra cost', X(0), h - 8, 14, K.ink2, 600, 'center');

    const key = [w, h, xMax, yMax, cell, ...[...lane.values()].flat().map(Math.round)].join(); const cols = Math.floor((right - left) / cell); const rows = Math.floor((foot - top) / cell);
    if (scores.length < M.shown.size) M.shown = new Map();
    if (M.key !== key || scores.length < M.spot.size) { M.key = key; M.taken = new Set(); M.spot = new Map(); }
    let late = 0; let busy = false; const added = Math.max(1, scores.length - M.shown.size); const win = winner === null ? undefined : scores.find((s) => s.plan.id === winner);
    for (const s of scores) {
      const id = s.plan.id; let at = M.spot.get(id);
      if (!at) {
        const cx = Math.round((X(s.extraCost) - left) / cell - 0.5); const cy = Math.round((foot - Y(s.lostMoney)) / cell - 0.5); at = [X(s.extraCost), Y(s.lostMoney)];
        const band = lane.get(s.extraCost); const lo = band ? Math.ceil((band[0] - left) / cell) : 0; const hi = band ? Math.floor((band[1] - left) / cell) : cols;
        for (const [dx, dy] of NEAR) { const x = cx + dx; const y = cy + dy; if (x < lo || x >= hi || x < 0 || y < 0 || x >= cols || y >= rows || M.taken.has(y * 4096 + x)) continue; M.taken.add(y * 4096 + x); at = [left + (x + 0.5) * cell, foot - (y + 0.5) * cell]; break; }
        M.spot.set(id, at);
      }
      let d = M.shown.get(id); if (!d) { d = { x: at[0], y: at[1], born: still ? now - 9 : now + (late++ / added) * Math.min(0.5, added * 0.012) }; M.shown.set(id, d); }
      const k = still ? 1 : 1 - Math.exp(-dt * 8); d.x += (at[0] - d.x) * k; d.y += (at[1] - d.y) * k;
      const p = clamp((now - d.born) / 0.35, 0, 1); const e = 1 - (1 - p) ** 3; if (p < 1 || Math.abs(d.x - at[0]) + Math.abs(d.y - at[1]) > 0.3) busy = true; if (p <= 0) continue;
      g.globalAlpha = e; g.fillStyle = s.survived ? K.ink : K.dead; g.beginPath(); g.arc(d.x, d.y - (1 - e) * 16, cell * 0.38, 0, 7); g.fill();
    }
    g.globalAlpha = 1;
    const d = win && M.shown.get(win.plan.id);
    if (win && d) {
      const r = cell * 0.38 + 5; g.strokeStyle = K.page; g.lineWidth = 7; g.beginPath(); g.arc(d.x, d.y, r, 0, 7); g.stroke(); g.strokeStyle = K.ink; g.lineWidth = 2.5; g.stroke();
      const label = `Best plan, ${win.extraCost > 0 ? `+${usd(win.extraCost)}` : 'no extra cost'}`; font(g, 15, 600); const lw = g.measureText(label).width + 22;
      const ly = clamp(d.y - Math.max(50, (foot - top) * 0.3), top + 16, foot - 40); const lx = clamp(d.x + 26, left, w - lw);
      g.strokeStyle = K.ink; g.lineWidth = 1.5; g.beginPath(); g.moveTo(d.x + r * 0.7, d.y - r * 0.7); g.lineTo(lx + 10, ly + 14); g.stroke();
      g.fillStyle = K.ink; g.beginPath(); g.roundRect(lx, ly - 16, lw, 32, 3); g.fill(); text(g, label, lx + 11, ly + 5, 15, K.page, 600);
    }
    g.globalAlpha = 1;
    return busy;
  }, [scores, scores.length, total, winner]);
  return (
    <figure className="lv-cloud">
      <figcaption><span><b>{int(scores.length)}</b> of {int(total)} plans tried</span><span className="lv-key"><i className="is-ok" />{lived} survive<i className="is-dead" />{scores.length - lived} fail</span></figcaption>
      <div className="lv-plot"><canvas ref={ref} role="img" aria-label={`${scores.length} plans tried, ${lived} survive`} /></div>
    </figure>
  );
}

export function Finalists({ result }: { result: SearchResult }) {
  const win = result.winner?.plan.id; const base = result.winner?.plan.changes.map((c) => c.label) ?? [];
  return (
    <div className="lv-final">
      {result.finalists.map((f, r) => {
        const ok = f.lived.filter(Boolean).length; const all = f.plan.changes.map((c) => c.label); const has = f.plan.id !== win && base.length > 0 && base.every((b) => all.includes(b)); const more = all.filter((c) => !base.includes(c));
        const name = !all.length ? 'No change' : has && more.length ? `Also: ${more.join(', ')}` : all.join(', ');
        return (
          <div key={f.plan.id} className={`lv-final__row ${f.plan.id === win ? 'is-win' : ''}`}>
            <span className="lv-final__name" title={name}>{name}</span>
            <span className="lv-final__cells" role="img" aria-label={`Survived ${ok} of ${f.lived.length} random crowds`}>{f.lived.map((v, i) => <i key={i} className={v ? 'is-ok' : ''} style={{ animationDelay: `${r * 60 + i * 35}ms` }} />)}</span>
            <b>{ok} of {f.lived.length}</b>
          </div>
        );
      })}
      <p>One square is one random crowd. Filled means it survived.</p>
    </div>
  );
}
