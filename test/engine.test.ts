import { describe, expect, it } from 'vitest';
import { Sim, simulate } from '../src/sim/engine.ts';
import { amplification, connectionsNeeded, erlangC, maxAttempts } from '../src/sim/theory.ts';
import { WORLD, type Settings, type World } from '../src/sim/types.ts';

const BASE: Settings = {
  instances: 2, poolMax: 10, poolWaitMs: 0, holdsConn: true, leaksOnError: true, sdkRetries: 2, appRetries: 2,
  timeoutMs: 600_000, aiCap: 0, breaker: false, fallback: false,
};
const NEVER = { launchAt: 1e9, launchEnd: 1e9 + 1 };

describe('engine', () => {
  it('gives the same run for the same seed, and a different one for another seed', () => {
    expect(simulate(BASE, WORLD, 3)).toEqual(simulate(BASE, WORLD, 3));
    expect(simulate(BASE, WORLD, 4).total).not.toBe(simulate(BASE, WORLD, 3).total);
  });

  it('gives the same run whether it plays in one go or in small steps', () => {
    const steps = new Sim(BASE, WORLD, 5);
    for (let t = 0; t <= WORLD.end; t += 0.37) steps.runUntil(t);
    steps.runUntil(WORLD.end);
    expect(steps.result()).toEqual(simulate(BASE, WORLD, 5));
  });

  it('survives a normal day', () => {
    const r = simulate(BASE, { ...WORLD, ...NEVER });
    expect(r.survived).toBe(true);
    expect(r.failed / r.total).toBeLessThan(0.001);
  });

  it('dies seconds after launch, with the pool full before the app goes down', () => {
    const r = simulate(BASE, WORLD);
    expect(r.survived).toBe(false);
    expect(r.diedAt! - WORLD.launchAt).toBeLessThanOrEqual(10);
    const when = (b: string) => r.beats.find((x) => x.beat === b)!.t;
    expect(when('launch')).toBeLessThan(when('poolFull'));
    expect(when('poolFull')).toBeLessThan(when('dead'));
  });

  it('loses connections for good when errors skip release()', () => {
    const w = { ...WORLD, rejectShare: 1 };
    const s = { ...BASE, sdkRetries: 0, appRetries: 0 };
    expect(simulate(s, w).leaked).toBe(20);
    expect(simulate(s, w).recoveredAt).toBeNull();
    expect(simulate({ ...s, leaksOnError: false }, w).leaked).toBe(0);
  });
});

describe('the simulation agrees with queueing theory', () => {
  // Page loads only, on a small busy pool: a plain M/M/c queue, so the exact answer is known.
  const s: Settings = { ...BASE, instances: 1, poolMax: 3, holdsConn: false, leaksOnError: false };
  const world = (pageRps: number): World => ({ ...WORLD, ...NEVER, chatRps: 0, pageRps, pageDbMs: 50, trafficX: 1, end: 1500, pagePatience: 1000 });

  for (const rps of [20, 40, 50]) {
    it(`at ${rps} requests a second`, () => {
      const w = world(rps);
      let arrived = 0;
      let queued = 0;
      const sim = new Sim(s, w, 11, (sig) => { if (sig === 'arrive') arrived++; else if (sig === 'queue') queued++; });
      sim.run();
      const load = connectionsNeeded(s, w, false);
      expect(load).toBeCloseTo(rps * 0.05);
      // Erlang C: how many have to wait.
      expect(Math.abs(queued / arrived - erlangC(3, load))).toBeLessThan(0.03);
      // Little's law: how many connections are busy on average.
      const busy = sim.seconds.reduce((a, x) => a + x.busy, 0) / sim.seconds.length;
      expect(Math.abs(busy - load)).toBeLessThan(0.12);
    });
  }

  it('matches known values', () => {
    expect(erlangC(1, 0.5)).toBeCloseTo(0.5);
    expect(erlangC(3, 2)).toBeCloseTo(4 / 9);
    expect(erlangC(10, 12)).toBe(1);
    expect(maxAttempts(BASE)).toBe(9);
    expect(amplification(0.5, 3)).toBeCloseTo(1.75);
    // On launch day the demo app needs far more connections than its 20.
    expect(connectionsNeeded(BASE, WORLD, false)).toBeLessThan(20);
    expect(connectionsNeeded(BASE, WORLD, true)).toBeGreaterThan(200);
  });
});
