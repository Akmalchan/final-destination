import { ASSUME as A, arrivalShape } from './engine.ts';
import type { Company, Launch } from './types.ts';

/**
 * The same company as engine.ts, but as flows instead of people: how many chats per second start, how many
 * connections they hold, how long the line gets. Randomness enters only through the M/M/c waiting formula.
 * Used to screen hundreds of plans; the full engine has the last word.
 */
export interface Fluid { survived: boolean; lostMoney: number; downMinutes: number; diedAt: number | null; pagesOk: number[] }

const DT = 5;
let shapeKey = ''; let shapeVal: ReturnType<typeof arrivalShape> = new Float64Array(0);
const shapeOf = (l: Launch) => { const k = l.launchMinute + '/' + l.spike; if (k !== shapeKey) { shapeVal = arrivalShape(l); shapeKey = k; } return shapeVal; };

/** Normal distribution function (Abramowitz-Stegun 26.2.17). */
const cdf = (z: number) => {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const q = 0.3989423 * Math.exp((-z * z) / 2) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z > 0 ? 1 - q : q;
};
const SG = A.aiSigma;
/** Log-normal answer time with this mean: chance to be done before `x`, and the mean of min(time, x). */
const doneBy = (mean: number, x: number) => (x <= 0 ? 0 : cdf(Math.log(x / mean) / SG + SG / 2));
const meanUpTo = (mean: number, x: number) => mean * cdf(Math.log(x / mean) / SG - SG / 2) + x * (1 - doneBy(mean, x));
/** Chance that a step fails for good when one try fails with chance f, and how many requests it takes. */
const forGood = (f: number) => f * (1 - A.refresh * (1 - f * (1 - A.refresh * (1 - f))));
const tryCount = (f: number) => 1 + A.refresh * f + (A.refresh * f) ** 2;

export function fluidDay(c: Company, l: Launch): Fluid {
  const shape = shapeOf(l);
  const base = Math.max(1, Math.round(c.instances)); const maxN = c.autoscale ? Math.max(base, Math.round(c.maxInstances)) : base;
  const room = Math.max(1, c.dbMax - A.dbReserved);
  const wait0 = Math.min(c.poolWaitMs > 0 ? c.poolWaitMs / 1000 : Infinity, A.maxDurationS);
  const timeout = Math.min(c.timeoutMs / 1000, A.maxDurationS);
  const m = l.chatsPerUser; const chatLag = (A.thinkS * (m + 1)) / 2; const payLag = A.readS + A.thinkS * m;
  const sdkN = c.sdkRetries + 1; const allN = sdkN * (c.appRetries + 1);
  const pagesOk: number[] = new Array(1440);

  let toLogin = 0; let toChat = 0; let payers = 0; // people between two steps
  let n = base; let quiet = 0; let held = 0; let qc = 0; let qp = 0; let leaked = 0; let line = 0; let amp = 1;
  let f = 0; let cf = 0; // failure share of page loads and of chats, last step
  let lost = 0; let down = 0; let downRun = 0; let died: number | null = null;

  for (let min = 0; min < 1440; min++) {
    const aiBad = min >= l.aiTrouble[0] && min < l.aiTrouble[1]; const payBad = min >= l.payTrouble[0] && min < l.payTrouble[1];
    const mean = (l.aiMs / 1000) * (aiBad ? l.aiSlowX : 1); const limit = A.aiLimitRps * (aiBad ? 1 : 3);
    const inTime = doneBy(mean, timeout); const upTo = meanUpTo(mean, timeout); const patient = doneBy(mean, A.chatPatienceS);
    let good = 0; let all = 0;
    for (let s = 0; s < 60; s += DT) {
      /* people */
      let arr = (shape[min] * l.visitors) / 60;
      if (c.waitingRoom > 0) {
        const w = line / c.waitingRoom; const stay = 1 - Math.max(0, Math.min(1, (w - 2) / 18));
        lost += arr * (1 - stay) * l.signupRate * l.payRate * DT;
        const want = arr * stay + line / DT; arr = Math.min(want, c.waitingRoom / 60); line = Math.max(0, (want - arr) * DT);
      }
      const F = forGood(f);
      const logins = toLogin / A.readS; toLogin += DT * (arr * (1 - F) * l.signupRate - logins);
      const ups = logins * (1 - F); lost += DT * l.payRate * (arr * F * l.signupRate + logins * F);
      const chats = Math.min(toChat / DT, toChat / chatLag);
      const pageRate = (arr + logins) * tryCount(f); const chatRate = chats * tryCount(cf);

      /* one chat at the AI: tries, time, outcome */
      const calls = chatRate * amp; const reject = 1 - (1 - (aiBad ? l.aiRejectShare : 0)) * Math.min(1, limit / Math.max(1e-9, calls));
      const bad = 1 - (1 - reject) * inTime; const never = bad ** allN; const k = bad > 0.999 ? allN : (1 - never) / (1 - bad);
      let hold = k * (reject * 0.25 + (1 - reject) * upTo) + (k - 1) * 0.9;
      amp = 0.8 * amp + 0.2 * k;
      let admitted = 1;
      if (c.breaker && bad ** sdkN > 0.5) admitted = 0.15;
      if (c.aiCap > 0) admitted = Math.min(admitted, (c.aiCap * n) / Math.max(1e-9, chatRate * hold));
      const aiOk = admitted * (1 - never); hold *= admitted;

      /* database connections */
      const cap = Math.min(n * c.poolMax, room); const free = Math.max(0, cap - leaked);
      const perChat = c.holdsConn ? hold + 2 * A.chatDbS : 2 * A.chatDbS;
      const work = chatRate * perChat + pageRate * A.pageDbS;
      const over = held; held -= Math.min(held, (held * DT) / Math.max(DT, perChat));
      const start = Math.min(qc + chatRate * DT, perChat < DT ? (free / perChat) * DT : Math.max(0, free - held));
      const before = qc + chatRate * DT; held += perChat < DT ? 0 : start;
      const served = before > 1e-9 ? Math.min(1, start / before) : free > 0 ? 1 : 0;
      qc = before * (1 - served); qp = (qp + pageRate * DT) * (1 - served);
      let wait = start > 1e-9 ? (qc / start) * DT : qc + qp > 0.5 || free <= 0 ? A.maxDurationS : 0;
      // Requests stop waiting at the pool's own limit, or when the host kills them.
      const trueWait = wait;
      const quit = Math.min(1, DT / wait0) * (wait > wait0 ? 1 : wait / wait0); qc *= 1 - quit; qp *= 1 - quit; wait = Math.min(wait, wait0);
      // Chance to wait too long although there is room on average: M/M/c over all pools
      // (servers are picked by least load). Near 100% the line has no time to reach its steady length, so the slack has a floor.
      const limitS = Math.min(A.pagePatienceS, wait0); let queueFail = trueWait > 0 ? 1 / (1 + (limitS / trueWait) ** 3) : 0;
      const c1 = Math.max(0.5, free); const a1 = Math.min(c1, work);
      if (a1 > 0.05) { const b = (c1 - a1) / Math.sqrt(a1); const pw = 1 / (1 + (b * cdf(b)) / (0.3989423 * Math.exp((-b * b) / 2))); queueFail = Math.max(queueFail, pw * Math.exp((-Math.max(c1 - a1, 0.05 * c1) * limitS) / Math.max(0.02, perChat))); }
      // More pools than the database accepts: servers that cannot open a connection fail at once, and so attract more requests.
      const refused = n * c.poolMax > room && Math.max(over, held) + leaked > 0.97 * room ? 0.8 : 0;
      if (refused) { qc *= 0.5; qp *= 0.5; }
      const inflight = qc + qp + chatRate * hold; const full = Math.max(0, 1 - (n * A.slots) / Math.max(1, inflight));
      if (full > 0) { qc *= 1 - full; qp *= 1 - full; }
      f = Math.min(1, 1 - (1 - queueFail) * (1 - refused) * (1 - full));
      if (c.leaksOnError && !c.fallback && c.holdsConn) leaked = Math.min(cap, leaked + start * (1 - aiOk));

      /* chats, then money */
      const slack = Math.max(0.1, 1 - wait / A.chatPatienceS); const quick = k > 1.05 ? Math.min(patient, doneBy(Math.max(mean, hold / Math.max(0.05, admitted)), A.chatPatienceS * slack)) : slack < 1 ? doneBy(mean, A.chatPatienceS * slack) : patient;
      const reach = (1 - refused) * (1 - full) * (wait > A.chatPatienceS ? 0.05 : 1);
      const back = c.fallback ? reach * (1 - aiOk) : 0;
      cf = Math.min(1, Math.max(0, 1 - reach * aiOk * quick - back));
      const leave = forGood(cf) * A.leaveAfterFail + back * A.leaveAfterFallback;
      toChat = Math.max(0, toChat + DT * (ups * m - chats * (1 + (leave * m) / 2)));
      const pays = payers / payLag; const quitters = pays * m * leave;
      payers = Math.max(0, payers + DT * (ups * l.payRate - pays - quitters));
      lost += DT * quitters + DT * pays * forGood(payBad && !c.payLater ? 1 : f) + (payBad && c.payLater ? DT * pays * A.payLaterDeclined : 0);

      /* servers */
      if (inflight >= A.scaleAt * A.slots * n && n < maxN) n = Math.min(maxN, Math.max(n + 1, Math.ceil(inflight / (A.scaleAt * A.slots))));
      if (n > base && inflight < 0.3 * A.slots * n) { quiet += DT; if (quiet > A.idleScaleDownS) { leaked *= (n - 1) / n; n--; quiet = 0; } } else quiet = 0;
      good += pageRate * (1 - f); all += pageRate;
    }
    const ok = all > 0 ? good / all : 1; pagesOk[min] = ok;
    if (ok < 0.5) {
      down++; died ??= min; downRun++;
      if (downRun % A.restartAfterMin === 0) { n = base; held = qc = qp = leaked = 0; }
    } else downRun = 0;
  }
  return { survived: died === null, lostMoney: lost * l.price, downMinutes: down, diedAt: died, pagesOk };
}
