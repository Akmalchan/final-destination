import { simulate } from './engine.ts';
import type { Result, Settings, World } from './types.ts';

/** One timeline: a fix we might make, and what happened to the app that day. */
export interface Timeline { i: number; s: Settings; survived: boolean; diedAt: number | null; failed: number; total: number; chatOk: number; chatTotal: number; aiCalls: number }

export const VERIFY_SEEDS = Array.from({ length: 20 }, (_, i) => 101 + i);
const FINALISTS = 12;

const uniq = <T,>(a: T[]) => [...new Set(a)];

/** Every combination of fixes we try, on the same number of servers. */
export function candidates(s: Settings): Settings[] {
  const out: Settings[] = [];
  const conn = s.holdsConn || s.leaksOnError ? [true, false] : [false];
  for (const holds of conn)
    for (const poolWaitMs of uniq([s.poolWaitMs, 5000]))
      for (const breaker of uniq([s.breaker, true]))
        for (const appRetries of uniq([s.appRetries, 0]))
          for (const sdkRetries of uniq([s.sdkRetries, 2, 1, 0]))
            for (const timeoutMs of uniq([s.timeoutMs, 30_000, 20_000, 10_000]))
              for (const aiCap of uniq([s.aiCap, 80, 60, 40, 20]))
                out.push({
                  ...s, holdsConn: holds && s.holdsConn, leaksOnError: holds && s.leaksOnError,
                  poolWaitMs, breaker, appRetries, sdkRetries, timeoutMs, aiCap,
                  fallback: s.fallback || aiCap > 0 || breaker,
                });
  return out;
}

/** How many things a person has to change to get from `a` to `b`. */
export function changes(a: Settings, b: Settings) {
  let n = 0;
  if (a.holdsConn !== b.holdsConn || a.leaksOnError !== b.leaksOnError) n++;
  for (const k of ['instances', 'poolMax', 'poolWaitMs', 'breaker', 'appRetries', 'sdkRetries', 'timeoutMs', 'aiCap'] as const) if (a[k] !== b[k]) n++;
  return n;
}

export function play(i: number, s: Settings, w: World, seed = 7): Timeline {
  const r: Result = simulate(s, w, seed);
  return { i, s, survived: r.survived, diedAt: r.diedAt, failed: r.failed, total: r.total, chatOk: r.chatOk, chatTotal: r.chatTotal, aiCalls: r.aiCalls };
}

/**
 * Which survivor is best: most people get a real AI answer (within 2 points),
 * then the fewest changes to the code, then the fewest AI calls paid for.
 */
export function rank(list: Timeline[], original: Settings): Timeline[] {
  const answered = (t: Timeline) => Math.round((50 * t.chatOk) / Math.max(1, t.chatTotal));
  return list.filter((t) => t.survived).sort((a, b) =>
    answered(b) - answered(a) || changes(original, a.s) - changes(original, b.s) || a.aiCalls - b.aiCalls || a.i - b.i);
}
export const finalists = (list: Timeline[], original: Settings) => rank(list, original).slice(0, FINALISTS);

/** Same code, more servers: the server counts to try. */
export const SERVER_STEPS = [2, 3, 4, 6, 8, 12, 16, 20, 24, 28, 32, 36, 40, 48, 56, 64, 80, 96, 128];

export interface Solution {
  best: Timeline;
  timelines: Timeline[];
  /** Different random crowds the fix was replayed against, and how many it survived. */
  crowds: number;
  crowdsSurvived: number;
  /** Servers the unchanged code would need. null = no count we tried was enough. */
  serversInstead: number | null;
  runs: number;
  ms: number;
}
