import type { Change, Company, Launch, Plan } from './types.ts';

/**
 * What the extra things cost for one day. Assumptions, not measurements:
 * a small always-on server is about $60 a month, a support person about $160 a day.
 */
export const COST = { serverDay: 2, supportDay: 160 };

const uniq = <T,>(a: T[]) => [...new Set(a)];
const times = (n: number) => (n === 0 ? 'zero times' : n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
const secs = (ms: number) => (ms === 0 ? 'forever' : ms >= 120_000 ? `${Math.round(ms / 60_000)} minutes` : `${ms / 1000} seconds`);

/** Arrivals in the busiest minute. */
export const peakPerMinute = (l: Launch) => (l.visitors / 1440) * l.spike;

/**
 * Every setting a plan may change, and how we say it. `code` is true only for
 * the settings makePatch() in src/repo/patch.ts can write into the repo.
 */
type Row = { key: keyof Company; code: boolean; say: (a: Company, b: Company) => string };
const ROWS: Row[] = [
  { key: 'holdsConn', code: true, say: () => 'Close the database connection before calling OpenAI' },
  // On its own this is not something the patch writes. Together with holdsConn it is (see changesFrom).
  { key: 'leaksOnError', code: false, say: () => 'Give the database connection back when a request fails' },
  { key: 'aiCap', code: true, say: (_, b) => `Allow at most ${b.aiCap} AI calls at once on each server` },
  { key: 'breaker', code: true, say: () => 'Pause AI calls while most of them fail' },
  { key: 'fallback', code: true, say: () => 'Show a polite answer when OpenAI is not available' },
  { key: 'sdkRetries', code: true, say: (a, b) => `Retry a failed AI call ${times(b.sdkRetries)} instead of ${times(a.sdkRetries)}` },
  { key: 'appRetries', code: true, say: (_, b) => (b.appRetries ? `Repeat the AI call in your own code at most ${times(b.appRetries)}` : 'Stop repeating the AI call in your own code') },
  { key: 'timeoutMs', code: true, say: (a, b) => `Wait at most ${secs(b.timeoutMs)} for OpenAI instead of ${secs(a.timeoutMs)}` },
  { key: 'poolMax', code: true, say: (a, b) => `Give each server ${b.poolMax} database connections instead of ${a.poolMax}` },
  { key: 'poolWaitMs', code: true, say: (a, b) => `Wait ${secs(b.poolWaitMs)} for a database connection instead of ${secs(a.poolWaitMs)}` },
  { key: 'instances', code: false, say: (a, b) => `Run ${b.instances} servers instead of ${a.instances}` },
  { key: 'maxInstances', code: false, say: (a, b) => `Let at most ${b.maxInstances} servers start instead of ${a.maxInstances}` },
  { key: 'waitingRoom', code: false, say: (_, b) => `Add a waiting room: ${b.waitingRoom} new visitors a minute` },
  { key: 'payLater', code: false, say: () => 'Save the order and charge later when payments are down' },
  { key: 'supportStaff', code: false, say: (a, b) => `Put ${b.supportStaff} people on support instead of ${a.supportStaff}` },
];
export const PLAN_KEYS = ROWS.map((r) => r.key);

/** The settings that differ between two companies. */
export const differs = (a: Company, b: Company) => PLAN_KEYS.filter((k) => a[k] !== b[k]);

/** The difference between two companies, in plain English. */
export function changesFrom(a: Company, b: Company): Change[] {
  const diff = differs(a, b);
  return ROWS.filter((r) => diff.includes(r.key))
    // Letting go of the connection before the AI call also ends the leak: one edit, one line.
    .filter((r) => !(r.key === 'leaksOnError' && diff.includes('holdsConn')))
    .map((r) => ({ label: r.say(a, b), code: r.code }));
}

/** Extra dollars for the day, compared with today's company. */
export function extraCost(a: Company, b: Company): number {
  const servers = (c: Company) => (c.autoscale ? c.maxInstances : c.instances);
  return Math.max(0, servers(b) - servers(a)) * COST.serverDay + Math.max(0, b.supportStaff - a.supportStaff) * COST.supportDay;
}

/** A round number people would really type. */
const round = (n: number) => { const step = n >= 1000 ? 100 : n >= 200 ? 50 : 10; return Math.max(step, Math.round(n / step) * step); };

/**
 * Every plan we try: a full grid. Plan 0 is always today's company, unchanged.
 * Left out: a limit or a breaker without a polite answer (it would only swap one error for another),
 * new pool sizes that ask the database for more connections than it has,
 * a waiting room that never fills, and pay-later on a day when payments work.
 */
export function makePlans(c: Company, l: Launch): Plan[] {
  const conn = c.holdsConn || c.leaksOnError ? [true, false] : [false];
  const caps = uniq([c.aiCap, 20, 60]);
  const guards = caps.flatMap((aiCap) => uniq([c.breaker, true]).map((breaker) => ({ aiCap, breaker, fallback: c.fallback || aiCap > 0 || breaker })));
  if (!c.fallback && !c.breaker && !c.aiCap) guards.push({ aiCap: 0, breaker: false, fallback: true });
  const retries = [{ sdkRetries: c.sdkRetries, appRetries: c.appRetries }];
  if (c.appRetries > 0 || c.sdkRetries > 1) retries.push({ sdkRetries: Math.min(1, c.sdkRetries), appRetries: 0 });
  const timeouts = uniq([c.timeoutMs, 20_000]).filter((t) => t === c.timeoutMs || t < c.timeoutMs || !c.timeoutMs);

  // Servers and pool together: what counts is servers x pool against what the database accepts.
  const now = c.autoscale ? c.maxInstances : c.instances;
  const fit = (n: number) => Math.max(1, Math.floor((c.dbMax * 0.9) / n));
  const sizes = uniq([now, now * 2]).filter((n) => n <= c.dbMax * 0.9);
  const servers = [
    { poolMax: c.poolMax, n: now },
    ...sizes.map((n) => ({ poolMax: fit(n), n })),
  ].filter((x, i, all) => all.findIndex((y) => y.n === x.n && y.poolMax === x.poolMax) === i)
    .map(({ poolMax, n }) => (n === now ? { poolMax } : c.autoscale ? { poolMax, maxInstances: n } : { poolMax, instances: n }));

  const peak = peakPerMinute(l);
  const payTrouble = l.payTrouble[1] > l.payTrouble[0];
  const rooms = uniq([c.waitingRoom, ...(payTrouble ? [0.6] : [0.7, 0.4]).map((x) => round(peak * x))])
    .filter((r) => r === c.waitingRoom || r < peak);
  const pays = payTrouble ? uniq([c.payLater, true]) : [c.payLater];
  const staff = [c.supportStaff, c.supportStaff + 3];

  const out: Plan[] = [];
  for (const holds of conn) for (const g of guards) for (const r of retries) for (const timeoutMs of timeouts)
    for (const sv of servers) for (const waitingRoom of rooms) for (const payLater of pays) for (const supportStaff of staff) {
      const company: Company = {
        ...c, holdsConn: holds && c.holdsConn, leaksOnError: holds && c.leaksOnError,
        ...g, ...r, timeoutMs, ...sv, waitingRoom, payLater, supportStaff,
      };
      out.push({ id: out.length, company, changes: changesFrom(c, company) });
    }
  return out;
}
