import { useMemo } from 'react';
import { NODES, NODE_NAME, type Frame, type Limit, type Run } from '../../company/types.ts';
import { K, clamp, clock, font, int, nice, short, text, useCanvas } from './canvas.ts';

export type Series = 'online' | 'pagesOk' | 'failed' | 'sumLostMoney' | 'aiCalls' | 'tickets' | 'p95' | 'signups';
const format: Record<Series, (v: number) => string> = {
  online: int, failed: int, aiCalls: int, tickets: int, signups: int,
  pagesOk: (v) => `${v < 1 ? Math.min(99, Math.round(v * 100)) : 100}%`, sumLostMoney: (v) => `$${int(v)}`, p95: (v) => `${v < 10 ? v.toFixed(1) : int(v)} s`,
};
const usd = (v: number) => `$${int(v)}`;
const isBad: Partial<Record<Series, (f: Frame) => boolean>> = {
  pagesOk: (f) => f.pagesOk < 0.9, failed: (f) => f.failed > f.ok * 0.1 && f.failed > 1, sumLostMoney: (f) => f.sumLostMoney >= 1, p95: (f) => f.p95 > 3,
};

export function Chart({ run, minute, series, title, ghost, height = 200, from = 0, to = 1439 }: { run: Run | null; minute: number; series: Series; title: string; ghost?: Run | null; height?: number; from?: number; to?: number }) {
  /* Single minutes of page loads jump between 0 and 100%, so the line and the number are both a rolling average. */
  const avg = series === 'pagesOk' ? 10 : 1;
  const max = useMemo(() => {
    if (series === 'pagesOk') return 1; let m = 0;
    for (const r of [run, ghost]) if (r) for (let i = from; i <= to; i++) m = Math.max(m, r.frames[i][series]);
    return nice(m * 1.05);
  }, [run, ghost, series, from, to]);
  const now = clamp(Math.floor(minute), 0, 1439); const at = (r: Run, m: number) => { if (avg < 2) return r.frames[m]; let v = 0; const a = Math.max(0, m - avg + 1); for (let i = a; i <= m; i++) v += r.frames[i][series]; return { ...r.frames[m], [series]: v / (m - a + 1) }; }; const f = run ? at(run, now) : undefined; const bad = f ? !!isBad[series]?.(f) : false;

  const ref = useCanvas((g, w, h) => {
    const top = 6; const foot = h - 23; const X = (m: number) => ((m - from) / (to - from)) * w; const Y = (v: number) => foot - clamp(v / max, 0, 1) * (foot - top);
    /* trouble windows, from the day itself */
    if (run) for (const [[a, b], name] of [[run.launch.aiTrouble, 'OpenAI slow'], [run.launch.payTrouble, 'Payments down']] as const) {
      if (b <= a || b < from || a > to) continue; const x = X(Math.max(a, from)); const x2 = X(Math.min(b, to));
      g.fillStyle = K.trouble; g.fillRect(x, top, x2 - x, foot - top);
      font(g, 14); if (foot - top > 110 && x2 - x > g.measureText(name).width + 14) text(g, name, x + 7, top + (name === 'OpenAI slow' ? 18 : 38), 14, K.ink2);
    }
    for (const v of [0.5, 1]) { g.fillStyle = K.faint; g.fillRect(0, Math.round(Y(max * v)), w, 1); }
    g.fillStyle = K.line; g.fillRect(0, Math.round(foot), w, 1);
    const step = [30, 60, 120, 180, 240, 360, 720].find((s) => (s / (to - from)) * w > 64) ?? 1440;
    for (let m = Math.ceil(from / step) * step; m <= to + 1; m += step) {
      const x = X(m); g.fillStyle = K.line; g.fillRect(x, foot, 1, 5);
      text(g, clock(m), clamp(x, 0, w), h - 3, 14, K.ink3, 500, x < 20 ? 'left' : x > w - 20 ? 'right' : 'center');
    }
    if (!run) return;
    /* about one point per pixel: keep the worst minute, so short outages stay visible */
    const worst = series === 'pagesOk' ? Math.min : Math.max; const per = Math.max(1, Math.floor((to - from) / w));
    const points = (r: Run, end: number) => { const out: [number, number, boolean][] = []; for (let m = from; m <= end; m += per) { let v = at(r, m)[series]; let b = false; for (let j = m; j < Math.min(end + 1, m + per); j++) { const q = at(r, j); v = worst(v, q[series]); b ||= !!isBad[series]?.(q); } out.push([X(m), Y(v), b]); } return out; };
    if (ghost) { g.setLineDash([4, 4]); g.strokeStyle = K.red; g.globalAlpha = 0.85; g.lineWidth = 1.5; g.beginPath(); points(ghost, to).forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); g.setLineDash([]); g.globalAlpha = 1; }
    const p = points(run, Math.min(now, to)); if (!p.length) return; const tint = (b: boolean) => (b ? K.red : K.ink);
    for (const b of [false, true]) { g.globalAlpha = b ? 0.32 : 0.22; g.fillStyle = tint(b); g.beginPath(); for (let i = 1; i < p.length; i++) if (p[i][2] === b) { const [ax, ay] = p[i - 1]; const [bx, by] = p[i]; g.moveTo(ax, foot); g.lineTo(ax, ay); g.lineTo(bx, by); g.lineTo(bx, foot); } g.fill(); }
    g.globalAlpha = 1; g.lineWidth = 2; g.lineJoin = 'round'; let i = 1;
    while (i < p.length) { const b = p[i][2]; g.strokeStyle = tint(b); g.beginPath(); g.moveTo(p[i - 1][0], p[i - 1][1]); while (i < p.length && p[i][2] === b) { g.lineTo(p[i][0], p[i][1]); i++; } g.stroke(); }
    if (series === 'sumLostMoney') for (const v of [0.5, 1]) text(g, usd(max * v), 0, Y(max * v) + 17, 14, K.ink3);
    if (ghost && series === 'sumLostMoney') {
      const v = ghost.frames[now][series]; const gx = clamp(X(now), 4, w - 4); const gy = Y(v); const mine = p[p.length - 1][1]; const t = `${usd(v)} before`; font(g, 14, 600); const right = gx + 12 + g.measureText(t).width < w;
      let ty = gy - 9; if (Math.abs(ty - 5 - mine) < 16) ty = gy <= mine ? mine - 20 : mine + 26;
      g.fillStyle = K.red; g.beginPath(); g.arc(gx, gy, 3.5, 0, 7); g.fill(); text(g, t, right ? gx + 9 : gx - 9, clamp(ty, 14, foot - 6), 14, K.redText, 600, right ? 'left' : 'right');
    }
    const [x, y, b] = p[p.length - 1]; const ex = clamp(x, 4, w - 4); g.fillStyle = K.page; g.beginPath(); g.arc(ex, y, 6, 0, 7); g.fill(); g.fillStyle = tint(b); g.beginPath(); g.arc(ex, y, 3.5, 0, 7); g.fill();
  }, [run, minute, series, ghost, from, to, max, avg]);

  return (
    <figure className="lv-chart" style={{ height }}>
      <figcaption><span>{title}{avg > 1 && <small>{avg} min average</small>}</span><b className={bad ? 'is-bad' : ''}>{f ? format[series](f[series]) : '–'}</b></figcaption>
      <div className="lv-plot"><canvas ref={ref} role="img" aria-label={`${title}, ${f ? format[series](f[series]) : 'not ready'} at ${clock(now)}`} /></div>
    </figure>
  );
}

const mix = (a: number[], b: number[], t: number) => `rgb(${a.map((x, i) => Math.round(x + (b[i] - x) * t)).join(',')})`;
export function HeatDay({ run, minute }: { run: Run; minute?: number }) {
  /* One pixel per minute, painted once; the page only stretches it. */
  const art = useMemo(() => {
    const c = document.createElement('canvas'); c.width = 1440; c.height = 18; const g = c.getContext('2d')!;
    NODES.forEach((n, y) => run.frames.forEach((f, x) => {
      const s = f.nodes[n]; const t = clamp(s.load, 0, 1);
      g.fillStyle = s.health === 'down' ? mix([140, 52, 47], [229, 83, 75], t) : s.health === 'strained' ? mix([110, 88, 54], [226, 184, 116], t) : mix([24, 24, 27], [214, 215, 219], t);
      g.fillRect(x, y * 3, 1, 3); // three rows each, so stretching never mixes two parts
    }));
    return c;
  }, [run]);
  const ref = useCanvas((g, w, h) => {
    const left = 88; const top = minute === undefined ? 0 : 26; const foot = h - 26; const rh = (foot - top) / 6; const W = w - left - 1; const X = (m: number) => left + (m / 1440) * W;
    g.imageSmoothingEnabled = W < 1440;
    NODES.forEach((n, i) => { const y = top + i * rh; text(g, NODE_NAME[n], 0, y + rh / 2 + 5, 15, K.ink2, 550); g.drawImage(art, 0, i * 3 + 1, 1440, 1, left, y + 1.5, W, rh - 3); });
    for (let m = 0; m <= 1440; m += 240) text(g, clock(m), X(m), h - 5, 14, K.ink3, 500, m === 0 ? 'left' : m === 1440 ? 'right' : 'center');
    if (minute !== undefined) {
      const x = X(minute); g.fillStyle = 'rgba(10,10,11,.72)'; g.fillRect(x, top, left + W - x + 1, foot - top);
      g.fillStyle = K.ink; g.fillRect(x - 1, top - 4, 2, foot - top + 6); text(g, clock(minute), clamp(x, left + 20, w - 22), 16, 15, K.ink, 650, 'center');
    }
  }, [art, minute]);
  return <div className="lv-heat"><canvas ref={ref} role="img" aria-label="How full each part is through the day" /></div>;
}

export function LimitCurve({ limit, now }: { limit: Limit; now: number }) {
  const ref = useCanvas((g, w, h) => {
    const pts = [...limit.curve].sort((a, b) => a.visitors - b.visitors); const max = Math.max(now * 1.08, limit.visitors * 1.25, pts.at(-1)?.visitors ?? 1);
    const left = 50; const right = w - 6; const top = 62; const foot = h - 28; const X = (v: number) => left + (v / max) * (right - left); const Y = (p: number) => foot - p * (foot - top);
    for (const p of [0, 0.5, 1]) { g.fillStyle = p ? K.faint : K.line; g.fillRect(left, Math.round(Y(p)), right - left, 1); text(g, `${p * 100}%`, left - 10, Y(p) + 5, 14, K.ink3, 500, 'right'); }
    const step = nice(max / Math.max(2, Math.floor(w / 150))); const L = X(limit.visitors);
    for (let v = 0; v <= max; v += step) text(g, short(v), X(v), h - 5, 14, K.ink3, 500, v ? (X(v) > w - 24 ? 'right' : 'center') : 'left');
    const line = [{ visitors: 0, pagesOk: 1 }, ...pts.filter((p) => p.visitors > 0)];
    for (const [a, b, c] of [[left, L, K.ink], [L, w, K.red]] as const) {
      g.save(); g.beginPath(); g.rect(a, 0, Math.max(0, b - a), h); g.clip(); g.beginPath(); line.forEach((p, i) => (i ? g.lineTo(X(p.visitors), Y(p.pagesOk)) : g.moveTo(X(p.visitors), Y(p.pagesOk)))); g.strokeStyle = c; g.lineWidth = 2.5; g.lineJoin = 'round'; g.stroke();
      g.lineTo(X(line.at(-1)!.visitors), foot); g.lineTo(left, foot); g.globalAlpha = 0.2; g.fillStyle = c; g.fill(); g.restore();
    }
    const mark = (x: number, big: string, small: string, c: string, tc: string, y: number, dash: boolean) => {
      g.strokeStyle = c; g.lineWidth = 1.5; g.setLineDash(dash ? [4, 4] : []); g.beginPath(); g.moveTo(x, y + 7); g.lineTo(x, foot); g.stroke(); g.setLineDash([]);
      font(g, 22, 650); const bw = g.measureText(big).width; font(g, 15); const tx = clamp(x - 1, left, Math.max(left, w - bw - 11 - g.measureText(small).width));
      text(g, big, tx, y, 22, tc, 650); text(g, small, tx + bw + 7, y, 15, K.ink2);
    };
    mark(L, int(limit.visitors), 'a day, then it breaks', K.red, K.redText, 20, false); mark(X(now), int(now), 'your launch', K.ink2, K.ink, 50, true);
  }, [limit, now]);
  return <figure className="lv-limit"><figcaption><span>Pages that load, by visitors a day</span></figcaption><div className="lv-plot"><canvas ref={ref} role="img" aria-label={`Breaks above ${int(limit.visitors)} visitors a day`} /></div></figure>;
}
