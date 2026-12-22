import { AI_CALL, aiFunctions, heldConnection, type Reading } from '../repo/reader.ts';
import type { Beat, Settings, World } from '../sim/types.ts';
import { poolSize } from '../sim/types.ts';

export const secs = (ms: number) => (ms >= 60_000 ? `${ms / 60_000} min` : `${ms / 1000} s`);
export const n = (x: number) => Math.round(x).toLocaleString('en-US');
export const pct = (a: number, b: number) => `${Math.round((100 * a) / Math.max(1, b))}%`;

/** The story, one plain sentence per thing that happens. A seat is a database connection. */
export function beatText(b: Beat, s: Settings, w: World): string {
  const slow = (w.aiMs * w.slowX) / 1000;
  return {
    launch: `OpenAI launches something big. It now takes ${slow} s to answer, not ${w.aiMs / 1000} s.`,
    first429: 'OpenAI starts turning calls away.',
    retries: 'Your app keeps asking again, which makes it worse.',
    poolFull: s.holdsConn ? `Chats waiting for OpenAI take all ${poolSize(s)} database seats.` : `All ${poolSize(s)} database seats are taken.`,
    leak: 'A chat fails and never gives its seat back.',
    pageStuck: 'People who only want to log in can’t get a seat.',
    serverFull: 'The line fills your whole app. New visitors get an error.',
    breakerOpen: 'The app stops calling OpenAI for a moment.',
    dead: 'Your app is down.',
    launchOver: 'The launch rush ends.',
    recovered: 'Your app comes back.',
  }[b];
}

export interface CodeLine { line: number; text: string; note: string }
/** The lines that kill the app, straight from the repo. */
export function evidence(r: Reading, w: World): { path: string; lines: CodeLine[] } | null {
  const fns = aiFunctions(r.files);
  for (const f of r.files) {
    if (f.path !== r.found.holdsConn.path) continue;
    const held = heldConnection(f, fns);
    if (!held) continue;
    const all = f.text.split('\n'); const start = f.text.slice(0, held.at).split('\n').length - 1;
    const calls = [AI_CALL, ...fns.map((x) => new RegExp(`\\b${x}\\s*\\(`))];
    const ai = all.findIndex((l, i) => i > start && calls.some((c) => c.test(l)));
    const rel = all.findIndex((l, i) => i > start && new RegExp(`\\b${held.variable}\\.release\\(`).test(l));
    const lines: CodeLine[] = [{ line: start + 1, text: all[start].trim(), note: 'takes a seat' }];
    if (ai > 0) lines.push({ line: ai + 1, text: all[ai].trim(), note: `waits ${(w.aiMs * w.slowX) / 1000} s for OpenAI` });
    if (rel > 0) lines.push({ line: rel + 1, text: all[rel].trim(), note: 'only now gives it back' });
    return { path: f.path, lines };
  }
  return null;
}

export interface Row { key: keyof Settings; label: string; value: string }
export function rows(s: Settings): Row[] {
  return [
    { key: 'holdsConn', label: 'Keeps a seat while waiting for the AI', value: s.holdsConn ? 'yes' : 'no' },
    { key: 'leaksOnError', label: 'Loses the seat when a call fails', value: s.leaksOnError ? 'yes' : 'no' },
    { key: 'poolMax', label: 'Database seats per server', value: String(s.poolMax) },
    { key: 'poolWaitMs', label: 'Waits for a seat', value: s.poolWaitMs ? secs(s.poolWaitMs) : 'forever' },
    { key: 'timeoutMs', label: 'Waits for OpenAI', value: secs(s.timeoutMs) },
    { key: 'sdkRetries', label: 'Retries by the OpenAI library', value: String(s.sdkRetries) },
    { key: 'appRetries', label: 'Retries in your own code', value: String(s.appRetries) },
    { key: 'aiCap', label: 'Limit on AI calls at once', value: s.aiCap ? `${s.aiCap} per server` : 'none' },
    { key: 'breaker', label: 'Stops calling when OpenAI is down', value: s.breaker ? 'yes' : 'no' },
    { key: 'fallback', label: 'When the AI is down, people see', value: s.fallback ? 'a polite message' : 'an error' },
  ];
}
export const risky = (s: Settings, k: keyof Settings) => (k === 'holdsConn' && s.holdsConn) || (k === 'leaksOnError' && s.leaksOnError) || (k === 'timeoutMs' && s.timeoutMs > 60_000) || (k === 'aiCap' && !s.aiCap) || (k === 'fallback' && !s.fallback);

export function fixes(a: Settings, b: Settings): string[] {
  const out: string[] = [];
  if (a.holdsConn !== b.holdsConn || a.leaksOnError !== b.leaksOnError) out.push('Give the seat back before calling OpenAI');
  if (a.aiCap !== b.aiCap) out.push(`Allow at most ${b.aiCap} AI calls at once per server`);
  if (!a.breaker && b.breaker) out.push('Stop calling OpenAI while most calls fail');
  if (a.sdkRetries !== b.sdkRetries) out.push(`Library retries: ${b.sdkRetries}, not ${a.sdkRetries}`);
  if (a.appRetries !== b.appRetries) out.push(`Your own retries: ${b.appRetries}, not ${a.appRetries}`);
  if (a.timeoutMs !== b.timeoutMs) out.push(`Stop waiting for OpenAI after ${secs(b.timeoutMs)}`);
  if (a.poolWaitMs !== b.poolWaitMs) out.push(`Stop waiting for a seat after ${secs(b.poolWaitMs)}`);
  if (!a.fallback && b.fallback) out.push('Show “try again in a minute” instead of an error');
  return out;
}
export function whereText(r: Reading, key: keyof Settings) {
  const f = r.found[key];
  return f.path ? `${f.path}:${f.line}${f.from === 'default' ? ` (${f.note})` : ''}` : f.note;
}
