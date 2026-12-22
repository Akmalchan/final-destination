import { Sim, type Req, type Signal } from '../sim/engine.ts';
import type { Beat, Result, Second, Settings, World } from '../sim/types.ts';
import { drawScene, type Dot, type Look, type SceneState, type Spot } from './scene.ts';

/** What the page shows next to the picture, ten times a second. */
export interface Frame {
  t: number;
  launching: boolean;
  dead: boolean;
  diedAt: number | null;
  beats: { beat: Beat; t: number }[];
  sec: Second | null;
  answered: number;
  failed: number;
  waiting: number;
  busy: number;
  heldByAi: number;
  leaked: number;
  /** Set once the run is over, and stays set. */
  done: Result | null;
}
export const EMPTY: Frame = { t: 0, launching: false, dead: false, diedAt: null, beats: [], sec: null, answered: 0, failed: 0, waiting: 0, busy: 0, heldByAi: 0, leaked: 0, done: null };

export type Paint = (g: CanvasRenderingContext2D, w: number, h: number, sim: Sim, dots: Dot[], st: SceneState) => Dot[];
const START = 14;
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function fit(c: HTMLCanvasElement) {
  const r = Math.min(2, devicePixelRatio || 1); const w = c.clientWidth; const h = c.clientHeight;
  if (c.width !== Math.round(w * r) || c.height !== Math.round(h * r)) { c.width = Math.round(w * r); c.height = Math.round(h * r); }
  const g = c.getContext('2d')!; g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, w, h);
  return { g, w, h };
}

/** Plays one simulation and paints it: the flat scene on the landing page, the chart on the dashboard. */
export class Player {
  sim!: Sim;
  private raf = 0;
  private last = performance.now();
  private lastFrame = 0;
  private dots: Dot[] = [];
  private playing = false;
  private quiet = false;
  private count = 0;
  private counted = 0;
  private ok = 0;
  private fail = 0;
  private heat = 0;
  private visible = true;
  private result: { sim: Sim; r: Result } | null = null;
  private io: IntersectionObserver;

  constructor(private stage: HTMLCanvasElement, private s: Settings, private w: World, private onFrame: (f: Frame) => void, private paint: Paint = drawScene) {
    this.fresh();
    this.io = new IntersectionObserver(([e]) => { this.visible = e.isIntersecting; });
    this.io.observe(stage);
    this.raf = requestAnimationFrame(this.loop);
  }
  reset(s: Settings, w: World) { this.s = s; this.w = w; this.playing = false; this.fresh(); this.emit(); }
  play() { this.fresh(); this.playing = true; }
  stop() { cancelAnimationFrame(this.raf); this.io.disconnect(); }

  private fresh() {
    this.ok = this.fail = 0; this.dots = [];
    this.sim = new Sim(this.s, this.w, 7, this.signal);
    this.quiet = true; this.sim.runUntil(START); this.quiet = false;
    this.counted = this.sim.seconds.length;
  }

  /** Simulated seconds per real second: linger on the first moments, then speed up. */
  private speed() {
    const t = this.sim.now; const w = this.w; const death = this.sim.diedAt;
    if (!this.s.holdsConn && !this.s.leaksOnError) return t < w.launchAt ? 6 : 15; // the fixed run: nothing to linger on
    if (t < w.launchAt) return 3;
    if (death !== null) return Math.min(16, 0.8 + (t - death) * 0.8);
    const since = t - w.launchAt;
    return since < 10 ? 1.5 : Math.min(16, 1.5 + (since - 10));
  }

  private loop = (now: number) => {
    this.raf = requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    if (!this.visible) return;
    const { sim, w } = this;
    if (this.playing) {
      sim.runUntil(Math.min(w.end, sim.now + dt * this.speed()));
      if (sim.now >= w.end) this.playing = false;
    } else if (this.paint !== drawScene) { /* the chart waits */ }
    else if (sim.now < w.launchAt - 1) sim.runUntil(sim.now + dt);
    else if (sim.now < w.end) { this.fresh(); return; }
    this.heat += ((sim.launching ? 1 : 0) - this.heat) * 0.06;
    const { g, w: ww, h } = fit(this.stage);
    this.dots = this.paint(g, ww, h, sim, this.dots, { heat: this.heat, now: now / 1000 });
    if (now - this.lastFrame > 100) { this.lastFrame = now; this.emit(); }
  };

  private emit() {
    const { sim } = this;
    for (const x of sim.seconds.slice(this.counted)) { this.ok += x.ok; this.fail += x.fail; }
    this.counted = sim.seconds.length;
    const over = !this.playing && sim.now >= this.w.end;
    if (over && this.result?.sim !== sim) this.result = { sim, r: sim.result() };
    this.onFrame({
      t: sim.now, launching: sim.launching, dead: sim.diedAt !== null && sim.recoveredAt === null, diedAt: sim.diedAt, beats: [...sim.beats],
      sec: sim.seconds[sim.seconds.length - 1] ?? null, answered: this.ok, failed: this.fail, waiting: sim.waiting,
      busy: sim.busy, heldByAi: sim.heldByAi, leaked: sim.leaked, done: over ? this.result!.r : null,
    });
  }

  private signal = (sig: Signal, r: Req) => {
    if (this.quiet || sig === 'queue' || still() || this.dots.length > 420) return;
    // When time runs fast, one dot stands for several requests.
    const fast = this.playing ? this.speed() : 1;
    const every = Math.max(1, Math.round(r.kind === 'page' ? fast * 1.5 : fast / 2.5));
    if (++this.count % every) return;
    const go = (a: Spot, b: Spot, look: Look, life = 0.9) => this.dots.push({
      a, b, look, side: Math.random() * 2 - 1, born: performance.now() / 1000 + Math.random() * 0.1, life: life * (0.85 + Math.random() * 0.3),
    });
    const look: Look = r.kind === 'page' ? 'login' : 'chat';
    if (sig === 'arrive') go('users', 'door', look);
    else if (sig === 'db') go('toDb', 'db', look, 0.6);
    else if (sig === 'ai') go('toAi', 'ai', 'chat', 0.6);
    else if (sig === 'reject') go('ai', 'toAi', 'bad', 0.6);
    else if (sig === 'aiOk') go('ai', 'toAi', 'chat', 0.6);
    else go('door', 'users', sig === 'ok' ? look : sig === 'fallback' ? 'soft' : 'bad');
  };
}
