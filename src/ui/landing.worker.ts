import { simulateDay } from '../company/engine.ts';
import { makePlans } from '../company/plans.ts';
import { diagnose, MAIN_SEED } from '../company/search.ts';
import { company, launch, type LandingData } from './landing.data.ts';
import saved from './landing.result.json';

/** The two days are simulated here, live. The search and the limit take longer, so scripts/landing-data.ts saved them. */
const send = (d: LandingData) => postMessage(d);

const run = simulateDay(company, launch, MAIN_SEED);
send({ run, chain: diagnose(run).chain, limit: saved.limit });

const plans = makePlans(company, launch);
const { winner } = saved;
send({ result: {
  scores: saved.scores.map(([ok, lostMoney, downMinutes, extraCost], i) => ({ plan: plans[i], survived: ok === 1, lostMoney, downMinutes, extraCost })),
  finalists: saved.finalists.map((f) => ({ plan: plans[f.id], lived: f.lived, lostMoney: f.lostMoney })),
  winner: winner && { ...winner, plan: plans[winner.plan] },
  before: run,
  after: winner && simulateDay(plans[winner.plan].company, launch, MAIN_SEED),
} });
