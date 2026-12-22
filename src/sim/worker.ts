import { play } from './solver.ts';
import type { Settings, World } from './types.ts';

interface Job { i: number; s: Settings; seed: number }
self.onmessage = (e: MessageEvent<{ jobs: Job[]; w: World }>) => {
  self.postMessage(e.data.jobs.map((j) => ({ ...play(j.i, j.s, e.data.w, j.seed), seed: j.seed })));
};
