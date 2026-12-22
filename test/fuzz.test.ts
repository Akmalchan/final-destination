import { expect, it } from 'vitest';
import { Sim, rng } from '../src/sim/engine.ts';
import { WORLD, type Settings } from '../src/sim/types.ts';

it('never uses more connections, server slots or AI calls than exist, whatever the setup', () => {
  const r = rng(1);
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
  for (let i = 0; i < 300; i++) {
    const s: Settings = {
      instances: pick([1, 2, 5]), poolMax: pick([1, 5, 10, 30]), poolWaitMs: pick([0, 500, 5000]), holdsConn: r() < 0.5, leaksOnError: r() < 0.5,
      sdkRetries: pick([0, 1, 2, 5]), appRetries: pick([0, 2]), timeoutMs: pick([1000, 20000, 600000]), aiCap: pick([0, 5, 40]), breaker: r() < 0.5, fallback: r() < 0.5,
    };
    const w = { ...WORLD, slowX: pick([1, 4, 12, 20]), trafficX: pick([1, 3, 8]), rejectShare: pick([0, 0.25, 0.9]), aiLimitRps: pick([1, 15, 60]), pageRps: pick([1, 40]), launchEnd: 60, end: 90 };
    const sim = new Sim(s, w, i);
    for (let t = 1; t <= w.end; t++) {
      sim.runUntil(t);
      const ok = sim.busy >= 0 && sim.busy <= sim.pool && sim.heldByAi >= 0 && sim.heldByAi + sim.leaked <= sim.busy
        && sim.inFlight >= 0 && sim.inFlight <= s.instances * w.slots && sim.aiInFlight >= 0
        && (!s.aiCap || sim.aiInFlight <= s.aiCap * s.instances) && (sim.waiting === 0 || sim.busy === sim.pool);
      if (!ok) expect.fail(`setup ${i} at ${t} s: ${JSON.stringify(s)}`);
    }
    const q = sim.result();
    expect(q.ok + q.fallback + q.failed).toBeLessThanOrEqual(q.total);
  }
});
