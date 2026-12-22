import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { DEMO } from '../src/repo/demo.ts';
import { read } from '../src/repo/reader.ts';
import { rng } from '../src/sim/engine.ts';
import { simulateDay } from '../src/company/engine.ts';
import { fluidDay } from '../src/company/fluid.ts';
import { SCENARIOS, toCompany, type Company, type Launch, type ScenarioId } from '../src/company/types.ts';

const IDS = Object.keys(SCENARIOS) as ScenarioId[];
const demo = toCompany(read(DEMO.name, DEMO.files).settings);
/** A sensible plan: free the connection, cap and time-limit AI calls, answer politely. */
const fixed: Company = { ...demo, holdsConn: false, leaksOnError: false, sdkRetries: 1, appRetries: 0, timeoutMs: 30_000, aiCap: 40, fallback: true };
const day = (c: Company, id: ScenarioId, seed = 7) => simulateDay(c, SCENARIOS[id].launch, seed);
const say = (s: string) => process.stdout.write(s + '\n');
const runs = IDS.flatMap((id) => [demo, fixed].map((c) => { const t = performance.now(); const run = day(c, id); return { id, plan: c === demo ? 'demo' : 'fixed', run, ms: performance.now() - t }; }));
const get = (id: ScenarioId, plan: string) => runs.find((r) => r.id === id && r.plan === plan)!.run;

test('prints the five days', () => {
  for (const { id, plan, run: r, ms } of runs) {
    say(`${id} / ${plan}: survived ${r.survived}, died ${r.diedAt}, down ${r.downMinutes} min, lost $${r.totals.lostMoney}, ${Math.round(ms)} ms`);
    if (plan === 'demo') for (const [i, e] of r.events.entries()) say(`    ${i}. ${e.minute} ${e.node} ${e.kind}: ${e.text} <- ${e.cause}`);
  }
});

test('same input, same day', () => {
  expect(day(demo, 'ai-slow')).toEqual(get('ai-slow', 'demo'));
  expect(day(demo, 'ai-slow', 8).totals).not.toEqual(get('ai-slow', 'demo').totals);
});

test('every request ends once, money adds up, causes come first', () => {
  for (const { run: r } of runs) {
    const t = r.totals; const end = r.frames[1439];
    const sum = (k: 'arrivals' | 'ok' | 'failed' | 'signups' | 'sales' | 'tickets' | 'aiCalls') => r.frames.reduce((a, f) => a + f[k], 0);
    expect(r.frames.length).toBe(1440);
    expect(t.ok + t.failed).toBe(t.requests);
    expect([sum('arrivals'), sum('ok'), sum('failed'), sum('signups'), sum('sales'), sum('tickets'), sum('aiCalls')]).toEqual([t.visitors, t.ok, t.failed, t.signups, t.sales, t.tickets, t.aiCalls]);
    expect(end.online).toBe(0);
    expect(t.revenue).toBe(t.sales * r.launch.price);
    expect([end.sumLostMoney, end.sumSales, end.sumFailed, end.sumLostSignups]).toEqual([t.lostMoney, t.sales, t.failed, t.lostSignups]);
    r.events.forEach((e, i) => { if (i) expect(e.minute).toBeGreaterThanOrEqual(r.events[i - 1].minute); if (e.cause !== null) expect(e.cause).toBeLessThan(i); });
  }
});

test('two plans face the same people', () => {
  for (const id of IDS) {
    const [a, b] = [get(id, 'demo'), get(id, 'fixed')]; const price = a.launch.price;
    expect(a.frames.map((f) => f.arrivals)).toEqual(b.frames.map((f) => f.arrivals));
    expect(a.totals.signups + a.totals.lostSignups).toBe(b.totals.signups + b.totals.lostSignups);
    expect(a.totals.sales + a.totals.lostMoney / price).toBe(b.totals.sales + b.totals.lostMoney / price);
  }
});

test('the story: normal is fine, a slow AI kills the demo app through the database, the fix survives', () => {
  for (const seed of [1, 2, 3, 7]) {
    expect(day(demo, 'normal', seed).survived).toBe(true);
    const r = day(demo, 'ai-slow', seed); const from = r.launch.aiTrouble[0];
    expect(r.survived).toBe(false);
    expect(r.diedAt!).toBeGreaterThanOrEqual(from);
    expect(r.diedAt!).toBeLessThan(from + 15);
    expect(day(fixed, 'ai-slow', seed).survived).toBe(true);
  }
  const ev = get('ai-slow', 'demo').events; const chain: string[] = [];
  for (let i: number | null = ev.findIndex((e) => e.text === 'Nobody can log in'); i !== null; i = ev[i].cause) chain.push(ev[i].node);
  expect(chain).toEqual(['web', 'db', 'ai']);
});

test('the fast model agrees with the full engine on most random plans', () => {
  // Seed 99 was not used while the fast model was being written.
  const next = rng(99); const pick = <T,>(a: T[]) => a[Math.floor(next() * a.length)];
  let same = 0; let dead = 0; let caught = 0; let ms = 0; const n = 200;
  for (let i = 0; i < n; i++) {
    const holdsConn = next() < 0.5;
    const c: Company = {
      ...demo, holdsConn, leaksOnError: holdsConn && next() < 0.5, instances: pick([1, 2, 4, 8]), poolMax: pick([5, 10, 20, 40]), poolWaitMs: pick([0, 0, 3000, 10_000]),
      sdkRetries: pick([0, 1, 2]), appRetries: pick([0, 0, 2]), timeoutMs: pick([10_000, 30_000, 600_000]), aiCap: pick([0, 0, 10, 40]), breaker: next() < 0.3, fallback: next() < 0.5,
      autoscale: next() < 0.7, maxInstances: pick([5, 20]), dbMax: pick([60, 100, 200]), waitingRoom: pick([0, 0, 0, 60, 120]), payLater: next() < 0.5,
    };
    const l = SCENARIOS[IDS[i % 5]].launch; const full = simulateDay(c, l, 7);
    const t = performance.now(); const fast = fluidDay(c, l); ms += performance.now() - t;
    if (fast.survived === full.survived) same++;
    if (!full.survived) { dead++; if (!fast.survived) caught++; }
  }
  say(`fast model: same verdict ${same}/${n}; sees ${caught} of ${dead} real deaths; ${(ms / n).toFixed(1)} ms per day`);
  expect(same / n).toBeGreaterThan(0.85);
}, 120_000);

test('next to the real app: logins during the launch', () => {
  // The real test: 1 server, 10 connections, 60 page loads and 9 chats a second, AI 8x slower, 25% rejected, 7.5 calls/s.
  // Here: 40 visitors/s, each 1 page + 0.5 login, 0.5 * 0.45 chats. Minutes instead of 45 seconds, people instead of a fixed rate.
  const real = JSON.parse(readFileSync(new URL('../reality/results.json', import.meta.url), 'utf8')).loginAnsweredWithin8sPct;
  const launch: Launch = { ...SCENARIOS['ai-slow'].launch, visitors: 400_000, spike: (40 * 60 * 1440) / 400_000, signupRate: 0.5, payRate: 0, chatsPerUser: 0.45, aiSlowX: 8, aiTrouble: [545, 560] };
  const look = (c: Company) => { const f = simulateDay(c, launch, 7, { slots: 1e6, aiLimitRps: 7.5, restartAfterMin: 1e9 }).frames.slice(548, 558); return (100 * f.reduce((a, x) => a + x.pagesOk, 0)) / f.length; };
  const one = { ...demo, instances: 1, autoscale: false };
  const before = look(one); const after = look({ ...one, holdsConn: false, leaksOnError: false, sdkRetries: 1, aiCap: 80, fallback: true });
  say(`logins answered, before: real ${real.before.real.launch}% / simulated ${before.toFixed(1)}%; after: real ${real.after.real.launch}% / simulated ${after.toFixed(1)}%`);
  expect(Math.abs(before - real.before.real.launch)).toBeLessThan(10);
  expect(Math.abs(after - real.after.real.launch)).toBeLessThan(5);
});
