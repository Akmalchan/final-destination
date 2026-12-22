import { simulateDay } from './engine.ts';
import { fluidDay } from './fluid.ts';
import type { Company, Launch, Run } from './types.ts';

/** fast = the approximate day. full = every visitor. run = full, and keep the whole recording. */
export interface Job { kind: 'fast' | 'full' | 'run'; company: Company; launch: Launch; seed: number }
export interface Done { survived: boolean; lostMoney: number; downMinutes: number; /** Page loads that worked in the worst hour, 0..1. */ worstHour: number; run?: Run }

/** Average of the worst 60 minutes in a row. */
export function worstHour(pagesOk: number[]): number {
  const w = Math.min(60, pagesOk.length);
  if (!w) return 1;
  let sum = 0;
  let worst = Infinity;
  pagesOk.forEach((x, i) => { sum += x - (i >= w ? pagesOk[i - w] : 0); if (i >= w - 1) worst = Math.min(worst, sum / w); });
  return Math.max(0, Math.min(1, worst));
}

export function doJob({ kind, company, launch, seed }: Job): Done {
  if (kind === 'fast') {
    const d = fluidDay(company, launch);
    return { survived: d.survived, lostMoney: d.lostMoney, downMinutes: d.downMinutes, worstHour: worstHour(d.pagesOk) };
  }
  const run = simulateDay(company, launch, seed);
  return {
    survived: run.survived, lostMoney: run.totals.lostMoney, downMinutes: run.downMinutes,
    worstHour: worstHour(run.frames.map((f) => f.pagesOk)), ...(kind === 'run' ? { run } : {}),
  };
}

// Only listen when this file really runs as a worker; search.ts also imports it directly.
if ('WorkerGlobalScope' in globalThis)
  self.onmessage = (e: MessageEvent<Job[]>) => self.postMessage(e.data.map(doJob));
