import { SERVER_STEPS, VERIFY_SEEDS, candidates, finalists, rank, type Solution, type Timeline } from './solver.ts';
import type { Settings, World } from './types.ts';
import SimWorker from './worker.ts?worker';

type Job = { i: number; s: Settings; seed: number };
type Done = Timeline & { seed: number };

/** Runs the search on every CPU core and reports each timeline as it finishes. */
export async function solve(s: Settings, w: World, onTimelines: (t: Timeline[]) => void): Promise<Solution | null> {
  const t0 = performance.now();
  const n = Math.max(2, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
  const workers = Array.from({ length: n }, () => new SimWorker());
  let runs = 0;
  const all = (jobs: Job[], onDone?: (d: Done[]) => void) => new Promise<Done[]>((resolve, reject) => {
    const out: Done[] = [];
    let next = 0;
    let open = 0;
    const feed = (k: Worker) => {
      const jobsNow = jobs.slice(next, next + 6);
      next += 6;
      if (!jobsNow.length) { if (!open) resolve(out); return; }
      open++;
      k.postMessage({ jobs: jobsNow, w });
    };
    for (const k of workers) {
      k.onerror = (e) => reject(new Error(e.message));
      k.onmessage = (e: MessageEvent<Done[]>) => {
        open--;
        runs += e.data.length;
        out.push(...e.data);
        onDone?.(e.data);
        feed(k);
      };
    }
    workers.forEach(feed);
  });
  try {
    const cands = candidates(s);
    const timelines = await all(cands.map((c, i) => ({ i, s: c, seed: 7 })), onTimelines);
    // Replay the best few against 20 other random crowds, so we don't pick a lucky one.
    const top = finalists(timelines, s);
    if (!top.length) return null;
    const checks = await all(top.flatMap((t) => VERIFY_SEEDS.map((seed) => ({ i: t.i, s: t.s, seed }))));
    const lived = (t: Timeline) => checks.filter((c) => c.i === t.i && c.survived).length;
    const most = Math.max(...top.map(lived));
    const best = rank(top.filter((t) => lived(t) === most), s)[0];
    const steps = SERVER_STEPS.filter((x) => x >= s.instances);
    const brute = await all(steps.map((x, i) => ({ i, s: { ...s, instances: x }, seed: 7 })));
    // The smallest count from which every larger one we tried also stayed up.
    const byCount = brute.sort((a, b) => a.s.instances - b.s.instances);
    const lastDeath = byCount.map((b) => b.diedAt !== null).lastIndexOf(true);
    const enough = byCount[lastDeath + 1]?.s.instances ?? null;
    return {
      best, timelines, crowds: VERIFY_SEEDS.length, crowdsSurvived: most,
      serversInstead: enough, runs, ms: performance.now() - t0,
    };
  } finally {
    workers.forEach((k) => k.terminate());
  }
}
