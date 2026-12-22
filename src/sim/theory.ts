import type { Settings, World } from './types.ts';
import { poolSize } from './types.ts';

/** Little's law: L = arrival rate x time held. How many connections the code needs at once. */
export function connectionsNeeded(s: Settings, w: World, launch: boolean) {
  const x = launch ? w.trafficX : 1;
  const ai = (w.aiMs / 1000) * (launch ? w.slowX : 1);
  const db = (2 * w.chatDbMs) / 1000;
  return w.pageRps * x * (w.pageDbMs / 1000) + w.chatRps * x * (db + (s.holdsConn ? ai : 0));
}

/** Erlang C: the chance a request has to wait for one of c connections, given a offered load. */
export function erlangC(c: number, a: number) {
  if (a >= c) return 1;
  let term = 1;
  let sum = 1;
  for (let k = 1; k < c; k++) { term *= a / k; sum += term; }
  const top = ((term * a) / c) * (c / (c - a));
  return top / (sum + top);
}

export const waitChance = (s: Settings, w: World, launch: boolean) => erlangC(poolSize(s), connectionsNeeded(s, w, launch));

/** Most AI calls one chat message can turn into. */
export const maxAttempts = (s: Settings) => (1 + s.sdkRetries) * (1 + s.appRetries);

/** Retry amplification when each try fails with chance p: 1 + p + p^2 + ... */
export function amplification(p: number, attempts: number) {
  let sum = 0;
  for (let k = 0; k < attempts; k++) sum += p ** k;
  return sum;
}
