import type { Beat, FailWhy, Kind, Outcome, Result, Second, Settings, World } from './types.ts';
import { poolSize } from './types.ts';

/**
 * Discrete-event simulation of one small startup: users -> serverless app -> Postgres pool -> AI API.
 *
 * Every request is a real object. It takes a server slot, queues for a database connection, calls the
 * AI, retries by the code's own policy, and holds whatever the code holds while it waits. Nothing here
 * is a formula drawn to look like an outage: the outage is what the queues do.
 * Same settings + same seed = same run.
 */
export interface Req {
  id: number;
  kind: Kind;
  born: number;
  tries: number;
  /** User-side result. Set once; the server may keep working after the user left. */
  done: Outcome | null;
  hasConn: boolean;
  appTry: number;
  sdkTry: number;
  waitingSince: number;
}

export type Signal = 'arrive' | 'db' | 'queue' | 'ai' | 'reject' | 'aiOk' | 'ok' | 'fallback' | 'fail';
type Handler = (sig: Signal, r: Req, t: number) => void;

interface Ev { t: number; n: number; f: () => void }

class Heap {
  a: Ev[] = [];
  push(e: Ev) {
    const a = this.a;
    let i = a.push(e) - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].t < e.t || (a[p].t === e.t && a[p].n < e.n)) break;
      a[i] = a[p];
      i = p;
    }
    a[i] = e;
  }
  pop(): Ev {
    const a = this.a;
    const top = a[0];
    const e = a.pop()!;
    const len = a.length;
    if (len) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= len) break;
        if (c + 1 < len && (a[c + 1].t < a[c].t || (a[c + 1].t === a[c].t && a[c + 1].n < a[c].n))) c++;
        if (e.t < a[c].t || (e.t === a[c].t && e.n < a[c].n)) break;
        a[i] = a[c];
        i = c;
      }
      a[i] = e;
    }
    return top;
  }
}

/** Small seeded random generator (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BREAKER_WINDOW = 20;
const BREAKER_COOLDOWN = 5;
/** How spread out AI answer times are (log-normal sigma). */
const SIGMA = 0.45;

export class Sim {
  now = 0;
  seconds: Second[] = [];
  beats: { beat: Beat; t: number }[] = [];
  busy = 0;
  heldByAi = 0;
  leaked = 0;
  inFlight = 0;
  aiInFlight = 0;
  breakerOpenUntil = -1;
  diedAt: number | null = null;
  recoveredAt: number | null = null;

  private heap = new Heap();
  private seq = 0;
  private rand: () => number;
  private spare: number | null = null;
  private queue: { r: Req; go: () => void; no: () => void; gone: boolean }[] = [];
  private qHead = 0;
  private live = 0;
  private ids = 0;
  private guards = 0;
  private tokens: number;
  private tokenT = 0;
  private recent: boolean[] = [];
  private probing = false;
  private pages: { in: number; ok: number }[] = [];
  private cur = this.blank();
  private seen = new Set<Beat>();
  private lowFor = 0;
  private pageLat: number[] = [];
  private chatLat: number[] = [];
  private sum = { total: 0, ok: 0, fallback: 0, fail: 0, chat: 0, chatOk: 0, page: 0, pageOk: 0, ai: 0, wasted: 0 };
  private why: Record<FailWhy, number> = { 'gave up': 0, 'ai error': 0, 'no connection': 0, 'server full': 0 };
  readonly pool: number;

  constructor(readonly s: Settings, readonly w: World, seed = 7, private on: Handler | null = null) {
    this.rand = rng(seed);
    this.pool = poolSize(s);
    this.tokens = w.aiLimitRps * 2;
    this.nextArrival('page');
    this.nextArrival('chat');
    for (let t = 1; t <= w.end; t++) this.at(t, () => this.tick(t));
    this.at(w.launchAt, () => this.beat('launch'));
    if (w.launchEnd < w.end) this.at(w.launchEnd, () => this.beat('launchOver'));
  }

  runUntil(t: number) {
    const h = this.heap;
    while (h.a.length && h.a[0].t <= t) {
      const e = h.pop();
      this.now = e.t;
      e.f();
    }
    this.now = t;
  }

  run(): Result {
    this.runUntil(this.w.end);
    return this.result();
  }

  get waiting() { return this.live; }
  get launching() { return this.now >= this.w.launchAt && this.now < this.w.launchEnd; }
  get breakerOpen() { return this.now < this.breakerOpenUntil; }

  private at(t: number, f: () => void) { this.heap.push({ t, n: this.seq++, f }); }
  private exp(mean: number) { return -Math.log(1 - this.rand()) * mean; }
  private normal() {
    if (this.spare !== null) { const v = this.spare; this.spare = null; return v; }
    const r = Math.sqrt(-2 * Math.log(1 - this.rand()));
    const a = 2 * Math.PI * this.rand();
    this.spare = r * Math.sin(a);
    return r * Math.cos(a);
  }
  private beat(beat: Beat) {
    if (this.seen.has(beat)) return;
    this.seen.add(beat);
    this.beats.push({ beat, t: this.now });
  }
  private blank() { return { arrivals: 0, ok: 0, fallback: 0, fail: 0, chatIn: 0, aiCalls: 0, ai429: 0, aiTimeout: 0, pageIn: 0, pageOk: 0 }; }

  /* ---------- users ---------- */

  private nextArrival(kind: Kind) {
    const base = kind === 'page' ? this.w.pageRps : this.w.chatRps;
    // Thinning: draw at the peak rate, keep a share of them, so the launch spike starts on time.
    const peak = base * Math.max(1, this.w.trafficX);
    if (peak <= 0) return;
    this.at(this.now + this.exp(1 / peak), () => {
      const rate = base * (this.launching ? this.w.trafficX : 1);
      if (this.rand() < rate / peak) this.arrive(kind, 0);
      this.nextArrival(kind);
    });
  }

  private arrive(kind: Kind, tries: number) {
    const r: Req = { id: this.ids++, kind, born: this.now, tries, done: null, hasConn: false, appTry: 0, sdkTry: 0, waitingSince: -1 };
    this.cur.arrivals++;
    this.sum.total++;
    if (kind === 'chat') { this.cur.chatIn++; this.sum.chat++; } else { this.cur.pageIn++; this.sum.page++; }
    this.on?.('arrive', r, this.now);

    if (this.inFlight >= this.s.instances * this.w.slots) {
      this.beat('serverFull');
      this.finish(r, 'fail', 'server full');
      return;
    }
    this.inFlight++;
    if (kind === 'chat') this.at(this.now + this.w.chatPatience, () => this.giveUp(r));
    this.getConn(r, () => {
      this.at(this.now + this.exp((kind === 'page' ? this.w.pageDbMs : this.w.chatDbMs) / 1000), () => {
        if (kind === 'page') { this.release(r); this.leave(r, 'ok'); return; }
        if (this.s.holdsConn) this.heldByAi++; else this.release(r);
        this.askAi(r);
      });
    }, () => this.leave(r, 'fail', 'no connection'));
  }

  private giveUp(r: Req) {
    if (r.done) return;
    this.finish(r, 'fail', 'gave up');
    if (r.tries < 2 && this.rand() < this.w.refresh) this.at(this.now + 0.5 + this.rand(), () => this.arrive(r.kind, r.tries + 1));
  }

  private leave(r: Req, o: Outcome, why?: FailWhy) {
    this.inFlight--;
    this.finish(r, o, why);
  }

  private finish(r: Req, o: Outcome, why?: FailWhy) {
    if (r.done) return;
    r.done = o;
    const lat = this.now - r.born;
    if (r.kind === 'page') { this.pageLat.push(lat); if (o === 'ok') { this.sum.pageOk++; this.cur.pageOk++; } }
    else { this.chatLat.push(lat); if (o === 'ok') this.sum.chatOk++; }
    this.cur[o]++;
    this.sum[o]++;
    if (why) this.why[why]++;
    this.on?.(o, r, this.now);
  }

  /* ---------- Postgres pool ---------- */

  private getConn(r: Req, go: () => void, no: () => void) {
    if (this.busy < this.pool) {
      this.busy++;
      r.hasConn = true;
      this.on?.('db', r, this.now);
      if (this.busy === this.pool) this.beat('poolFull');
      go();
      return;
    }
    const entry = { r, go, no, gone: false };
    r.waitingSince = this.now;
    this.queue.push(entry);
    this.live++;
    this.on?.('queue', r, this.now);
    if (r.kind === 'page') {
      this.at(this.now + this.w.pagePatience, () => this.giveUp(r));
      this.at(this.now + 2, () => { if (r.waitingSince >= 0 && !r.done) this.beat('pageStuck'); });
    }
    if (this.s.poolWaitMs > 0) {
      this.at(this.now + this.s.poolWaitMs / 1000, () => {
        if (entry.gone) return;
        entry.gone = true;
        this.live--;
        r.waitingSince = -1;
        no();
      });
    }
  }

  private release(r: Req) {
    if (!r.hasConn) return;
    r.hasConn = false;
    // Hand the connection to the next in line. People who already left are still in line:
    // the server does not know they are gone, and works for them anyway.
    while (this.qHead < this.queue.length) {
      const e = this.queue[this.qHead++];
      if (this.qHead > 4096) { this.queue = this.queue.slice(this.qHead); this.qHead = 0; }
      if (e.gone) continue;
      e.gone = true;
      this.live--;
      e.r.waitingSince = -1;
      e.r.hasConn = true;
      this.on?.('db', e.r, this.now);
      e.go();
      return;
    }
    this.busy--;
  }

  /* ---------- AI provider ---------- */

  private askAi(r: Req) {
    // The guard sits around the SDK call: circuit breaker first, then the in-flight cap.
    if (this.s.breaker && (this.breakerOpen || (this.breakerOpenUntil > 0 && this.probing))) return this.aiGone(r);
    if (this.s.aiCap > 0 && this.guards >= this.s.aiCap * this.s.instances) return this.aiGone(r);
    if (this.breakerOpenUntil > 0) this.probing = true;
    this.guards++;
    r.sdkTry = 0;
    this.callAi(r);
  }

  private callAi(r: Req) {
    this.cur.aiCalls++;
    this.sum.ai++;
    this.aiInFlight++;
    this.on?.('ai', r, this.now);
    const launch = this.launching;
    const limit = launch ? this.w.aiLimitRps : this.w.aiLimitRps * 3;
    this.tokens = Math.min(limit * 2, this.tokens + (this.now - this.tokenT) * limit);
    this.tokenT = this.now;
    const limited = this.tokens < 1;
    if (limited || (launch && this.rand() < this.w.rejectShare)) {
      this.at(this.now + 0.15 + this.rand() * 0.2, () => {
        this.aiInFlight--;
        this.cur.ai429++;
        this.beat('first429');
        this.on?.('reject', r, this.now);
        this.aiFailed(r);
      });
      return;
    }
    this.tokens--;
    const mean = (this.w.aiMs / 1000) * (launch ? this.w.slowX : 1);
    const took = mean * Math.exp(SIGMA * this.normal() - (SIGMA * SIGMA) / 2);
    const limitS = this.s.timeoutMs / 1000;
    this.at(this.now + Math.min(took, limitS), () => {
      this.aiInFlight--;
      if (took > limitS) { this.cur.aiTimeout++; this.sum.wasted++; this.aiFailed(r); return; }
      if (r.done) this.sum.wasted++;
      this.guardDone(true);
      this.on?.('aiOk', r, this.now);
      this.save(r);
    });
  }

  private aiFailed(r: Req) {
    if (r.sdkTry < this.s.sdkRetries) {
      // The SDK's own schedule: 0.5 s doubling up to 8 s, minus up to 25% jitter.
      const wait = Math.min(0.5 * 2 ** r.sdkTry, 8) * (1 - this.rand() * 0.25);
      r.sdkTry++;
      this.at(this.now + wait, () => this.callAi(r));
      return;
    }
    this.guardDone(false);
    if (r.appTry < this.s.appRetries) { r.appTry++; this.askAi(r); return; }
    this.aiGone(r);
  }

  private guardDone(ok: boolean) {
    this.guards--;
    if (!this.s.breaker) return;
    if (this.breakerOpenUntil > 0 && !this.breakerOpen) {
      this.probing = false;
      this.breakerOpenUntil = ok ? -1 : this.now + BREAKER_COOLDOWN;
      this.recent = [];
      return;
    }
    this.recent.push(ok);
    if (this.recent.length > BREAKER_WINDOW) this.recent.shift();
    if (this.recent.length === BREAKER_WINDOW && this.recent.filter((x) => !x).length > BREAKER_WINDOW / 2) {
      this.breakerOpenUntil = this.now + BREAKER_COOLDOWN;
      this.recent = [];
      this.beat('breakerOpen');
    }
  }

  /** No AI answer for this request. */
  private aiGone(r: Req) {
    if (r.hasConn) {
      this.heldByAi--;
      if (this.s.leaksOnError && !this.s.fallback) {
        // The exception skips release(). Nobody can ever use this connection again.
        this.leaked++;
        r.hasConn = false;
        this.beat('leak');
      } else this.release(r);
    }
    if (this.s.fallback) this.leave(r, 'fallback'); else this.leave(r, 'fail', 'ai error');
  }

  private save(r: Req) {
    const write = () => this.at(this.now + this.exp(this.w.chatDbMs / 1000), () => { this.release(r); this.leave(r, 'ok'); });
    if (r.hasConn) { this.heldByAi--; write(); return; }
    this.getConn(r, write, () => this.leave(r, 'fail', 'no connection'));
  }

  /* ---------- measuring ---------- */

  private tick(t: number) {
    const c = this.cur;
    this.pages.push({ in: c.pageIn, ok: c.pageOk });
    const last = this.pages.slice(-5);
    const pin = last.reduce((a, b) => a + b.in, 0);
    const pok = last.reduce((a, b) => a + b.ok, 0);
    const health = pin ? Math.min(1, pok / pin) : 1;
    const prev = this.seconds.slice(-4);
    const chat = c.chatIn + prev.reduce((a, b) => a + b.chatIn, 0);
    const calls = c.aiCalls + prev.reduce((a, b) => a + b.aiCalls, 0);
    const amp = chat ? calls / chat : 0;
    if (amp >= 2 && t > this.w.launchAt) this.beat('retries');
    this.seconds.push({
      t, arrivals: c.arrivals, ok: c.ok, fallback: c.fallback, fail: c.fail, chatIn: c.chatIn, aiCalls: c.aiCalls,
      ai429: c.ai429, aiTimeout: c.aiTimeout, busy: this.busy, heldByAi: this.heldByAi, leaked: this.leaked,
      waiting: this.live, inFlight: this.inFlight, aiInFlight: this.aiInFlight, health, amp,
    });
    this.cur = this.blank();
    // Dead = fewer than half of page loads answered, for 3 seconds in a row.
    if (t > 5) this.lowFor = health < 0.5 ? this.lowFor + 1 : 0;
    if (this.diedAt === null && this.lowFor >= 3) { this.diedAt = t; this.beat('dead'); }
    if (this.diedAt !== null && this.recoveredAt === null && health > 0.95 && t > this.diedAt + 3) { this.recoveredAt = t; this.beat('recovered'); }
  }

  result(): Result {
    const m = this.sum;
    // Page loads stuck in line at the end never got an answer.
    let stuck = 0;
    for (let i = this.qHead; i < this.queue.length; i++) if (!this.queue[i].gone && !this.queue[i].r.done) stuck++;
    const failed = m.fail + stuck;
    const pageP95 = pct(this.pageLat, 0.95);
    return {
      survived: this.diedAt === null && failed / m.total <= 0.02 && pageP95 <= 1,
      diedAt: this.diedAt, recoveredAt: this.recoveredAt,
      total: m.total, ok: m.ok, fallback: m.fallback, failed,
      chatTotal: m.chat, chatOk: m.chatOk, pageTotal: m.page, pageOk: m.pageOk,
      pageP95, chatP95: pct(this.chatLat, 0.95),
      aiCalls: m.ai, aiWasted: m.wasted,
      peakAmp: Math.max(0, ...this.seconds.filter((x) => x.t > this.w.launchAt + 4).map((x) => x.amp)),
      peakWaiting: Math.max(0, ...this.seconds.map((x) => x.waiting)),
      leaked: this.leaked, beats: this.beats, why: this.why,
    };
  }
}

function pct(a: number[], q: number) {
  if (!a.length) return 0;
  const s = Float64Array.from(a).sort();
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

export const simulate = (s: Settings, w: World, seed = 7) => new Sim(s, w, seed).run();
