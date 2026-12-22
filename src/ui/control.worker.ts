import { simulateDay } from '../company/engine.ts';
import { diagnose, findLimit, searchPlans } from '../company/search.ts';
import type { Company, Diagnosis, Launch, Limit, Run, SearchProgress, SearchResult } from '../company/types.ts';

/** One worker does one job and is thrown away, so an answer can never belong to older inputs. */
export type Job = { kind: 'day' | 'limit' | 'search'; company: Company; launch: Launch };
export type Reply =
  | { kind: 'day'; run: Run; diagnosis: Diagnosis }
  | { kind: 'limit'; limit: Limit }
  | { kind: 'progress'; progress: SearchProgress }
  | { kind: 'search'; result: SearchResult }
  | { kind: 'error'; message: string };

const send = (r: Reply) => (self as unknown as { postMessage(m: Reply): void }).postMessage(r);
self.onmessage = async (e: MessageEvent<Job>) => {
  const { kind, company, launch } = e.data;
  try {
    if (kind === 'day') { const run = simulateDay(company, launch); send({ kind, run, diagnosis: diagnose(run) }); }
    else if (kind === 'limit') send({ kind, limit: await findLimit(company, launch) });
    else send({ kind, result: await searchPlans(company, launch, (progress) => send({ kind: 'progress', progress })) });
  } catch (err) { send({ kind: 'error', message: err instanceof Error ? err.message : String(err) }); }
};
