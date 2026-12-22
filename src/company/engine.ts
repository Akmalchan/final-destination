import { WORLD } from '../sim/types.ts';
import type { Company, DayEvent, Frame, Health, Launch, NodeId, NodeState, Run } from './types.ts';

/**
 * Discrete-event simulation of one whole launch day. Every visitor is a person with fixed intentions, and
 * every page load, login, chat and payment is a request that takes a slot on a server instance, waits for a
 * Postgres connection, calls the AI or the payment provider, retries, and holds whatever the code holds.
 *
 * Same mechanics and constants as src/sim/engine.ts (which was checked against a real app), stretched to a
 * day and split over autoscaled instances that each own a pool. Same company + launch + seed = same run.
 * People and their intentions depend only on launch + seed, so two plans face exactly the same crowd.
 */

/** Everything we assume. None of it depends on the scenario or on the plan. */
export const ASSUME = {
  /** Requests one instance works on at once, and how full instances get before another one starts. */
  slots: WORLD.slots, scaleAt: 0.6, bootS: 2, idleScaleDownS: 300,
  /** The host kills a request that is still waiting for a connection after this long (Vercel default). */
  maxDurationS: 300,
  pageDbS: WORLD.pageDbMs / 1000, chatDbS: WORLD.chatDbMs / 1000,
  pagePatienceS: WORLD.pagePatience, chatPatienceS: WORLD.chatPatience, refresh: WORLD.refresh, maxRefresh: 2,
  /** Our rate limit at the AI provider: this during trouble, three times this on a good day. */
  aiLimitRps: WORLD.aiLimitRps, aiSigma: 0.45,
  breakerWindow: 20, breakerCooldownS: 5,
  /** Connections Postgres keeps for administrators. */
  dbReserved: 3,
  payS: 0.8, payTimeoutS: 5, payLaterDeclined: 0.05,
  /** Time between a person's steps, seconds (exponential around the mean). */
  readS: 15, thinkS: 60,
  /** Chance to leave for good after a chat that never worked, or after a "busy" message. */
  leaveAfterFail: 0.5, leaveAfterFallback: 0.1,
  /** Chance that somebody who leaves angry writes to support, and how long one answer takes. */
  ticket: 0.1, payTicket: 0.5, ticketS: 360,
  /** The team redeploys after this many minutes down in a row, and again while it stays down. */
  restartAfterMin: 45,
};
export type Assume = typeof ASSUME;

const DAY = 1440;
const mix = (seed: number, i: number) => {
  let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(i + 1, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return (h ^ (h >>> 15)) >>> 0;
};

/** Share of the day's visitors per minute (sums to 1): a daily rhythm plus the launch spike with its long tail. */
export function arrivalShape(launch: Launch): Float64Array {
  const rhythm = new Float64Array(DAY); const burst = new Float64Array(DAY); const out = new Float64Array(DAY);
  for (let m = 0; m < DAY; m++) rhythm[m] = (1 - 0.7 * Math.cos((2 * Math.PI * (m - 240)) / DAY)) / DAY;
  const want = launch.spike / DAY;
  for (let tau = 120; ; tau *= 0.85) {
    let s = 0;
    for (let m = 0; m < DAY; m++) {
      const d = m + 0.5 - launch.launchMinute;
      s += burst[m] = d > 0 ? (1 - Math.exp(-d / Math.min(8, tau / 6))) * Math.exp(-d / tau) : 0;
    }
    if (s > 0) for (let m = 0; m < DAY; m++) burst[m] /= s;
    const peak = (w: number) => { let p = 0; for (let m = 0; m < DAY; m++) p = Math.max(p, (1 - w) * rhythm[m] + w * burst[m]); return p; };
    // At most 75% of the day comes from the launch post; a sharper spike means a shorter one.
    if (s > 0 && peak(0.75) < want && tau > 0.5) continue;
    let lo = 0; let hi = 0.75;
    for (let i = 0; i < 30; i++) { const w = (lo + hi) / 2; if (peak(w) < want) lo = w; else hi = w; }
    for (let m = 0; m < DAY; m++) out[m] = (1 - lo) * rhythm[m] + lo * burst[m];
    return out;
  }
}

/** Request kinds. */
const PAGE = 0, LOGIN = 1, CHAT = 2, PAY = 3;
/** Why a request failed. */
export const WHY = ['gave up waiting', 'no connection in time', 'database refused', 'servers full', 'AI error', 'payment error', 'restart'] as const;
const GAVEUP = 0, NOCONN = 1, REFUSED = 2, FULL = 3, AIERR = 4, PAYERR = 5, RESTART = 6;
const OK = -1, FALLBACK = -2, LATER = -3;
/** Event types. */
const ACT = 0, DBDONE = 1, QTIMEOUT = 2, PATIENCE = 3, AIOK = 4, AIBAD = 5, SDKTRY = 6, PAYRET = 7, TICKET = 8;

interface Inst {
  ready: number; inflight: number; draining: boolean;
  open: number; idle: number; minIdle: number; leaked: number;
  qHead: number; qTail: number; waiting: number;
  guards: number; brkUntil: number; probing: boolean; ring: Uint8Array; ringN: number; ringAt: number; ringBad: number;
}

/** What each minute looked like inside. Used for health and for working out causes. */
interface Aux {
  pageOk: number; pageFail: number; chatOk: number; chatFail: number; chatFallback: number; payOk: number; payFail: number; paySaved: number;
  pageWhy: number[]; chatWhy: number[]; payWhy: number[]; ticketFrom: number[];
  aiCalls: number; aiBad: number; aiReject: number; aiLat: number; refused: number;
  busy: number; heldByAi: number; leaked: number; waiting: number; cap: number; inflight: number; slots: number; inst: number; samples: number; fullSamples: number; dbDone: number;
  room: number; restart: boolean;
}
const blank = (): Aux => ({
  pageOk: 0, pageFail: 0, chatOk: 0, chatFail: 0, chatFallback: 0, payOk: 0, payFail: 0, paySaved: 0,
  pageWhy: [0, 0, 0, 0, 0, 0, 0], chatWhy: [0, 0, 0, 0, 0, 0, 0], payWhy: [0, 0, 0, 0, 0, 0, 0], ticketFrom: [0, 0, 0, 0],
  aiCalls: 0, aiBad: 0, aiReject: 0, aiLat: 0, refused: 0,
  busy: 0, heldByAi: 0, leaked: 0, waiting: 0, cap: 0, inflight: 0, slots: 0, inst: 0, samples: 0, fullSamples: 0, dbDone: 0, room: 0, restart: false,
});

export function simulateDay(company: Company, launch: Launch, seed = 7, tune: Partial<Assume> = {}): Run {
  const A = { ...ASSUME, ...tune };
  const c = company;
  const N = Math.max(0, Math.round(launch.visitors));

  /* ---------- the people: fixed by launch + seed, never by the company ---------- */
  const shape = arrivalShape(launch);
  const cdf = new Float64Array(DAY + 1);
  for (let m = 0; m < DAY; m++) cdf[m + 1] = cdf[m] + shape[m];
  const born = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const u = (mix(seed ^ 0x51ed27, i) / 4294967296) * cdf[DAY];
    let lo = 0; let hi = DAY - 1;
    while (lo < hi) { const k = (lo + hi + 1) >> 1; if (cdf[k] <= u) lo = k; else hi = k - 1; }
    born[i] = Math.min(86399.999, (lo + (u - cdf[lo]) / (shape[lo] || 1)) * 60);
  }
  born.sort();
  const pr = new Uint32Array(N); // each person has a private random stream
  const wantsSignup = new Uint8Array(N); const wantsPay = new Uint8Array(N); const chatsLeft = new Uint8Array(N);
  const stage = new Uint8Array(N); const tries = new Uint8Array(N); const signedUp = new Uint8Array(N);
  const draw = (p: number) => {
    const a = (pr[p] + 0x6d2b79f5) >>> 0; pr[p] = a;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const p0 = Math.exp(-launch.chatsPerUser);
  for (let i = 0; i < N; i++) {
    pr[i] = mix(seed, i);
    wantsSignup[i] = draw(i) < launch.signupRate ? 1 : 0;
    wantsPay[i] = draw(i) < launch.payRate && wantsSignup[i] ? 1 : 0;
    // Poisson number of chats.
    let k = 0; let p = p0; const u = draw(i); let s = p;
    while (u > s && k < 60) { k++; p *= launch.chatsPerUser / k; s += p; }
    chatsLeft[i] = k;
  }

  /* ---------- event heap on typed arrays: no objects per event ---------- */
  let hn = 0; let hcap = 1 << 14;
  let ht = new Float64Array(hcap); let ha = new Int32Array(hcap); let hg = new Int32Array(hcap);
  const at = (t: number, type: number, id: number, g: number) => {
    if (hn === hcap) {
      hcap *= 2;
      const a = new Float64Array(hcap); a.set(ht); ht = a;
      const b = new Int32Array(hcap); b.set(ha); ha = b;
      const d = new Int32Array(hcap); d.set(hg); hg = d;
    }
    let i = hn++;
    while (i > 0) { const p = (i - 1) >> 1; if (ht[p] <= t) break; ht[i] = ht[p]; ha[i] = ha[p]; hg[i] = hg[p]; i = p; }
    ht[i] = t; ha[i] = (id << 4) | type; hg[i] = g;
  };
  const drop = () => {
    const n = --hn; if (!n) return;
    const t = ht[n]; const a = ha[n]; const g = hg[n]; let i = 0;
    for (;;) {
      let k = 2 * i + 1; if (k >= n) break;
      if (k + 1 < n && ht[k + 1] < ht[k]) k++;
      if (t <= ht[k]) break;
      ht[i] = ht[k]; ha[i] = ha[k]; hg[i] = hg[k]; i = k;
    }
    ht[i] = t; ha[i] = a; hg[i] = g;
  };

  /* ---------- requests: reused slots, `gen` tells old events from new ones ---------- */
  let rcap = 1 << 12; let rn = 0; let free = -1;
  let rPerson = new Int32Array(rcap); let rKind = new Uint8Array(rcap); let rBorn = new Float64Array(rcap); let rGen = new Int32Array(rcap);
  /** 0 = free slot, 1 = first query, 2 = at the AI or the payment provider, 3 = final write. */
  let rPhase = new Uint8Array(rcap); let rDone = new Uint8Array(rcap); let rConn = new Uint8Array(rcap); let rQueued = new Uint8Array(rcap); let rCall = new Uint8Array(rcap);
  let rApp = new Uint8Array(rcap); let rSdk = new Uint8Array(rcap); let rNext = new Int32Array(rcap); let rPrev = new Int32Array(rcap); let rSaved = new Uint8Array(rcap);
  let rInst: Inst[] = [];
  const grow = () => {
    rcap *= 2;
    const i32 = (o: Int32Array) => { const a = new Int32Array(rcap); a.set(o); return a; };
    const u8 = (o: Uint8Array) => { const a = new Uint8Array(rcap); a.set(o); return a; };
    const b = new Float64Array(rcap); b.set(rBorn); rBorn = b;
    rPerson = i32(rPerson); rGen = i32(rGen); rNext = i32(rNext); rPrev = i32(rPrev);
    rKind = u8(rKind); rPhase = u8(rPhase); rDone = u8(rDone); rConn = u8(rConn); rQueued = u8(rQueued); rCall = u8(rCall); rApp = u8(rApp); rSdk = u8(rSdk); rSaved = u8(rSaved);
  };

  /* ---------- the company ---------- */
  let now = 0;
  const newInst = (ready: number): Inst => ({
    ready, inflight: 0, draining: false, open: 0, idle: 0, minIdle: 0, leaked: 0, qHead: -1, qTail: -1, waiting: 0,
    guards: 0, brkUntil: -1, probing: false, ring: new Uint8Array(A.breakerWindow), ringN: 0, ringAt: 0, ringBad: 0,
  });
  const baseInst = Math.max(1, Math.round(c.instances));
  const maxInst = c.autoscale ? Math.max(baseInst, Math.round(c.maxInstances)) : baseInst;
  let insts: Inst[] = Array.from({ length: baseInst }, () => newInst(0));
  let inflight = 0; let dbOpen = 0; let heldByAi = 0; let aiInFlight = 0; let peakInst = baseInst; let quietSince = 0;
  const dbRoom = Math.max(1, c.dbMax - A.dbReserved);
  let tokens = A.aiLimitRps * 2; let tokenT = 0;
  const [aiFrom, aiTo] = [launch.aiTrouble[0] * 60, launch.aiTrouble[1] * 60];
  const [payFrom, payTo] = [launch.payTrouble[0] * 60, launch.payTrouble[1] * 60];
  const poolWait = Math.min(c.poolWaitMs > 0 ? c.poolWaitMs / 1000 : Infinity, A.maxDurationS);
  const timeoutS = Math.min(c.timeoutMs / 1000, A.maxDurationS);

  /* ---------- counters ---------- */
  const frames: Frame[] = []; const auxes: Aux[] = [];
  let x = blank();
  let arrivals = 0; let online = 0; let fOk = 0; let fFail = 0; let fSign = 0; let fSales = 0; let fTickets = 0;
  let requests = 0; let tOk = 0; let tFail = 0; let tSign = 0; let lostSign = 0; let tSales = 0; let lostSales = 0; let tAi = 0; let tTickets = 0;
  const lat = new Uint32Array(100); let latN = 0;
  let downRun = 0; let downMinutes = 0; let diedAt: number | null = null;
  let staffBusy = 0; const tickets: number[] = []; let ticketHead = 0; let unanswered = 0; let tseq = 0;
  let savedOrders = 0; let roomFree = 0; let roomWait = 0;

  /* ---------- people ---------- */
  const person = (p: number) => {
    tries[p] = 0;
    request(p);
  };
  const next = (p: number, mean: number) => at(now - Math.log(1 - draw(p)) * mean, ACT, p, 0);
  /** The person is finished. Whatever they came for and did not get is lost now. */
  const gone = (p: number, angry: number) => {
    online--;
    if (wantsSignup[p] && !signedUp[p]) lostSign++;
    if (wantsPay[p] && signedUp[p] < 2) lostSales++;
    if (angry >= 0 && wantsSignup[p] && draw(p) < (angry === PAY ? A.payTicket : A.ticket)) {
      fTickets++; tTickets++; x.ticketFrom[angry]++;
      if (now < 86400) { if (staffBusy < c.supportStaff) { staffBusy++; at(now + A.ticketS * (0.5 + draw(p)), TICKET, 0, 0); } else tickets.push(tseq++); } else unanswered++;
    }
  };
  /** After signing up or after a chat: the next chat, then the payment, then home. */
  const onward = (p: number) => {
    if (chatsLeft[p] > 0) { chatsLeft[p]--; stage[p] = CHAT; next(p, A.thinkS); }
    else if (wantsPay[p] && signedUp[p] < 2) { stage[p] = PAY; next(p, A.readS); }
    else gone(p, -1);
  };
  const answered = (p: number, kind: number, what: number) => {
    if (what <= OK) {
      if (kind === PAGE) { if (wantsSignup[p]) { stage[p] = LOGIN; next(p, A.readS); } else gone(p, -1); return; }
      if (kind === LOGIN) { signedUp[p] = 1; fSign++; tSign++; onward(p); return; }
      if (kind === CHAT) { if (what === FALLBACK && draw(p) < A.leaveAfterFallback) gone(p, CHAT); else onward(p); return; }
      if (what === LATER && draw(p) < A.payLaterDeclined) { gone(p, -1); return; }
      signedUp[p] = 2; fSales++; tSales++; gone(p, -1);
      return;
    }
    if (tries[p] < A.maxRefresh && draw(p) < A.refresh) { tries[p]++; at(now + 0.5 + draw(p), ACT, p, 1); return; }
    if (kind === CHAT && draw(p) >= A.leaveAfterFail) { onward(p); return; }
    gone(p, kind);
  };

  /* ---------- a request ---------- */
  const request = (p: number) => {
    const kind = stage[p];
    requests++;
    if (c.autoscale && insts.length < maxInst && inflight >= A.scaleAt * A.slots * insts.length) { insts.push(newInst(now + A.bootS)); if (insts.length > peakInst) peakInst = insts.length; }
    let inst: Inst | null = null;
    for (let i = 0; i < insts.length; i++) { const k = insts[i]; if (k.ready <= now && !k.draining && (inst === null || k.inflight < inst.inflight)) inst = k; }
    if (inst === null || inst.inflight >= A.slots) { settle(p, kind, now, FULL); return; }
    let r: number;
    if (free >= 0) { r = free; free = rNext[r]; } else { if (rn === rcap) grow(); r = rn++; }
    rPerson[r] = p; rKind[r] = kind; rBorn[r] = now; rDone[r] = 0; rConn[r] = 0; rQueued[r] = 0; rCall[r] = 0; rApp[r] = 0; rSdk[r] = 0; rSaved[r] = 0; rPhase[r] = 1; rInst[r] = inst;
    inst.inflight++; inflight++;
    if (kind >= CHAT) at(now + A.chatPatienceS, PATIENCE, r, rGen[r]);
    if (kind === PAY) { callPay(r); return; }
    getConn(r);
  };
  /** The user's side of the story ends. Called once per request. */
  const settle = (p: number, kind: number, start: number, what: number) => {
    const good = what <= OK;
    if (good) { fOk++; tOk++; } else { fFail++; tFail++; }
    if (kind <= LOGIN) {
      if (good) x.pageOk++; else { x.pageFail++; x.pageWhy[what]++; }
      const b = Math.floor(Math.log10(Math.max(0.001, now - start) * 1000) * 20); lat[b > 99 ? 99 : b]++; latN++;
    } else if (kind === CHAT) { if (what === FALLBACK) x.chatFallback++; else if (good) x.chatOk++; else { x.chatFail++; x.chatWhy[what]++; } }
    else if (good) { x.payOk++; if (what === LATER) { x.paySaved++; savedOrders++; } } else { x.payFail++; x.payWhy[what]++; }
    answered(p, kind, what);
  };
  /** The server's side ends: free the slot. The user may have left long ago. */
  const leave = (r: number, what: number) => {
    const p = rPerson[r]; const kind = rKind[r]; const done = rDone[r]; const start = rBorn[r];
    rInst[r].inflight--; inflight--;
    rGen[r]++; rPhase[r] = 0; rNext[r] = free; free = r;
    if (!done) settle(p, kind, start, what);
  };

  /* ---------- Postgres ---------- */
  const query = (r: number) => at(now - Math.log(1 - draw(rPerson[r])) * (rKind[r] <= LOGIN ? A.pageDbS : A.chatDbS), DBDONE, r, rGen[r]);
  const getConn = (r: number) => {
    const k = rInst[r];
    if (k.idle > 0) { k.idle--; if (k.idle < k.minIdle) k.minIdle = k.idle; rConn[r] = 1; query(r); return; }
    if (k.open < c.poolMax) {
      if (dbOpen < dbRoom) { k.open++; dbOpen++; rConn[r] = 1; query(r); return; }
      x.refused++; leave(r, REFUSED); return; // "sorry, too many clients already"
    }
    rQueued[r] = 1; rNext[r] = -1; rPrev[r] = k.qTail; k.waiting++;
    if (k.qTail >= 0) rNext[k.qTail] = r; else k.qHead = r;
    k.qTail = r;
    if (rKind[r] <= LOGIN) at(now + A.pagePatienceS, PATIENCE, r, rGen[r]);
    at(now + poolWait, QTIMEOUT, r, rGen[r]);
  };
  const unqueue = (r: number) => {
    const k = rInst[r]; const a = rPrev[r]; const b = rNext[r];
    if (a >= 0) rNext[a] = b; else k.qHead = b;
    if (b >= 0) rPrev[b] = a; else k.qTail = a;
    rQueued[r] = 0; k.waiting--;
  };
  /** Next in line gets it. People who already left are still in line: the server does not know. */
  const release = (r: number) => {
    if (!rConn[r]) return;
    rConn[r] = 0; const k = rInst[r]; const q = k.qHead;
    if (q >= 0) { unqueue(q); rConn[q] = 1; query(q); } else k.idle++;
  };

  /* ---------- the AI provider ---------- */
  const askAi = (r: number) => {
    const k = rInst[r];
    if (c.breaker && k.brkUntil > 0 && (now < k.brkUntil || k.probing)) { aiGone(r); return; }
    if (c.aiCap > 0 && k.guards >= c.aiCap) { aiGone(r); return; }
    if (k.brkUntil > 0) k.probing = true;
    k.guards++; rSdk[r] = 0; callAi(r);
  };
  const callAi = (r: number) => {
    const p = rPerson[r];
    x.aiCalls++; tAi++; aiInFlight++; rCall[r] = 1;
    const trouble = now >= aiFrom && now < aiTo;
    const limit = trouble ? A.aiLimitRps : A.aiLimitRps * 3;
    tokens = Math.min(limit * 2, tokens + (now - tokenT) * limit); tokenT = now;
    if (tokens < 1 || (trouble && draw(p) < launch.aiRejectShare)) { x.aiReject++; at(now + 0.15 + draw(p) * 0.2, AIBAD, r, rGen[r]); return; }
    tokens--;
    const z = Math.sqrt(-2 * Math.log(1 - draw(p))) * Math.cos(2 * Math.PI * draw(p));
    const took = (launch.aiMs / 1000) * (trouble ? launch.aiSlowX : 1) * Math.exp(A.aiSigma * z - (A.aiSigma * A.aiSigma) / 2);
    x.aiLat += Math.min(took, timeoutS);
    at(now + Math.min(took, timeoutS), took > timeoutS ? AIBAD : AIOK, r, rGen[r]);
  };
  const guardDone = (k: Inst, ok: boolean) => {
    k.guards--;
    if (!c.breaker) return;
    if (k.brkUntil > 0 && now >= k.brkUntil) { k.probing = false; k.brkUntil = ok ? -1 : now + A.breakerCooldownS; k.ringN = k.ringAt = k.ringBad = 0; return; }
    const w = A.breakerWindow;
    if (k.ringN === w) k.ringBad -= k.ring[k.ringAt]; else k.ringN++;
    k.ring[k.ringAt] = ok ? 0 : 1; k.ringBad += ok ? 0 : 1; k.ringAt = (k.ringAt + 1) % w;
    if (k.ringN === w && k.ringBad > w / 2) { k.brkUntil = now + A.breakerCooldownS; k.ringN = k.ringAt = k.ringBad = 0; }
  };
  const aiFailed = (r: number) => {
    x.aiBad++;
    const late = now - rBorn[r] > A.maxDurationS;
    if (rSdk[r] < c.sdkRetries && !late) { at(now + Math.min(0.5 * 2 ** rSdk[r], 8) * (1 - draw(rPerson[r]) * 0.25), SDKTRY, r, rGen[r]); rSdk[r]++; return; }
    guardDone(rInst[r], false);
    if (rApp[r] < c.appRetries && !late) { rApp[r]++; askAi(r); return; }
    aiGone(r);
  };
  const aiGone = (r: number) => {
    if (rConn[r]) {
      heldByAi--;
      // The exception skips release(): nobody can use this connection again until the server restarts.
      if (c.leaksOnError && !c.fallback) { rConn[r] = 0; rInst[r].leaked++; } else release(r);
    }
    leave(r, c.fallback ? FALLBACK : AIERR);
  };
  const callPay = (r: number) => {
    rPhase[r] = 2;
    const down = now >= payFrom && now < payTo;
    at(now + (down ? A.payTimeoutS : A.payS * (0.5 + draw(rPerson[r]))), PAYRET, r, down ? -rGen[r] - 1 : rGen[r]);
  };

  /* ---------- housekeeping ---------- */
  const sweep = () => {
    let busy = 0; let waiting = 0; let leaked = 0; let ready = 0;
    for (const k of insts) {
      // pg closes connections nobody used for 10 seconds.
      const close = Math.min(k.minIdle, k.idle); k.open -= close; k.idle -= close; dbOpen -= close; k.minIdle = k.idle;
      busy += k.open - k.idle; waiting += k.waiting; leaked += k.leaked; if (k.ready <= now) ready++;
    }
    x.busy += busy; x.waiting += waiting; x.leaked += leaked; x.heldByAi += heldByAi; x.inflight += inflight; x.inst += insts.length;
    const cap = Math.min(insts.length * c.poolMax, dbRoom); x.cap += cap;
    if (waiting > 0 && busy >= 0.95 * cap) x.fullSamples++;
    x.slots += ready * A.slots; x.samples++;
    if (insts.length > baseInst) {
      if (inflight > 0.3 * A.slots * insts.length) quietSince = now;
      else if (now - quietSince > A.idleScaleDownS) { insts[insts.length - 1].draining = true; quietSince = now; }
      for (let i = insts.length - 1; i >= baseInst; i--) if (insts[i].draining && insts[i].inflight === 0) { dbOpen -= insts[i].open; insts.splice(i, 1); }
    }
  };
  /** Redeploy: fresh servers, empty pools. Everything in progress fails. */
  const restart = () => {
    x.restart = true;
    for (const k of insts) { k.idle = 0; k.waiting = 0; k.qHead = k.qTail = -1; }
    insts = Array.from({ length: baseInst }, () => newInst(now)); dbOpen = 0; heldByAi = 0;
    const n = rn;
    for (let r = 0; r < n; r++) if (rPhase[r]) { if (rCall[r]) { aiInFlight--; rCall[r] = 0; } rConn[r] = 0; rQueued[r] = 0; leave(r, RESTART); }
  };
  const closeMinute = (m: number) => {
    // Quiet minutes have too few page loads to judge, so look back until there are 20 (at most 15 minutes).
    let good = x.pageOk; let bad = x.pageFail;
    for (let i = m - 1; i >= 0 && i > m - 15 && good + bad < 20; i--) { good += auxes[i].pageOk; bad += auxes[i].pageFail; }
    const pagesOk = good + bad ? good / (good + bad) : 1;
    let p95 = 0;
    if (latN) { let s = 0; for (let b = 0; b < 100; b++) { s += lat[b]; if (s >= 0.95 * latN) { p95 = 10 ** ((b + 0.5) / 20) / 1000; break; } } } else if (m) p95 = frames[m - 1].p95;
    const isDown = pagesOk < 0.5;
    if (isDown) { downMinutes++; diedAt ??= m; downRun++; } else downRun = 0;
    const s = Math.max(1, x.samples); const queued = tickets.length - ticketHead;
    const node = (load: number, queue: number, rate: number, health: Health): NodeState => ({ load: Math.max(0, Math.min(1, load)), queue: Math.round(queue), rate, health });
    const dbLoad = x.busy / Math.max(1, x.cap); const pages = x.pageOk + x.pageFail; const all = fOk + fFail;
    const aiBad = x.aiBad / Math.max(1, x.aiCalls); const slow = aiIsSlow(x, launch);
    const payN = x.payOk + x.payFail; const payBad = (x.payWhy[PAYERR] + x.paySaved) / Math.max(1, payN);
    const trouble = m >= launch.aiTrouble[0] && m < launch.aiTrouble[1];
    if (!(m >= launch.payTrouble[0] && m < launch.payTrouble[1])) savedOrders = 0;
    const nodes: Frame['nodes'] = {
      visitors: node(arrivals, x.room, arrivals, x.room > 0 || pagesOk < 0.9 ? 'strained' : 'ok'),
      web: node(x.inflight / Math.max(1, x.slots), 0, all, isDown ? 'down' : pagesOk < 0.95 || x.pageWhy[FULL] > 0.05 * pages ? 'strained' : 'ok'),
      db: node(dbLoad, x.waiting / s, x.dbDone, (dbFull(x) && pagesOk < 0.9) || x.refused > 0.1 * Math.max(10, all) ? 'down' : dbLoad > 0.75 || x.refused > 0 ? 'strained' : 'ok'),
      ai: node(Math.max(x.aiCalls / 60 / (A.aiLimitRps * (trouble ? 1 : 3)), aiBad), aiInFlight, x.aiCalls, x.aiCalls >= 5 && aiBad > 0.5 ? 'down' : slow ? 'strained' : 'ok'),
      pay: node(Math.max(payBad, payN / 6000), savedOrders, payN, payBad > 0.5 ? 'down' : payBad > 0.1 ? 'strained' : 'ok'),
      support: node(c.supportStaff ? staffBusy / c.supportStaff : queued ? 1 : 0, queued, fTickets, queued > 20 * c.supportStaff ? 'down' : queued > 5 * c.supportStaff ? 'strained' : 'ok'),
    };
    frames.push({
      minute: m, nodes, arrivals, online, ok: fOk, failed: fFail, signups: fSign, sales: fSales, tickets: fTickets, aiCalls: x.aiCalls, pagesOk, p95,
      sumFailed: tFail, sumLostSignups: lostSign, sumLostMoney: lostSales * launch.price, sumSales: tSales, sumAiBill: tAi * launch.aiCost,
    });
    auxes.push(x); x = blank(); lat.fill(0); latN = 0; arrivals = fOk = fFail = fSign = fSales = fTickets = 0;
    x.room = roomWait;
    if (downRun > 0 && downRun % A.restartAfterMin === 0) restart();
  };

  /* ---------- run ---------- */
  let ip = 0; let nextSweep = 10; let minute = 0;
  for (;;) {
    const ta = ip < N ? born[ip] : Infinity; const te = hn ? ht[0] : Infinity;
    const t = ta < te ? ta : te;
    if (nextSweep <= t) {
      if (t === Infinity && nextSweep > 86400) break;
      now = nextSweep; nextSweep += 10; sweep();
      // After midnight nobody new comes; requests still running finish inside the last minute's numbers.
      if (now % 60 === 0 && minute < DAY - 1) closeMinute(minute++);
      else if (now === 86400) { unanswered += tickets.length - ticketHead + staffBusy; }
      continue;
    }
    now = t;
    if (ta < te) {
      const p = ip++; arrivals++; online++;
      if (c.waitingRoom > 0) {
        // The waiting room shows the wait. People stay if it is shorter than their patience (2 to 20 minutes).
        const wait = Math.max(0, roomFree - now); const patience = 120 + 1080 * (mix(seed ^ 0x77, p) / 4294967296);
        if (wait > patience) { gone(p, -1); continue; }
        roomFree = Math.max(roomFree, now) + 60 / c.waitingRoom;
        if (wait > 0) { roomWait++; if (roomWait > x.room) x.room = roomWait; at(now + wait, ACT, p, 2); continue; }
      }
      person(p);
      continue;
    }
    const type = ha[0] & 15; const id = ha[0] >>> 4; const g = hg[0]; drop();
    if (type === ACT) { if (g === 1) request(id); else { if (g === 2) roomWait--; person(id); } continue; }
    if (type === TICKET) {
      if (now >= 86400) continue;
      if (ticketHead < tickets.length) { ticketHead++; at(now + A.ticketS * (0.5 + mix(seed ^ 0x99, ticketHead) / 4294967296), TICKET, 0, 0); } else staffBusy--;
      continue;
    }
    if (rGen[id] !== (g < 0 ? -g - 1 : g)) continue; // that request is over
    switch (type) {
      case DBDONE:
        x.dbDone++;
        if (rPhase[id] === 1 && rKind[id] === CHAT) { rPhase[id] = 2; if (c.holdsConn) heldByAi++; else release(id); askAi(id); } else { release(id); leave(id, rSaved[id] ? LATER : OK); }
        break;
      case QTIMEOUT: if (rQueued[id] && now - rBorn[id] >= poolWait - 1e-6) { unqueue(id); leave(id, NOCONN); } break;
      case PATIENCE: if (!rDone[id]) { rDone[id] = 1; settle(rPerson[id], rKind[id], rBorn[id], GAVEUP); } break;
      case AIOK:
        aiInFlight--; rCall[id] = 0; guardDone(rInst[id], true); rPhase[id] = 3;
        if (rConn[id]) { heldByAi--; query(id); } else getConn(id);
        break;
      case AIBAD: aiInFlight--; rCall[id] = 0; aiFailed(id); break;
      case SDKTRY: callAi(id); break;
      case PAYRET:
        rPhase[id] = 3;
        if (g < 0) { if (!c.payLater) { leave(id, PAYERR); break; } rSaved[id] = 1; }
        getConn(id);
        break;
    }
  }
  closeMinute(minute);

  let peak = 1; for (const f of frames) if (f.arrivals > peak) peak = f.arrivals;
  for (const f of frames) f.nodes.visitors.load = f.arrivals / peak;
  return {
    company, launch, seed, frames, events: story(frames, auxes, launch, c, diedAt), survived: diedAt === null, downMinutes, diedAt,
    totals: {
      visitors: N, requests, ok: tOk, failed: tFail, signups: tSign, lostSignups: lostSign, sales: tSales, revenue: tSales * launch.price, lostMoney: lostSales * launch.price,
      aiCalls: tAi, aiBill: tAi * launch.aiCost, tickets: tTickets, ticketsUnanswered: unanswered, peakInstances: peakInst,
    },
  };
}

/* ---------- what happened, in words, with causes read from what was saturated ---------- */

const aiIsSlow = (x: Aux, l: Launch) => {
  const answered = x.aiCalls - x.aiReject;
  return x.aiCalls >= 5 && ((answered > 0 && x.aiLat / answered > (2.5 * l.aiMs) / 1000) || x.aiBad / x.aiCalls > 0.1);
};
/** The pool was full with people in line for a third of the minute or more. */
const dbFull = (x: Aux) => x.samples > 0 && x.fullSamples * 3 >= x.samples;

type Key = 'crowd' | 'ai' | 'leak' | 'db' | 'scale' | 'refused' | 'full' | 'web' | 'slow' | 'chat' | 'pay' | 'support' | 'room';
interface Ep { key: Key; from: number; to: number; node: NodeId; kind: 'strained' | 'down'; text: string; back: string; cause: Key | null }

function story(frames: Frame[], xs: Aux[], l: Launch, c: Company, diedAt: number | null): DayEvent[] {
  const eps = new Map<Key, Ep>();
  /** One episode per kind of trouble: from its first bad minute to its last. Needs `hold` bad minutes out of 5. */
  const find = (key: Key, bad: (x: Aux, f: Frame, m: number) => boolean, hold: number, node: NodeId, kind: Ep['kind'], text: string, back = '') => {
    let from = -1; let to = -1; let n = 0; const flag = new Uint8Array(DAY);
    for (let m = 0; m < DAY; m++) {
      flag[m] = bad(xs[m], frames[m], m) ? 1 : 0; n += flag[m] - (m >= 5 ? flag[m - 5] : 0);
      if (flag[m] && n >= hold) { if (from < 0) { from = m; while (from > 0 && m - from < 4 && flag[from - 1]) from--; } to = m; }
    }
    if (from >= 0) eps.set(key, { key, from, to, node, kind, text, back, cause: null });
  };
  const share = (a: number, b: number) => (b > 0 ? a / b : 0);
  const avg = l.visitors / DAY;
  const rejects = xs.reduce((a, x) => a + x.aiReject, 0); const slowest = xs.reduce((a, x) => (x.aiCalls - x.aiReject > 4 ? Math.max(a, x.aiLat / (x.aiCalls - x.aiReject)) : a), 0);
  find('crowd', (_x, f) => f.arrivals > 2.5 * avg, 3, 'visitors', 'strained', 'The launch crowd arrives');
  find('ai', (x) => aiIsSlow(x, l), 2, 'ai', 'strained', slowest > (2.5 * l.aiMs) / 1000 ? 'OpenAI slows down' : rejects ? 'OpenAI rejects our calls' : 'AI calls fail', 'OpenAI is fast again');
  find('leak', (x) => share(x.leaked, x.cap) > 0.25, 2, 'db', 'strained', 'Failed chats never give their database connection back');
  // A full pool is only a disaster once people get hurt; before that it is a warning.
  const hurt = (x: Aux) => dbFull(x) && x.pageFail > 0.1 * (x.pageOk + x.pageFail);
  find('db', hurt, 1, 'db', 'down', 'Every database connection is taken', 'Database connections are free again');
  if (!eps.has('db')) find('db', dbFull, 2, 'db', 'strained', 'Every database connection is in use', 'Database connections are free again');
  find('refused', (x, f) => x.refused > Math.max(5, 0.05 * (f.ok + f.failed)), 2, 'db', 'down', 'The database refuses new connections');
  find('full', (x) => x.pageWhy[FULL] > 0.1 * (x.pageOk + x.pageFail), 2, 'web', 'down', 'Every server is full');
  const died = diedAt !== null;
  if (died) {
    let last = 0; for (const f of frames) if (f.pagesOk < 0.5) last = f.minute;
    eps.set('web', { key: 'web', from: diedAt, to: last, node: 'web', kind: 'down', text: 'Nobody can log in', back: 'People can log in again', cause: null });
  } else find('slow', (_x, f) => f.pagesOk < 0.9, 2, 'web', 'strained', 'Some people cannot log in', 'Everybody can log in again');
  const chats = (x: Aux) => x.chatOk + x.chatFail + x.chatFallback;
  find('chat', (x) => chats(x) >= 5 && x.chatFail > 0.5 * chats(x), 2, 'web', 'down', 'Most chats fail', 'Chats work again');
  if (xs.some((x) => x.payWhy[PAYERR] || x.paySaved)) {
    const first = xs.findIndex((x) => x.payWhy[PAYERR] || x.paySaved); let last = first; xs.forEach((x, m) => { if (x.payWhy[PAYERR] || x.paySaved) last = m; });
    eps.set('pay', { key: 'pay', from: first, to: last, node: 'pay', kind: 'down', text: c.payLater ? 'Payments go down, orders are saved for later' : 'Payments go down', back: 'Payments work again', cause: null });
  }
  find('support', (_x, f) => f.nodes.support.queue > 20 * Math.max(1, c.supportStaff), 3, 'support', 'down', 'Support is flooded', 'Support has caught up');
  find('room', (x) => x.room > 2 * Math.max(1, c.waitingRoom), 3, 'visitors', 'strained', 'New visitors wait in line', 'The line is gone');
  const firstBig = xs.findIndex((x) => x.samples > 0 && x.inst / x.samples >= Math.max(1, c.instances) * 2);
  if (firstBig >= 0 && eps.has('refused')) eps.set('scale', { key: 'scale', from: firstBig, to: firstBig, node: 'web', kind: 'strained', text: 'More servers start, each one opens more connections', back: '', cause: null });

  /** Add up what the minutes around the start looked like. */
  const around = (e: Ep, get: (x: Aux) => number) => { let s = 0; for (let m = Math.max(0, e.from - 1); m <= Math.min(DAY - 1, e.from + 2); m++) s += get(xs[m]); return s; };
  /** The first of these troubles that was going on (or started within 3 minutes) when `e` began. */
  const active = (e: Ep, ...keys: Key[]) => keys.find((k) => { const o = eps.get(k); return !!o && o !== e && o.from <= e.from + 3 && o.to >= e.from - 5; }) ?? null;
  const byWhy = (e: Ep, get: (x: Aux) => number[]): Key | null => {
    const sum = WHY.map((_, i) => around(e, (x) => get(x)[i]));
    const top = sum.indexOf(Math.max(...sum));
    if (top === REFUSED) return active(e, 'refused', 'db', 'crowd');
    if (top === FULL) return active(e, 'full', 'db', 'refused', 'crowd');
    if (top === AIERR) return active(e, 'ai');
    if (top === PAYERR) return active(e, 'pay');
    // Waited too long: for a connection if the pool was full, else for the AI.
    return active(e, 'db', 'refused', 'ai', 'crowd');
  };
  for (const e of eps.values()) {
    if (e.key === 'leak') e.cause = active(e, 'ai');
    if (e.key === 'db') {
      const busy = around(e, (x) => x.busy); const leaked = around(e, (x) => x.leaked); const held = around(e, (x) => x.heldByAi);
      e.cause = leaked > 0.5 * busy ? active(e, 'leak', 'ai') : held + leaked > 0.5 * busy ? active(e, 'ai', 'crowd') : active(e, 'crowd');
    }
    if (e.key === 'scale') e.cause = active(e, 'db', 'ai', 'crowd');
    if (e.key === 'refused') e.cause = active(e, 'scale', 'db', 'crowd');
    if (e.key === 'full') e.cause = active(e, 'db', 'ai', 'crowd');
    if (e.key === 'web' || e.key === 'slow') e.cause = byWhy(e, (x) => x.pageWhy);
    if (e.key === 'chat') e.cause = byWhy(e, (x) => x.chatWhy);
    if (e.key === 'room') e.cause = active(e, 'crowd');
    if (e.key === 'support') {
      // Whoever wrote most of the tickets so far.
      const from = [0, 0, 0, 0]; for (let m = 0; m <= e.from; m++) xs[m].ticketFrom.forEach((n, i) => (from[i] += n));
      const top = from.indexOf(Math.max(...from));
      const has = (...k: Key[]) => k.find((q) => (eps.get(q)?.from ?? Infinity) <= e.from) ?? null;
      e.cause = top === PAY ? has('pay', 'web', 'db') : top === CHAT ? has('chat', 'ai') : has('web', 'slow', 'refused', 'db');
    }
  }
  // Causes that loop (a full pool and a leak feed each other) are cut where the later one points back.
  for (const e of eps.values()) { const seen = new Set<Key>([e.key]); for (let o: Ep | undefined = e; o?.cause; o = eps.get(o.cause)) { if (seen.has(o.cause)) { o.cause = null; break; } seen.add(o.cause); } }
  // The crowd is only news when it broke something.
  if (![...eps.values()].some((e) => e.cause === 'crowd')) eps.delete('crowd');
  // A cause cannot start after its effect: both were seen inside the same few minutes.
  for (let i = 0; i < 6; i++) for (const e of eps.values()) { const o = e.cause && eps.get(e.cause); if (o && o.from > e.from) o.from = e.from; }

  const depth = (e: Ep): number => { const o = e.cause ? eps.get(e.cause) : undefined; return o ? 1 + depth(o) : 0; };
  const list: { m: number; d: number; ep: Ep; back: boolean; restart?: boolean }[] = [...eps.values()].map((ep) => ({ m: ep.from, d: depth(ep), ep, back: false }));
  for (const ep of eps.values()) if (ep.back && ep.to < DAY - 1 && !(ep.key === 'db' && died) && !(ep.key === 'chat' && died)) list.push({ m: ep.to + 1, d: 100 + depth(ep), ep, back: true });
  const web = eps.get('web');
  if (web) for (let m = Math.min(DAY - 1, web.to + 1); m >= Math.max(web.from, web.to - 10); m--) if (xs[m].restart) { list.push({ m, d: 50, ep: web, back: true, restart: true }); break; }
  list.sort((a, b) => a.m - b.m || a.d - b.d);
  const start = new Map<Key, number>(); const backAt = new Map<Key, number>(); let restartAt: number | null = null;
  return list.map((e, i) => {
    const { ep } = e;
    if (!e.back) { start.set(ep.key, i); return { minute: e.m, node: ep.node, kind: ep.kind, text: ep.text, cause: ep.cause ? start.get(ep.cause) ?? null : null }; }
    if (e.restart) { restartAt = i; return { minute: e.m, node: 'web', kind: 'back', text: 'The team restarts the servers', cause: start.get('web') ?? null }; }
    // Back: because of the restart, or because the thing that caused it came back, or by itself (outside our control).
    let cause: number | null = ep.key === 'web' ? restartAt : null;
    for (let o = ep.cause; o && cause === null; o = eps.get(o)?.cause ?? null) cause = backAt.get(o) ?? null;
    backAt.set(ep.key, i);
    return { minute: e.m, node: ep.node, kind: 'back', text: ep.back, cause };
  });
}
