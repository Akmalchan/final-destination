import { differs, extraCost, makePlans } from './plans.ts';
import type { Company, DayEvent, Diagnosis, Launch, Limit, Plan, PlanScore, Run, SearchProgress, SearchResult } from './types.ts';
import { NODE_NAME } from './types.ts';
import { doJob, type Done, type Job } from './worker.ts';

/** The crowd every screen shows. */
export const MAIN_SEED = 7;
/** Other random crowds. Every finalist meets the same ones, so the comparison is fair. */
export const CROWD_SEEDS = Array.from({ length: 12 }, (_, i) => 101 + i);

/* ---------- running days on every core ---------- */

interface Crew { size: number; run: (jobs: Job[], batch: number, onDone?: (i: number, d: Done) => void, onBatch?: () => void) => Promise<Done[]>; stop: () => void }

function crew(): Crew {
  if (typeof Worker === 'undefined') return {
    size: 1, stop: () => {},
    // Node and tests: same work, one after the other, with pauses so nothing freezes.
    run: async (jobs, batch, onDone, onBatch) => {
      const out: Done[] = [];
      for (let i = 0; i < jobs.length; i++) {
        out.push(doJob(jobs[i]));
        onDone?.(i, out[i]);
        if ((i + 1) % batch === 0 || i === jobs.length - 1) { onBatch?.(); await new Promise((r) => setTimeout(r)); }
      }
      return out;
    },
  };
  const size = Math.max(2, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
  const workers = Array.from({ length: size }, () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }));
  return {
    size, stop: () => workers.forEach((w) => w.terminate()),
    run: (jobs, batch, onDone, onBatch) => new Promise((resolve, reject) => {
      const out: Done[] = Array(jobs.length);
      let next = 0;
      let left = jobs.length;
      if (!left) return resolve(out);
      const feed = (w: Worker) => {
        const from = next;
        const part = jobs.slice(from, from + batch);
        next += part.length;
        if (!part.length) return;
        w.onmessage = (e: MessageEvent<Done[]>) => {
          e.data.forEach((d, k) => { out[from + k] = d; onDone?.(from + k, d); });
          left -= e.data.length;
          onBatch?.();
          if (left) feed(w); else resolve(out);
        };
        w.postMessage(part);
      };
      workers.forEach((w) => { w.onerror = (e) => reject(new Error(e.message || 'The search could not start.')); feed(w); });
    }),
  };
}

/* ---------- the search ---------- */

/** How many finalists and crowds fit in the time we have. Depends only on the day, so the answer never depends on the laptop. */
export function effort(visitors: number) {
  if (visitors <= 60_000) return { finalists: 8, crowds: 12 };
  if (visitors <= 130_000) return { finalists: 6, crowds: 8 };
  return { finalists: 5, crowds: 5 };
}

/** Losses closer together than this count as the same: 1% of what the day loses today, at least $10. */
const closeEnough = (before: number) => Math.max(10, before * 0.01);

/** The best plans by the fast model, skipping near-copies of one already picked. */
export function pickFinalists(scores: PlanScore[], n: number): PlanScore[] {
  const tol = closeEnough(scores[0].lostMoney);
  const sorted = [...scores].sort((a, b) =>
    Number(b.survived) - Number(a.survived) || (a.survived ? 0 : a.downMinutes - b.downMinutes)
    || Math.round(a.lostMoney / tol) - Math.round(b.lostMoney / tol)
    || a.extraCost - b.extraCost || a.plan.changes.length - b.plan.changes.length || a.lostMoney - b.lostMoney || a.plan.id - b.plan.id);
  const out: PlanScore[] = [];
  for (const apart of [2, 1]) for (const s of sorted) {
    if (out.length >= n) return out;
    if (out.every((o) => differs(o.plan.company, s.plan.company).length >= apart)) out.push(s);
  }
  return out;
}

interface Finalist { plan: Plan; lived: boolean[]; lostMoney: number }
const count = (f: Finalist) => f.lived.filter(Boolean).length;

/** Survives the most crowds, then loses the least money, then costs least, then fewest changes. */
export function rankFinalists(list: Finalist[], company: Company, before: number): Finalist[] {
  const tol = closeEnough(before);
  const left = [...list];
  const out: Finalist[] = [];
  while (left.length) {
    const most = Math.max(...left.map(count));
    const top = left.filter((f) => count(f) === most);
    const least = Math.min(...top.map((f) => f.lostMoney));
    const best = top.filter((f) => f.lostMoney <= least + tol).sort((a, b) =>
      extraCost(company, a.plan.company) - extraCost(company, b.plan.company)
      || a.plan.changes.length - b.plan.changes.length || a.lostMoney - b.lostMoney || a.plan.id - b.plan.id)[0];
    out.push(best);
    left.splice(left.indexOf(best), 1);
  }
  return out;
}

export async function searchPlans(company: Company, launch: Launch, on: (p: SearchProgress) => void): Promise<SearchResult> {
  const team = crew();
  try {
    // Stage 1: every plan, with the fast model.
    const plans = makePlans(company, launch);
    const scores: PlanScore[] = [];
    const job = (c: Company, kind: Job['kind'], seed = MAIN_SEED): Job => ({ kind, company: c, launch, seed });
    await team.run(plans.map((p) => job(p.company, 'fast')), 8, (i, d) => {
      scores.push({ plan: plans[i], survived: d.survived, lostMoney: d.lostMoney, downMinutes: d.downMinutes, extraCost: extraCost(company, plans[i].company) });
    }, () => on({ tried: scores.length, total: plans.length, scores: [...scores] }));
    scores.sort((a, b) => a.plan.id - b.plan.id);

    // Stage 2: the best few against other random crowds, with every visitor simulated.
    // Today's company always runs too, so a plan can only win by beating it.
    const { finalists: n, crowds } = effort(launch.visitors);
    const top = pickFinalists(scores, n);
    if (!top.some((s) => s.plan.id === 0)) top.push(scores[0]);
    const seeds = CROWD_SEEDS.slice(0, crowds);
    const jobs = [job(company, 'run'), ...top.flatMap((t) => seeds.map((s) => job(t.plan.company, 'full', s)))];
    const days = await team.run(jobs, 1);
    const before = days[0].run!;
    const finalists = rankFinalists(top.map(({ plan }, k) => {
      const mine = days.slice(1 + k * crowds, 1 + (k + 1) * crowds);
      return { plan, lived: mine.map((d) => d.survived), lostMoney: mine.reduce((a, d) => a + d.lostMoney, 0) / crowds };
    }), company, before.totals.lostMoney);

    // A plan holds when it lives through more than half of the crowds, and through the one on screen.
    let winner: PlanScore | null = null;
    let after: Run | null = null;
    for (const f of finalists) {
      if (count(f) * 2 <= crowds) break;
      const run = f.plan.id === 0 ? before : (await team.run([job(f.plan.company, 'run')], 1))[0].run!;
      if (!run.survived) continue;
      after = run;
      winner = { plan: f.plan, survived: true, lostMoney: run.totals.lostMoney, downMinutes: run.downMinutes, extraCost: extraCost(company, f.plan.company) };
      break;
    }
    return { scores, finalists, winner, before, after };
  } finally {
    team.stop();
  }
}

/* ---------- what broke ---------- */

const phrase = (e: DayEvent) => e.text.split(/[.!?](?:\s|$)/)[0].trim();
const lower = (s: string) => (/^(?:OpenAI|AI|[A-Z]{2,})\b/.test(s) ? s : s[0].toLowerCase() + s.slice(1));
const short = (s: string) => s.split(/\s+/).length < 14;

export function diagnose(run: Run): Diagnosis {
  const { events } = run;
  const back = (i: number) => {
    const path = [i];
    // A cause always comes earlier in the list, so this ends.
    for (let c = events[i].cause; c !== null && c >= 0 && c < path[0]; c = events[c].cause) path.unshift(c);
    return path;
  };
  const downs = events.flatMap((e, i) => (e.kind === 'down' ? [i] : []));
  const picks = downs.length ? downs : events.flatMap((e, i) => (e.kind === 'strained' ? [i] : []));
  if (!picks.length) return { chain: [], root: null, headline: run.survived ? 'Your company survives this day.' : 'Most page loads fail.' };

  // The main outage: closest to the minute most pages stopped working, visitors' side first.
  // On a day without one, the event with the longest story behind it.
  const died = run.diedAt;
  const main = died === null
    ? picks.reduce((a, b) => (back(b).length > back(a).length ? b : a))
    : picks.reduce((a, b) => {
      const far = (i: number) => Math.abs(events[i].minute - died) - (events[i].node === 'web' ? 5 : 0);
      return far(b) < far(a) ? b : a;
    });
  const path = back(main);
  const effects = events.flatMap((e, i) => (i > main && e.kind !== 'back' && back(i).includes(main) ? [i] : []));
  const chain = [...path, ...effects].sort((a, b) => events[a].minute - events[b].minute || a - b);

  const root = events[path[0]];
  const end = events[main];
  const middle = path.length > 2 ? events[path[path.length - 2]] : null;
  const tail = run.survived ? ', but your company survives the day' : '';
  const said = [
    ...(middle ? [`${phrase(root)}, then ${lower(phrase(middle))}, so ${lower(phrase(end))}${tail}.`] : []),
    root === end ? `${phrase(root)}${tail}.` : `${phrase(root)}, so ${lower(phrase(end))}${tail}.`,
    `${phrase(root)}${tail}.`,
    root.node === end.node ? `${NODE_NAME[end.node]} broke first${tail}.` : `Trouble at ${NODE_NAME[root.node]} reached ${NODE_NAME[end.node]}${tail}.`,
  ];
  return { chain, root: root.node, headline: said.find(short) ?? said[said.length - 1] };
}

/* ---------- how many visitors it can take ---------- */

/** We stop looking here: a limit of 2,000,000 means "at least this many". */
export const MOST = 2_000_000;
/** Above this many visitors a full day takes seconds, so the check is coarser: one crowd, four sizes. */
const FULL_CHECK = 300_000;
/** Close to the limit, luck decides. A number counts as survived only when all of these crowds make it. */
export const LIMIT_SEEDS = [MAIN_SEED, ...CROWD_SEEDS.slice(0, 2)];

const tidy = (v: number) => (v >= 2000 ? Math.round(v / 100) * 100 : Math.max(10, Math.round(v / 10) * 10));

export async function findLimit(company: Company, launch: Launch): Promise<Limit> {
  const team = crew();
  try {
    const at = (visitors: number, kind: Job['kind'], seed = MAIN_SEED): Job => ({ kind, company, launch: { ...launch, visitors }, seed });
    /** Index of the last point that survives before the first one that does not. -1 when even the first fails. */
    const lastAlive = async (points: number[], kind: 'fast' | 'full', seeds = kind === 'fast' ? [MAIN_SEED] : LIMIT_SEEDS) => {
      const days = await team.run(points.flatMap((v) => seeds.map((s) => at(v, kind, s))), 1);
      const dead = points.findIndex((_, i) => seeds.some((_s, j) => !days[i * seeds.length + j].survived));
      return dead < 0 ? points.length - 1 : dead - 1;
    };
    /** Bisection, but cutting the gap in several pieces at once to use every core. Only returns numbers it has tried. */
    const narrow = async (lo: number, hi: number, kind: 'fast' | 'full', until: number) => {
      while (hi - lo > Math.max(hi >= 2000 ? 100 : 10, hi * until)) {
        const points = [1, 2, 3, 4].map((i) => tidy(lo + ((hi - lo) * i) / 5)).filter((v, i, all) => v > lo && v < hi && all.indexOf(v) === i);
        if (!points.length) break;
        const k = await lastAlive(points, kind);
        [lo, hi] = [k < 0 ? lo : points[k], k === points.length - 1 ? hi : points[k + 1]];
      }
      return lo;
    };

    // The fast model finds the neighbourhood: first the scale, then the number.
    const scale: number[] = [];
    for (let v = 500; v < MOST; v *= 2) scale.push(v);
    scale.push(MOST);
    const k = await lastAlive(scale, 'fast');
    let visitors = k < 0 ? 0 : scale[k];
    if (k < scale.length - 1) visitors = await narrow(visitors, scale[k + 1], 'fast', 0.01);

    // Then the full engine checks around it, and moves the number if it disagrees.
    if (visitors > 0 && visitors <= FULL_CHECK) {
      const around = [0.25, 0.5, 0.7, 0.85, 1, 1.15, 1.4].map((x) => tidy(visitors * x));
      const full = await lastAlive(around, 'full');
      visitors = full === around.length - 1 ? around[full] : await narrow(full < 0 ? 0 : around[full], around[full + 1], 'full', 0.03);
      // The guess can be too careful. Walk on in steps of 5% while every crowd still survives.
      while (visitors >= 2000 && visitors <= FULL_CHECK) {
        const steps = [visitors];
        while (steps.length < 5) steps.push(Math.floor((steps[steps.length - 1] * 1.05) / 100) * 100);
        const alive = await lastAlive(steps.slice(1), 'full');
        visitors = steps[alive + 1];
        if (alive < 3) break;
      }
    } else if (visitors > FULL_CHECK) {
      const sizes = [0.25, 0.5, 0.75, 1].map((x) => tidy(visitors * x));
      visitors = sizes[await lastAlive(sizes, 'full', [MAIN_SEED])] ?? 0;
    }

    // The curve: full engine, average of the same crowds (one crowd for very large days).
    const top = Math.min(MOST, Math.max(visitors * 2, launch.visitors * 1.2, 1000));
    const points = Array.from({ length: 12 }, (_, i) => Math.round((top * (i + 1)) / 12));
    const jobs = points.flatMap((v) => (v > 200_000 ? [MAIN_SEED] : LIMIT_SEEDS).map((s) => at(v, 'full', s)));
    const days = await team.run(jobs, 1);
    const curve = points.map((v) => {
      const mine = days.filter((_, i) => jobs[i].launch.visitors === v);
      const mean = (of: (d: Done) => number) => mine.reduce((sum, d) => sum + of(d), 0) / mine.length;
      return { visitors: v, pagesOk: mean((d) => d.worstHour), lostMoney: mean((d) => d.lostMoney) };
    });
    return { visitors, curve };
  } finally {
    team.stop();
  }
}
