import type { Sim } from '../sim/engine.ts';

/** The picture, flat: visitors, your app, the database and OpenAI. One square in the database = one seat. */
export type Look = 'login' | 'chat' | 'bad' | 'soft';
export type Spot = 'users' | 'door' | 'toAi' | 'ai' | 'toDb' | 'db';
export interface Dot { a: Spot; b: Spot; side: number; born: number; life: number; look: Look }
export const C = { login: '#ededf0', chat: '#7f8289', bad: '#e5534b', soft: '#b9babf', ok: '#b9babf' };
export interface SceneState { heat: number; now: number }

type Box = { x: number; y: number; w: number; h: number };
const WIDE = { w: 1000, h: 520, users: { x: 10, y: 250, w: 170, h: 200 }, app: { x: 330, y: 200, w: 300, h: 300 }, ai: { x: 330, y: 20, w: 300, h: 92 }, db: { x: 740, y: 200, w: 250, h: 300 } };
const SMALL = { w: 600, h: 600, users: { x: 6, y: 290, w: 104, h: 200 }, app: { x: 170, y: 220, w: 210, h: 330 }, ai: { x: 150, y: 20, w: 260, h: 92 }, db: { x: 434, y: 220, w: 160, h: 330 } };

export function drawScene(g: CanvasRenderingContext2D, w: number, h: number, sim: Sim, dots: Dot[], st: SceneState): Dot[] {
  const L = w / h > 1.15 ? WIDE : SMALL;
  const u = Math.min(w / (L.w + 20), h / (L.h + 20));
  g.translate((w - L.w * u) / 2, (h - L.h * u) / 2); g.scale(u, u);
  const { s, w: world } = sim; const { heat, now } = st; const launching = sim.launching;
  const { users, app, ai, db } = L; const mid = app.y + app.h * 0.5; const aiX = app.x + app.w / 2;

  const text = (t: string, x: number, y: number, size: number, color: string, weight = 500, align: CanvasTextAlign = 'left') => {
    g.font = `${weight} ${size}px "Inter Variable", system-ui, sans-serif`; g.textAlign = align; g.textBaseline = 'alphabetic'; g.fillStyle = color; g.fillText(t, x, y);
  };
  const card = (b: Box, title: string, sub: string, bad: boolean, tone = '#8b8c95') => {
    g.fillStyle = bad ? '#141011' : '#111113'; g.beginPath(); g.roundRect(b.x, b.y, b.w, b.h, 3); g.fill();
    g.strokeStyle = bad ? 'rgba(229,83,75,.55)' : 'rgba(255,255,255,.16)'; g.lineWidth = 1.2; g.stroke();
    text(title, b.x + 18, b.y + 35, 25, C.login, 600); text(sub, b.x + 18, b.y + 62, 20, bad ? '#f0716a' : tone, 550);
  };
  const arrow = (x1: number, y1: number, x2: number, y2: number, hot = false) => {
    g.strokeStyle = g.fillStyle = hot ? 'rgba(229,83,75,.5)' : 'rgba(255,255,255,.16)'; g.lineWidth = 1.6; g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
    const a = Math.atan2(y2 - y1, x2 - x1); g.beginPath(); g.moveTo(x2 + Math.cos(a) * 9, y2 + Math.sin(a) * 9); g.lineTo(x2 + Math.cos(a + 2.4) * 10, y2 + Math.sin(a + 2.4) * 10); g.lineTo(x2 + Math.cos(a - 2.4) * 10, y2 + Math.sin(a - 2.4) * 10); g.fill();
  };
  arrow(users.x + users.w + 12, mid, app.x - 14, mid); arrow(app.x + app.w + 10, mid, db.x - 14, mid); arrow(aiX, app.y - 10, aiX, ai.y + ai.h + 14, heat > 0.4);

  /* visitors */
  text('Visitors', users.x, users.y, 25, C.login, 600); text(launching ? `${world.trafficX}× more` : 'normal day', users.x, users.y + 27, 20, launching ? C.login : '#8b8c95', 550);
  const cols = L === WIDE ? 7 : 4; const crowd = launching ? cols * 4 : cols;
  for (let i = 0; i < crowd; i++) {
    const x = users.x + 10 + (i % cols) * 24; const y = users.y + 60 + Math.floor(i / cols) * 34; g.fillStyle = i % 5 === 2 ? C.chat : C.login;
    g.beginPath(); g.arc(x, y, 5.5, 0, 7); g.fill(); g.beginPath(); g.roundRect(x - 8, y + 7, 16, 13, [8, 8, 2, 2]); g.fill();
  }

  /* OpenAI */
  const sec = (world.aiMs / 1000) * (launching ? world.slowX : 1);
  card(ai, 'OpenAI', `answers in ${sec % 1 ? sec.toFixed(1) : sec} s`, launching);

  /* your app: one square per person it can serve */
  const cap = s.instances * world.slots; const full = sim.inFlight >= cap * 0.98;
  card(app, 'Your app', full ? 'full, turning people away' : sim.waiting > 6 ? `${sim.waiting} people stuck` : `${sim.inFlight} people inside`, full || sim.waiting > 6);
  const slots = 200; const inside = Math.round((sim.inFlight / cap) * slots); const stuck = Math.round((sim.waiting / Math.max(1, sim.inFlight)) * inside);
  const ac = L === WIDE ? 20 : 12; const cw = (app.w - 36) / ac; const ch = (app.h - 100) / Math.ceil(slots / ac);
  for (let i = 0; i < slots; i++) {
    g.fillStyle = i < stuck ? C.bad : i < inside ? C.chat : 'rgba(255,255,255,.07)';
    g.beginPath(); g.roundRect(app.x + 18 + (i % ac) * cw, app.y + 82 + Math.floor(i / ac) * ch, cw - 3, ch - 3, 1); g.fill();
  }

  /* the database: a fixed number of seats */
  const noSeat = sim.busy >= sim.pool; const seats = Math.min(sim.pool, 80); const scale = seats / sim.pool;
  card(db, 'Database', noSeat ? 'no free seats' : L === SMALL ? `${sim.pool - sim.busy} free` : `${sim.pool - sim.busy} of ${sim.pool} seats free`, noSeat, C.ok);
  const sw = db.w - 36; const sh = db.h - 100; let dc = 1; while ((sw / dc) * Math.ceil(seats / dc) > sh) dc++; const cell = sw / dc;
  const leaked = sim.leaked * scale; const held = leaked + sim.heldByAi * scale; const busy = sim.busy * scale;
  for (let i = 0; i < seats; i++) {
    const x = db.x + 18 + (i % dc) * cell; const y = db.y + 82 + Math.floor(i / dc) * cell; const q = cell * 0.84;
    g.beginPath(); g.roundRect(x, y, q, q, 1.5);
    if (i >= busy) { g.strokeStyle = 'rgba(255,255,255,.3)'; g.lineWidth = 2; g.stroke(); continue; }
    g.fillStyle = noSeat ? C.bad : i < held ? C.chat : C.login; g.fill();
    if (i < leaked) { g.strokeStyle = '#141011'; g.lineWidth = q * 0.11; g.beginPath(); g.moveTo(x + q * 0.3, y + q * 0.3); g.lineTo(x + q * 0.7, y + q * 0.7); g.moveTo(x + q * 0.7, y + q * 0.3); g.lineTo(x + q * 0.3, y + q * 0.7); g.stroke(); }
  }

  /* requests on the move */
  const at: Record<Spot, [number, number]> = { users: [users.x + users.w + 8, mid], door: [app.x - 6, mid], toAi: [aiX, app.y - 4], ai: [aiX, ai.y + ai.h + 4], toDb: [app.x + app.w + 6, mid], db: [db.x - 6, mid] };
  const alive = dots.filter((d) => now - d.born < d.life);
  for (const d of alive) {
    const p = (now - d.born) / d.life; if (p < 0) continue;
    const [ax, ay] = at[d.a]; const [bx, by] = at[d.b]; const up = ax === bx; const off = d.side * 15;
    g.globalAlpha = Math.min(1, p * 8, (1 - p) * 8); g.fillStyle = C[d.look]; g.beginPath(); g.arc(ax + (bx - ax) * p + (up ? off : 0), ay + (by - ay) * p + (up ? 0 : off), 4.5, 0, 7); g.fill();
  }
  g.globalAlpha = 1;

  return alive;
}
