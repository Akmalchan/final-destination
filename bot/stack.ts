import type { Settings } from '../src/sim/types.ts';
import { AI_CALL, aiSdkCalls, balanced, closing, codeMask, inCode, lineOf, read, usesAiSdk, type Reading, type SourceFile } from '../src/repo/reader.ts';
import { diffLines, hunks, makePatch } from '../src/repo/patch.ts';

/**
 * What the shared reader does not know yet: TypeORM, NestJS and Vendure (connection options, and an AI call
 * inside a transaction), the AI SDK's `timeout` option, and the guard file our own fixes add.
 */

/* ---------- finding things ---------- */

const NOT_A_METHOD = /^(?:if|for|while|switch|catch|function|return|constructor|new|await|super)$/;

/** Class methods and object methods with a body: `private async ask(q: string): Promise<X> {`. */
function methods(text: string) {
  const mask = codeMask(text);
  const out: { name: string; open: number; end: number }[] = [];
  for (const m of inCode(text, /(?<=\n[ \t]*)(?:(?:private|public|protected|static|override|async)\s+)*(\w+)\s*\(/)) {
    if (NOT_A_METHOD.test(m[1])) continue;
    const args = closing(text, m.index + m[0].length - 1);
    if (args < 0) continue;
    // The body starts at the next `{` that is not part of a return type.
    let open = args + 1;
    while (open < text.length && (!mask[open] || /\s/.test(text[open]))) open++;
    if (text[open] === ':') {
      while (open < text.length && text[open] !== '{' && text[open] !== ';' && text[open] !== '\n') open++;
    }
    if (text[open] !== '{') continue;
    const end = closing(text, open);
    if (end > 0) out.push({ name: m[1], open, end });
  }
  return out;
}

const rawCalls = (text: string) => inCode(text, AI_CALL).filter((m) => !/^(?:generate|stream)(?:Text|Object)/.test(m[0]) || usesAiSdk(text)).map((m) => m.index);

/** Methods that call the AI, directly or through another method. */
function aiMethods(files: SourceFile[]): Set<string> {
  const parsed = files.map((f) => ({ f, list: methods(f.text) }));
  const names = new Set<string>();
  for (let round = 0; round < 3; round++) for (const { f, list } of parsed) {
    if (!list.length) continue;
    const calls = [...rawCalls(f.text), ...callsTo(f.text, names)];
    for (const m of list) if (calls.some((c) => c > m.open && c < m.end)) names.add(m.name);
  }
  return names;
}
const callsTo = (text: string, names: Set<string>) => [...names].flatMap((n) => inCode(text, new RegExp(`\\bthis\\.(?:\\w+\\.)?${n}\\s*\\(`)).map((m) => m.index));

interface Transaction { at: number; open: number; bodyOpen: number; bodyEnd: number; end: number; given: string; param: string }

/** `x.withTransaction(ctx, async (tx) => { ... })` and `x.transaction(async (m) => { ... })` with an AI call inside. */
export function aiTransactions(f: SourceFile, names: Set<string>): Transaction[] {
  const { text } = f;
  const out: Transaction[] = [];
  for (const m of inCode(text, /\.(?:withTransaction|transaction)\s*\(/)) {
    const open = m.index + m[0].length - 1;
    const end = closing(text, open);
    const head = /^\(\s*(?:(\w+)\s*,\s*)?async\s*\(?\s*(\w+)\s*(?::[^)]*)?\)?\s*=>\s*{/.exec(text.slice(open));
    if (end < 0 || !head) continue;
    const bodyOpen = open + head[0].length - 1;
    const bodyEnd = closing(text, bodyOpen);
    if (bodyEnd < 0 || ![...rawCalls(text), ...callsTo(text, names)].some((c) => c > bodyOpen && c < bodyEnd)) continue;
    out.push({ at: m.index, open, bodyOpen, bodyEnd, end, given: head[1] ?? '', param: head[2] });
  }
  return out;
}

/** The text of the TypeORM connection options, if this file has them. */
function typeorm(text: string): { at: number; body: string } | null {
  for (const m of inCode(text, /\bdbConnectionOptions\s*:\s*{|\bnew\s+DataSource\s*\(\s*{|\bTypeOrmModule\.forRoot\s*\(\s*{/)) {
    const open = m.index + m[0].length - 1;
    const end = closing(text, open);
    if (end > 0 && /\btype\s*:\s*['"]postgres['"]/.test(text.slice(open, end))) return { at: m.index, body: text.slice(open, end) };
  }
  return null;
}

/* ---------- reading ---------- */

export interface AppReading { reading: Reading; hasDb: boolean; usesAi: boolean }

export function readStack(files: SourceFile[]): AppReading {
  const reading = read('app', files);
  const { settings, found } = reading;
  const put = <K extends keyof Settings>(key: K, value: Settings[K], f: SourceFile, at: number, note = '') => {
    settings[key] = value;
    found[key] = { from: note ? 'default' : 'code', path: f.path, line: lineOf(f.text, at), note };
  };
  const n = (s: string) => Number(s.replace(/_/g, ''));
  let hasDb = !!found.poolMax.path || found.poolMax.note !== 'no database found, assumed';

  const names = aiMethods(files);
  for (const f of files) {
    const orm = typeorm(f.text);
    if (orm) {
      hasDb = true;
      const max = /\b(?:poolSize|max)\s*:\s*([\d_]+)/.exec(orm.body);
      const wait = /\b(?:connectTimeoutMS|connectionTimeoutMillis)\s*:\s*([\d_]+)/.exec(orm.body);
      put('poolMax', max ? n(max[1]) : 10, f, orm.at, max ? '' : 'pg default');
      put('poolWaitMs', wait ? n(wait[1]) : 0, f, orm.at, wait ? '' : 'pg default, waits forever');
    }
    // A transaction gives its connection back when it fails, so it holds but does not leak.
    if (!settings.holdsConn) for (const t of aiTransactions(f, names)) { put('holdsConn', true, f, t.at); break; }
  }

  // The longest limit any AI SDK call has; one call without a limit means no limit.
  let longest: { ms: number; f: SourceFile; at: number } | null = null;
  let unlimited = false;
  for (const f of files) for (const call of aiSdkCalls(f.text)) {
    const m = /\btimeout\s*:\s*(?:{[^}]*?\btotalMs\s*:\s*)?(\w+)|\bAbortSignal\.timeout\(\s*(\w+)\s*\)/.exec(call.body);
    const raw = m?.[1] ?? m?.[2];
    const value = raw && /^[A-Za-z_]/.test(raw) ? new RegExp(`\\bconst\\s+${raw}\\s*=\\s*([\\d_]+)`).exec(f.text)?.[1] : raw;
    if (!m || !value) { unlimited = true; continue; }
    if (!longest || n(value) > longest.ms) longest = { ms: n(value), f, at: call.open + 1 + m.index };
  }
  if (longest && !unlimited) put('timeoutMs', longest.ms, longest.f, longest.at);

  // The guard file from makePatch counts only when something uses it.
  const guarded = files.some((f) => inCode(f.text, /\b(?:aiGuard|guard)\(\(\) =>/).length);
  for (const f of files) {
    const plain = plainFetch(f.text);
    const limit = plain && /\bsignal\s*:\s*AbortSignal\.timeout\(\s*([\d_]+)\s*\)/.exec(f.text.slice(plain.index, plain.end));
    if (plain && limit) put('timeoutMs', n(limit[1]), f, plain.index + limit.index);
    const cap = inCode(f.text, /\bconst\s+MAX_IN_FLIGHT\s*=\s*([\d_]+)/)[0];
    if (cap && guarded) put('aiCap', n(cap[1]), f, cap.index);
    const pause = inCode(f.text, /\bconst\s+COOLDOWN_MS\s*=/)[0];
    if (pause && guarded) put('breaker', true, f, pause.index);
    const polite = inCode(f.text, /\bwithFallback\s*\(\s*\w+\s*\)|\breturn\s+politeAnswer\s*\(/)[0]
      ?? (plain && /^\)*\.catch\(\(\) => null\)/.test(f.text.slice(plain.end + 1)) ? { index: plain.index } : undefined);
    if (polite) put('fallback', true, f, polite.index);
  }
  return { reading, hasDb, usesAi: reading.usesAi };
}

function plainFetch(text: string) {
  const m = inCode(text, /\bfetch\s*\(\s*['"`]https:\/\/api\.(?:openai|anthropic)\.com/)[0];
  if (!m) return null;
  const end = closing(text, m.index + m[0].indexOf('('));
  return end < 0 ? null : { index: m.index, end };
}

/* ---------- fixing ---------- */

const WRITES = /\.(?:save|insert|update|delete|remove|softDelete|softRemove|increment|decrement|upsert|execute|query|emit|publish|setLock)\s*\(/;

/** Runs the same steps without the transaction around them. Null when that could change what is stored. */
function unwrap(text: string, t: Transaction): string | null {
  const body = text.slice(t.bodyOpen + 1, t.bodyEnd);
  if (inCode(body, WRITES).length || !t.given) return null;
  // Only `return x.withTransaction(...)`: the steps can then simply take its place.
  const line = text.lastIndexOf('\n', t.at) + 1;
  const lead = /^([ \t]*)return (?:await )?[\w.]+$/.exec(text.slice(line, t.at));
  const tail = /^\s*\)?\s*;?[ \t]*\n/.exec(text.slice(t.end + 1));
  if (!lead || !tail) return null;
  let inner = body.replace(/^[ \t]*\n/, '').replace(/[ \t]*$/, '');
  if (t.param !== t.given) {
    if (new RegExp(`\\b${t.given}\\b`).test(inner)) return null;
    inner = inner.replace(new RegExp(`(?<![\\w.])${t.param}\\b`, 'g'), t.given);
  }
  const extra = (/^[ \t]*/.exec(inner)?.[0].length ?? 0) - lead[1].length;
  if (extra > 0) inner = inner.split('\n').map((l) => (/^[ \t]*/.exec(l)![0].length >= extra ? l.slice(extra) : l.trimStart())).join('\n');
  // A comment about the transaction, right above it, would now be wrong.
  const above = text.lastIndexOf('\n', line - 2) + 1;
  const stale = /^[ \t]*\/\/.*transaction/i.test(text.slice(above, line));
  const next = text.slice(0, stale ? above : line) + inner + text.slice(t.end + 1 + tail[0].length);
  return balanced(next) ? next : null;
}

export interface Fix { files: SourceFile[]; diff: string; byHand: string[] }

/** Moves AI calls out of transactions, and gives a plain `fetch` to the AI a time limit, a cap and a way out. */
export function fixTransactions(files: SourceFile[], settings: Settings): Fix | null {
  const names = aiMethods(files);
  const byHand: string[] = [];
  let next = files.map((f) => {
    let { text } = f;
    for (let i = 0; i < 10; i++) {
      const t = aiTransactions({ path: f.path, text }, names)[0];
      if (!t) break;
      const without = unwrap(text, t);
      if (!without) { byHand.push(`${f.path}:${lineOf(text, t.at)}: move the AI call out of this transaction.`); break; }
      text = without;
    }
    return text === f.text ? f : { path: f.path, text };
  });
  if (next.every((f, i) => f === files[i]) && !byHand.length) return null;

  // Half of the database connections, so the shop always keeps the other half.
  const cap = Math.max(1, Math.floor(settings.poolMax / 2));
  const target = next.find((f) => plainFetch(f.text));
  if (target) {
    const p = plainFetch(target.text)!;
    const call = target.text.slice(p.index, p.end + 1);
    const at = /\n([ \t]+)method\s*:/.exec(call);
    // The code after the call must read `res` in an `if (!res.ok)` that already returns null.
    const uses = /^;\s*\n\s*if \(!(\w+)\.ok\) {(?:(?!\n\s*}\n)[\s\S])*\breturn null;/.exec(target.text.slice(p.end + 1));
    if (at && uses && !/\bsignal\s*:/.test(call)) {
      const limited = `${target.text.slice(0, p.index)}${call.slice(0, at.index)}\n${at[1]}signal: AbortSignal.timeout(20_000),${call.slice(at.index)}${target.text.slice(p.end + 1)}`;
      const withLimit = next.map((f) => (f === target ? { path: f.path, text: limited } : f));
      const guard = makePatch(withLimit.filter((f) => f.path === target.path), settings, { ...settings, aiCap: cap });
      if (guard.changes.length === 2) next = [
        ...withLimit.map((f) => {
          const c = guard.changes.find((x) => x.path === f.path);
          if (!c) return f;
          const g = plainFetch(c.after)!;
          const r = uses[1];
          return { path: f.path, text: `${c.after.slice(0, g.end + 2)}.catch(() => null)${c.after.slice(g.end + 2).replace(`if (!${r}.ok) {`, `if (!${r}?.ok) {`).replace(`\${${r}.status}`, `\${${r}?.status ?? 'nothing'}`)}` };
        }),
        ...guard.changes.filter((c) => !c.before).map((c) => ({ path: c.path, text: c.after.replace(/\n\/\*\* Answers politely[\s\S]*$/, '') })),
      ];
    }
  }
  const before = new Map(files.map((f) => [f.path, f.text]));
  const diff = next.filter((f) => before.get(f.path) !== f.text).map((f) => unified(f.path, before.get(f.path) ?? '', f.text)).join('');
  return { files: next, diff, byHand };
}

/** For files that end with a newline, like nearly all do. */
function unified(path: string, a: string, b: string): string {
  if ((a && !a.endsWith('\n')) || !b.endsWith('\n')) return '';
  const head = a ? `--- a/${path}\n+++ b/${path}\n` : `new file mode 100644\n--- /dev/null\n+++ b/${path}\n`;
  return `diff --git a/${path} b/${path}\n${head}${hunks(diffLines(a, b)).map((h) => `${h.header}\n${h.lines.map((l) => l.op + l.text).join('\n')}\n`).join('')}`;
}
