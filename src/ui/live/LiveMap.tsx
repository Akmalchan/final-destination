import { useMemo, useRef } from 'react';
import { LINKS, NODES, NODE_NAME, type Frame, type NodeId, type Run } from '../../company/types.ts';
import { K, TONE, clamp, font, int, rgb, short, stillMotion, text, useCanvas, type RGB } from './canvas.ts';

type Box = { x: number; y: number; w: number; h: number };
type Pt = [number, number];

/** The number each part shows, and what it counts. */
const VALUE: Record<NodeId, (f: Frame) => number> = {
  visitors: (f) => f.online, web: (f) => f.nodes.web.rate, db: (f) => f.nodes.db.load * 100, ai: (f) => f.nodes.ai.rate, pay: (f) => f.nodes.pay.rate, support: (f) => f.nodes.support.queue,
};
const UNIT: Record<NodeId, string> = { visitors: 'online', web: 'requests a minute', db: 'of connections used', ai: 'answers a minute', pay: 'payments a minute', support: 'waiting' };
const BRIEF: Record<NodeId, string> = { visitors: 'online', web: 'a minute', db: 'used', ai: 'a minute', pay: 'a minute', support: 'waiting' };
/** The word follows the colour on screen, so it cannot flicker when a part flips every minute. */
const word = (trouble: number) => (trouble > 0.75 ? 'Down' : trouble > 0.25 ? 'Strained' : '');
const TALL: NodeId[] = ['web', 'db'];

interface Ease { load: number; queue: number; rate: number; value: number; trouble: number; tone: RGB }
interface Dot { link: number; p: number; side: number; back: boolean; bad: boolean }
interface Mem { ease: Record<NodeId, Ease> | null; bad: number; run: Run | null; dots: Dot[]; owed: number[]; n: number }

/** Top row: support, OpenAI, payments. Below them: visitors, servers, database. */
function layout(w: number, h: number) {
  const pad = 2; const gap = clamp(w * 0.115, 70, 150); const unit = (w - pad * 2 - gap * 2) / 3.05;
  const cw = [unit * 0.95, unit * 1.1, unit]; const cx = [pad, pad + cw[0] + gap, pad + cw[0] + cw[1] + gap * 2];
  const top = clamp(h * 0.25, 90, 120); const vgap = clamp(h * 0.155, 48, 84); const y2 = pad + top + vgap; const tall = h - pad - y2;
  const short = (i: number): Box => ({ x: cx[i], y: pad, w: cw[i], h: top }); const big = (i: number): Box => ({ x: cx[i], y: y2, w: cw[i], h: tall });
  const box: Record<NodeId, Box> = { support: short(0), ai: short(1), pay: short(2), visitors: big(0), web: big(1), db: big(2) };
  const mid = y2 + tall * 0.55;
  const ends: Record<string, Pt[]> = {
    web: [[cx[0] + cw[0] + 6, mid], [cx[1] - 8, mid]], db: [[cx[1] + cw[1] + 6, mid], [cx[2] - 8, mid]],
    ai: [[cx[1] + cw[1] / 2, y2 - 6], [cx[1] + cw[1] / 2, pad + top + 8]], support: [[cx[0] + cw[0] / 2, y2 - 2], [cx[0] + cw[0] / 2, pad + top + 8]],
    pay: [[cx[1] + cw[1] + 6, y2 + 26], [cx[1] + cw[1] + gap * 0.4, y2 + 26], [cx[1] + cw[1] + gap * 0.4, pad + top / 2], [cx[2] - 8, pad + top / 2]],
  };
  const path = LINKS.map(([, b]) => {
    const pts = ends[b]; const len = pts.slice(1).map((p, i) => Math.abs(p[0] - pts[i][0]) + Math.abs(p[1] - pts[i][1]));
    return { pts, len, total: len.reduce((s, x) => s + x, 0) };
  });
  return { box, path, gap, vgap };
}
type Path = ReturnType<typeof layout>['path'][number];
function along(p: Path, t: number, side: number): Pt {
  let d = clamp(t, 0, 1) * p.total;
  for (let i = 0; i < p.len.length; i++) {
    if (d <= p.len[i] || i === p.len.length - 1) {
      const [ax, ay] = p.pts[i]; const [bx, by] = p.pts[i + 1]; const k = p.len[i] ? d / p.len[i] : 0; const flat = ay === by;
      return [ax + (bx - ax) * k + (flat ? 0 : side), ay + (by - ay) * k + (flat ? side : 0)];
    }
    d -= p.len[i];
  }
  return p.pts[0];
}

/** Squares that fill a box, as many as fit at about `want` px. */
function cells(b: Box, want: number, max: number) {
  let s = want; while (Math.floor(b.w / s) * Math.floor(b.h / s) > max) s++;
  const cols = Math.max(1, Math.floor(b.w / s)); const rows = Math.max(1, Math.floor(b.h / s)); const cw = b.w / cols; const ch = Math.min(cw, b.h / rows);
  return { cols, rows, cw, ch, n: cols * rows };
}

/** `run` null draws the parts with no numbers: the resting state while a run is being computed. */
export function MapCanvas({ run, minute, playing, focus }: { run: Run | null; minute: number; playing: boolean; focus?: NodeId | null }) {
  const mem = useRef<Mem>({ ease: null, bad: 0, run: null, dots: [], owed: LINKS.map(() => 0), n: 0 });
  const peak = useMemo(() => { let rate = 1; let online = 1; if (run) for (const f of run.frames) { online = Math.max(online, f.online); for (const n of NODES) rate = Math.max(rate, f.nodes[n].rate); } return { rate, online }; }, [run]);
  const f = run ? run.frames[clamp(Math.floor(minute), 0, run.frames.length - 1)] : null;

  const ref = useCanvas((g, w, h, dt) => {
    const M = mem.current; const L = layout(w, h); const still = stillMotion();

    /* ease every number towards this minute, so nothing jumps */
    const goal = (n: NodeId): Ease => {
      const s = f!.nodes[n];
      return { load: clamp(s.load, 0, 1), queue: s.queue, rate: s.rate, value: VALUE[n](f!), tone: TONE[s.health], trouble: s.health === 'down' ? 1 : s.health === 'strained' ? 0.5 : 0 };
    };
    let moving = false; const badGoal = f ? clamp(1 - f.pagesOk, 0, 1) : 0;
    if (!f) { M.ease = null; M.dots = []; M.bad = 0; }
    else if (!M.ease || M.run !== run || still) { M.ease = Object.fromEntries(NODES.map((n) => [n, goal(n)])) as Record<NodeId, Ease>; M.bad = badGoal; if (M.run !== run) M.dots = []; }
    else {
      const k = 1 - Math.exp(-dt * 7); const slow = 1 - Math.exp(-dt * 2.6); M.bad += (badGoal - M.bad) * slow; if (Math.abs(badGoal - M.bad) > 0.004) moving = true;
      for (const n of NODES) {
        const e = M.ease[n]; const t = goal(n);
        for (const key of ['load', 'queue', 'rate', 'value', 'trouble'] as const) { const d = t[key] - e[key]; if (Math.abs(d) > 0.004 * Math.max(1, Math.abs(t[key]))) { e[key] += d * (key === 'trouble' ? slow : k); moving = true; } else e[key] = t[key]; }
        e.tone = e.tone.map((c, i) => c + (t.tone[i] - c) * slow) as RGB;
      }
    }
    M.run = run;
    const E = M.ease;

    /* thin arrows */
    L.path.forEach((p, i) => {
      const [a, b] = LINKS[i]; const e = E?.[b]; const hot = !!e && e.trouble > 0.75;
      g.globalAlpha = focus && focus !== a && focus !== b ? 0.4 : 1; g.strokeStyle = g.fillStyle = hot ? 'rgba(229,83,75,.6)' : 'rgba(255,255,255,.24)'; g.lineWidth = 1.5;
      g.beginPath(); p.pts.forEach(([x, y], j) => (j ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke();
      const [x, y] = p.pts[p.pts.length - 1]; const [ox, oy] = p.pts[p.pts.length - 2]; const t = Math.atan2(y - oy, x - ox);
      g.beginPath(); g.moveTo(x + Math.cos(t) * 5, y + Math.sin(t) * 5); g.lineTo(x + Math.cos(t + 2.5) * 9, y + Math.sin(t + 2.5) * 9); g.lineTo(x + Math.cos(t - 2.5) * 9, y + Math.sin(t - 2.5) * 9); g.fill(); g.globalAlpha = 1;
    });

    /* traffic: the number of dots follows the rate; the ones that fail turn back in red */
    if (E && f) {
      const failShare = (n: NodeId) => (n === 'web' ? M.bad : f.nodes[n].health === 'down' ? 0.8 : f.nodes[n].health === 'strained' ? 0.12 : 0);
      const share = (n: NodeId) => Math.sqrt(clamp(E[n].rate / peak.rate, 0, 1)); const spread = 9;
      if (still || (!playing && !M.dots.length)) {
        M.dots = [];
        LINKS.forEach(([, b], i) => { const n = Math.round(12 * share(b)); for (let j = 0; j < n; j++) M.dots.push({ link: i, p: (j + 0.5) / n, side: (((j * 37) % 11) / 5 - 1) * spread, back: false, bad: failShare(b) > ((j * 7) % 10) / 10 }); });
      } else if (playing) {
        LINKS.forEach(([, b], i) => {
          if (E[b].rate <= 0.01) return;
          M.owed[i] += dt * (0.7 + 20 * share(b));
          while (M.owed[i] >= 1) { M.owed[i]--; M.n++; if (M.dots.length < 280) M.dots.push({ link: i, p: 0, side: ((M.n * 0.618) % 1 * 2 - 1) * spread, back: false, bad: false }); }
        });
        M.dots = M.dots.filter((d) => {
          d.p += (d.back ? -0.8 : 1) * dt * (120 / Math.max(70, L.path[d.link].total));
          if (!d.back && d.p >= 1) { M.n++; if ((M.n * 0.618) % 1 < failShare(LINKS[d.link][1])) { d.back = d.bad = true; d.p = 1; return true; } return false; }
          return !(d.back && d.p <= 0.1);
        });
        moving = true;
      }
      for (const d of M.dots) {
        const [x, y] = along(L.path[d.link], d.p, d.side); const b = LINKS[d.link][1];
        g.globalAlpha = clamp(Math.min(d.p * 8, d.back ? (d.p - 0.1) * 6 : 1), 0, 1); g.fillStyle = d.bad ? K.red : b === 'ai' ? '#a3a6ad' : K.ink;
        g.beginPath(); g.arc(x, y, 3.2, 0, 7); g.fill();
      }
      g.globalAlpha = 1;
    }

    /* waiting lines, stacked in front of the part they wait for */
    if (E) for (const n of ['web', 'support', 'ai', 'db', 'pay'] as NodeId[]) {
      const q = E[n].queue; if (q < 0.5) continue;
      const p = L.path[LINKS.findIndex(([, b]) => b === n)]; const [ex, ey] = p.pts[p.pts.length - 1]; const up = n === 'ai' || n === 'support'; const pitch = 7;
      const across = up ? 13 : 9; const deep = Math.max(1, Math.floor((up ? L.vgap - 26 : n === 'pay' ? L.gap * 0.6 - 16 : L.gap - 34) / pitch));
      const count = Math.min(across * deep, Math.ceil(q <= 20 ? q : 20 * (q / 20) ** 0.42)); const used = Math.ceil(count / across);
      g.fillStyle = K.page; const half = (across * pitch) / 2 + 1; if (up) g.fillRect(ex - half, ey - 4, half * 2, used * pitch + 6); else g.fillRect(ex - used * pitch - 1, ey - half, used * pitch + 6, half * 2);
      g.fillStyle = rgb(E[n].tone);
      for (let i = 0; i < count; i++) { const c = Math.floor(i / across); const r = i % across; const o = (r % 2 ? (r + 1) / 2 : -r / 2) * pitch; if (up) g.fillRect(ex + o - 2.5, ey - 2 + c * pitch, 5, 5); else g.fillRect(ex - 2 - c * pitch, ey + o - 2.5, 5, 5); }
      if (n === 'support') continue; // its big number already says how many wait
      const label = `${short(q)} waiting`; const tone = n && E[n].trouble > 0.75 ? K.redText : K.ink2;
      if (up) text(g, label, ex + half + 6, ey + 12, 14, tone, 600); else text(g, label, ex + 4, ey + (n === 'pay' ? half + 14 : -half - 8), 14, tone, 600, 'right');
    }

    /* the six parts */
    for (const n of NODES) {
      const b = L.box[n]; const e = E?.[n]; const px = n === 'visitors' ? 4 : b.w < 180 ? 12 : 16; const tall = TALL.includes(n) || n === 'visitors';
      const hot = !!e && e.trouble > 0.75; const dim = focus && focus !== n ? 0.45 : 1; g.globalAlpha = dim;
      if (n !== 'visitors') {
        g.fillStyle = hot ? '#171112' : K.panel; g.beginPath(); g.roundRect(b.x, b.y, b.w, b.h, 3); g.fill();
        g.strokeStyle = focus === n ? K.ink : e && e.trouble > 0.05 ? rgb(e.tone, 0.75) : K.line; g.lineWidth = 1.25; g.stroke();
      }
      const s1 = tall && b.h > 170 && b.w > 225 ? 19 : 16; const y1 = b.y + (tall ? 29 : 25); text(g, NODE_NAME[n], b.x + px, y1, s1, K.ink, 600);
      if (e && word(e.trouble) && n !== 'visitors') text(g, word(e.trouble), b.x + b.w - px, y1, 14, hot ? K.redText : rgb(e.tone), 600, 'right');
      const v = !e ? '–' : n === 'db' ? `${Math.round(e.value)}%` : b.w < 200 ? short(e.value) : int(e.value); const s2 = tall && b.h > 170 ? 26 : 22; const y2 = y1 + s2 + 5;
      text(g, v, b.x + px, y2, s2, e ? (hot ? K.redText : K.ink) : K.ink3, 600);
      const vw = g.measureText(v).width; const room = b.w - px * 2 - vw - 7; font(g, 14); const unit = [UNIT[n], BRIEF[n]].find((u) => g.measureText(u).width <= room);
      if (unit) text(g, unit, b.x + px + vw + 7, y2, 14, K.ink2);

      /* squares that fill up: how full this part is. For visitors, people. */
      const area: Box = { x: b.x + px, y: y2 + (tall ? 16 : 12), w: b.w - px * 2, h: 0 }; area.h = b.y + b.h - (n === 'visitors' ? 2 : tall ? 14 : 12) - area.y;
      if (area.h < 6) { g.globalAlpha = 1; continue; }
      if (n === 'visitors') {
        const cw = clamp(Math.sqrt((area.w * area.h) / 42), 20, 30); const cols = Math.floor(area.w / cw); const rows = Math.max(1, Math.floor(area.h / (cw * 1.25))); const all = cols * rows; const here = e ? Math.max(1, (e.value / peak.online) * all) : 0; const u = cw / 24;
        for (let i = 0; i < all; i++) {
          const k = clamp(here - i, 0, 1); const x = area.x + (i % cols) * (area.w / cols) + cw / 2 - 2; const y = area.y + Math.floor(i / cols) * cw * 1.25 + 6 * u;
          const angry = k > 0 && ((i * 0.618) % 1) < M.bad; g.globalAlpha = dim * (k > 0 ? 0.3 + 0.7 * k : 1); g.fillStyle = k <= 0 ? K.empty : angry ? K.red : i % 5 === 2 ? '#a3a6ad' : K.ink;
          g.beginPath(); g.arc(x, y, 5.2 * u, 0, 7); g.fill(); g.beginPath(); g.roundRect(x - 7.6 * u, y + 6.6 * u, 15.2 * u, 12 * u, [7 * u, 7 * u, 2, 2]); g.fill();
        }
      } else {
        const c = cells(area, n === 'web' ? 15 : n === 'db' ? 24 : Math.min(13, area.h), n === 'web' ? 200 : n === 'db' ? 60 : 60); const on = (e?.load ?? 0) * c.n; const rows = tall ? c.rows : 1; const n1 = tall ? c.n : c.cols;
        for (let i = 0; i < n1; i++) {
          const x = area.x + (i % c.cols) * c.cw; const y = area.y + Math.floor(i / c.cols) * (tall ? area.h / rows : 0); const cwi = c.cw - (n === 'db' ? 5 : 3); const chi = Math.min(tall ? area.h / rows - (n === 'db' ? 5 : 3) : 10, 60);
          g.globalAlpha = dim; g.fillStyle = K.empty; g.fillRect(x, y, cwi, chi);
          const part = clamp((tall ? on : (e?.load ?? 0) * n1) - i, 0, 1); if (e && part > 0.02) { g.globalAlpha = dim * part; g.fillStyle = rgb(e.tone); g.fillRect(x, y, cwi, chi); }
        }
      }
      g.globalAlpha = 1;
    }
    return moving;
  }, [run, minute, playing, focus, peak]);

  const sick = f ? NODES.filter((n) => f.nodes[n].health !== 'ok').map((n) => `${NODE_NAME[n]} ${f.nodes[n].health}`).join(', ') : '';
  return <div className="lv-map"><canvas ref={ref} role="img" aria-label={`Map of the company: visitors, servers, database, OpenAI, payments, support. ${!f ? 'Being simulated.' : sick || 'Everything works.'}`} /></div>;
}
