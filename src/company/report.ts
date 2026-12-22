import type { Settings } from '../sim/types.ts';
import { SCENARIOS, toCompany, type Company, type Launch, type ScenarioId } from './types.ts';

/**
 * A link that opens the launch day screen with somebody's numbers. It holds settings and assumptions only: no code,
 * no names. The part after # is never sent to a server, and the browser simulates the same day again by itself.
 */
export const REPORT = '#/app/r/';

export function reportHash(company: Company, launch: Launch): string {
  return REPORT + btoa(JSON.stringify({ c: company, l: launch })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Anybody can write a link, so only known fields of the right type get in, and no number can get out of hand. */
const MOST: Record<string, number> = { visitors: 200_000, instances: 200, maxInstances: 1000, chatsPerUser: 100, spike: 60, aiSlowX: 50, sdkRetries: 20, appRetries: 20, supportStaff: 500, signupRate: 1, payRate: 1, aiRejectShare: 1, launchMinute: 1320 };
const LEAST: Record<string, number> = { visitors: 100, instances: 1, maxInstances: 1, poolMax: 1, dbMax: 5, aiMs: 100, spike: 1, aiSlowX: 1 };
const PLAIN: Settings = { instances: 2, poolMax: 10, poolWaitMs: 0, holdsConn: false, leaksOnError: false, sdkRetries: 2, appRetries: 0, timeoutMs: 600_000, aiCap: 0, breaker: false, fallback: false };
function take<T extends object>(base: T, from: unknown): T {
  const raw = (from && typeof from === 'object' ? from : {}) as Record<string, unknown>;
  const out = { ...base } as Record<string, unknown>;
  for (const [k, was] of Object.entries(base)) {
    const v = Object.hasOwn(raw, k) ? raw[k] : undefined;
    if (typeof was === 'boolean' && typeof v === 'boolean') out[k] = v;
    else if (typeof was === 'number' && typeof v === 'number' && Number.isFinite(v)) out[k] = Math.min(MOST[k] ?? 10_000_000, Math.max(LEAST[k] ?? 0, v));
    else if (Array.isArray(was) && Array.isArray(v) && v.length === 2 && v.every((x) => Number.isInteger(x) && x >= 0 && x <= 1440) && v[0] <= v[1]) out[k] = [v[0], v[1]];
  }
  return out as T;
}

export function readReport(hash: string): { company: Company; launch: Launch } | null {
  if (!hash.startsWith(REPORT)) return null;
  try {
    const raw = JSON.parse(atob(hash.slice(REPORT.length).replace(/-/g, '+').replace(/_/g, '/'))) as { c?: unknown; l?: { scenario?: unknown } };
    const id = raw.l?.scenario;
    if (typeof id !== 'string' || !Object.hasOwn(SCENARIOS, id)) return null;
    const company = take(toCompany(PLAIN), raw.c);
    return { company: { ...company, maxInstances: Math.max(company.instances, company.maxInstances) }, launch: take(SCENARIOS[id as ScenarioId].launch, raw.l) };
  } catch { return null; }
}
