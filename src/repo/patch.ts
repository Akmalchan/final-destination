import type { Settings } from '../sim/types.ts';
import { AI_CALL, OPENAI, POOL, aiCalls, aiFunctions, aiSdkCalls, around, balanced, closing, functions, heldConnections, inCode, options, retryLoop, usesAiSdk, type Options, type SourceFile } from './reader.ts';

export interface Change { path: string; before: string; after: string }
export interface Patch { changes: Change[]; diff: string; byHand: string[] }

const GUARD = 'cheat-death';
const FETCH = /^fetch/;

/**
 * Set keys in an options object: `new Something({ ... })` or `generateText({ ... })`.
 * Returns null when the code is not shaped in a way we can edit safely.
 */
function setOptions(text: string, o: Options, values: Record<string, string>): string | null {
  const pad = /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', o.at) + 1))![0];
  if (!o.body.trim()) {
    const body = Object.entries(values).map(([k, v]) => `${pad}  ${k}: ${v},`).join('\n');
    return `${text.slice(0, o.open + 1)}{\n${body}\n${pad}}${text.slice(o.end)}`;
  }
  // The options have to be one plain object, the last argument.
  const first = o.open + 1 + o.body.search(/\S/);
  if (text[first] !== '{') return null;
  const last = closing(text, first);
  if (last < 0 || !/^\s*,?\s*$/.test(text.slice(last + 1, o.end))) return null;
  let body = text.slice(first, last);
  const add: string[] = [];
  for (const [k, v] of Object.entries(values)) {
    const has = o.get(k);
    if (!has) { add.push(`${k}: ${v}`); continue; }
    const at = has.at - first;
    const old = /^\w+\s*:\s*([\w.]+(?:\s*\*\s*[\d_]+)*)\s*(?=[,\n}]|$)/.exec(body.slice(at));
    if (!old) return null;
    body = body.slice(0, at) + `${k}: ${v}` + body.slice(at + old[0].trimEnd().length);
  }
  if (add.length && !body.includes('\n')) {
    // Written on one line, so keep it on one line.
    const end = body.trimEnd();
    body = `${end}${/[,{]$/.test(end) ? '' : ','} ${add.join(', ')} `;
  } else if (add.length) {
    const indent = /\n([ \t]+)\S/.exec(body)?.[1] ?? `${pad}  `;
    const lines = add.map((x) => `${indent}${x},`).join('\n');
    const end = body.replace(/\s+$/, '');
    // A comment on the last line would swallow the comma, so go first in that case.
    if (/\/\/|\*\//.test(end.slice(end.lastIndexOf('\n') + 1))) body = `{\n${lines}${body.slice(1)}`;
    else body = `${end}${/[,{]$/.test(end) ? '' : ','}\n${lines}\n${pad}`;
  }
  return text.slice(0, first) + body + text.slice(last);
}

function guardFile(s: Settings, js: boolean, anyArgs: boolean, helpers: boolean): string {
  const t = `// Added by Final Destination. Keeps an AI outage from taking the rest of the app down.
${s.aiCap ? `const MAX_IN_FLIGHT = ${s.aiCap}; // per server
let inFlight = 0;
` : ''}${s.breaker ? `const WINDOW = 20;
const COOLDOWN_MS = 5_000;
let recent: boolean[] = [];
let openUntil = 0;
let probing = false;
` : ''}
export class AiUnavailable extends Error {}

/** Wrap every AI call in this. */
export async function guard<T>(call: () => Promise<T>): Promise<T> {
${s.breaker ? `  const half = openUntil > 0;
  if (Date.now() < openUntil || (half && probing)) throw new AiUnavailable('AI is paused');
` : ''}${s.aiCap ? `  if (inFlight >= MAX_IN_FLIGHT) throw new AiUnavailable('Too many AI calls in flight');
  inFlight++;
` : ''}${s.breaker ? `  if (half) probing = true;
  try {
    const answer = await call();
    record(true, half);
    return answer;
  } catch (err) {
    record(false, half);
    throw err;
  }${s.aiCap ? ` finally {
    inFlight--;
  }` : ''}
}

function record(ok: boolean, probe: boolean) {
  if (probe) {
    probing = false;
    openUntil = ok ? 0 : Date.now() + COOLDOWN_MS;
    recent = [];
    return;
  }
  recent = [...recent, ok].slice(-WINDOW);
  if (recent.length === WINDOW && recent.filter((r) => !r).length > WINDOW / 2) {
    openUntil = Date.now() + COOLDOWN_MS;
    recent = [];
  }
}
` : s.aiCap ? `  try {
    return await call();
  } finally {
    inFlight--;
  }
}
` : `  return call();
}
`}
/** Answers politely when the AI is down, instead of throwing a 500. */
export function withFallback${anyArgs ? '<A extends unknown[]>(handler: (...args: A) => Promise<Response>)' : '(handler: (req: Request) => Promise<Response>)'} {
  return async (${anyArgs ? '...args: A' : 'req: Request'}): Promise<Response> => {
    try {
      return await handler(${anyArgs ? '...args' : 'req'});
    } catch (err) {
      const aiDown = err instanceof AiUnavailable || (err instanceof Error && 'requestID' in err);
      if (!aiDown) throw err;
      return Response.json({ reply: 'The AI is overloaded right now. Try again in a minute.', degraded: true });
    }
  };
}
${helpers ? `
/** The same, for routes that already have a catch. */
export const aiIsDown = (err: unknown) => err instanceof AiUnavailable || (err instanceof Error && 'requestID' in err);
export const politeAnswer = () =>
  Response.json({ reply: 'The AI is overloaded right now. Try again in a minute.', degraded: true });
` : ''}`;
  if (!js) return t;
  // The same file without types, for JavaScript projects.
  return t
    .replace('guard<T>(call: () => Promise<T>): Promise<T>', 'guard(call)')
    .replace('let recent: boolean[] =', 'let recent =')
    .replace('record(ok: boolean, probe: boolean)', 'record(ok, probe)')
    .replace(/withFallback(?:<A[^>]*>)?\(handler: .*\) {/, 'withFallback(handler) {')
    .replace('...args: A): Promise<Response>', '...args)').replace('req: Request): Promise<Response>', 'req)')
    .replace('(err: unknown)', '(err)');
}

/** Import path from one file to the guard file. */
function relative(from: string, to: string) {
  const a = from.split('/').slice(0, -1);
  const b = to.split('/');
  while (a.length && b.length > 1 && a[0] === b[0]) { a.shift(); b.shift(); }
  return (a.length ? '../'.repeat(a.length) : './') + b.join('/').replace(/\.[jt]s$/, '');
}

function addImport(text: string, names: string[], from: string) {
  // Projects that write `./x.js` in their imports need it here too.
  const ext = /from\s*['"]\.{1,2}\/[^'"]+\.js['"]/.test(text) ? '.js' : '';
  const line = `import { ${names.join(', ')} } from '${from}${ext}';\n`;
  const imports = inCode(text, /^import\b[^;'"]*?(?:from\s*)?['"][^'"\n]+['"](?:\s*with\s*{[^}]*})?;?[^\n]*\n/m);
  const last = imports[imports.length - 1];
  let at = last ? last.index + last[0].length : 0;
  if (!last) {
    // Keep 'use server' and friends on the first line.
    const directive = /^(?:\s*(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/))*\s*(['"])use \w+\1;?[ \t]*\n/.exec(text);
    at = directive ? directive[0].length : 0;
  }
  return text.slice(0, at) + line + text.slice(at);
}

/** Wrap every awaited AI call in `guard(() => ...)`. */
function wrapCalls(text: string, name: string, note: (s: string) => void) {
  let t = text;
  let n = 0;
  for (const c of inCode(text, AI_CALL).reverse()) {
    const isFetch = FETCH.test(c[0]);
    const open = isFetch ? c.index + c[0].indexOf('(') : c.index + c[0].length - 1;
    if (/^(?:generate|stream)(?:Text|Object)/.test(c[0]) && !usesAiSdk(text)) continue;
    const end = closing(text, open);
    if (end < 0) continue;
    const before = text.slice(Math.max(0, c.index - 40), c.index);
    if (/guard\(\(\) =>\s*$/i.test(before)) continue;
    const awaited = /\bawait\s+$/.test(before);
    const next = text.slice(end + 1).trimStart()[0];
    if (!awaited || next === '.' || next === '?') {
      note(/stream/i.test(c[0]) || !awaited ? 'streams its answer, so it can’t be wrapped automatically. Check the limit before you start the stream.' : 'chains onto the AI call. Wrap it in guard() by hand.');
      continue;
    }
    t = `${t.slice(0, c.index)}${name}(() => ${t.slice(c.index, end + 1)})${t.slice(end + 1)}`;
    n++;
    if (isFetch) note('uses plain fetch, which does not fail on a 429. Throw when the response is not ok, so the guard can count it.');
  }
  return { text: t, wrapped: n };
}

/** Make the POST route answer politely when the AI is down. */
function politeRoute(f: SourceFile, fns: string[], note: (s: string) => void): { text: string; names: string[] } | null {
  const { text } = f;
  const route = inCode(text, /export\s+async\s+function\s+POST\s*\(/)[0];
  if (!route) return null;
  const all = functions(text);
  const post = all.find((x) => x.start <= route.index + 7 && x.open > route.index && x.name === 'POST');
  const calls = aiCalls(f, fns).filter((c) => post && c > post.open && c < post.end);
  if (!post || !calls.length) return null;

  // If the route already catches errors, the polite answer goes in that catch.
  const outer = inCode(text, /\btry\s*{/).filter((x) => x.index > post.open && x.index < post.end && around(all, x.index) === post);
  for (const c of calls) {
    for (const x of outer.filter((o) => o.index < c).reverse()) {
      const end = closing(text, x.index + x[0].length - 1);
      if (end < c) continue;
      const k = /^\s*catch\s*(?:\(\s*(\w+)[^)]*\)\s*)?{/.exec(text.slice(end + 1));
      if (!k) continue;
      const open = end + k[0].length;
      const body = text.slice(open, closing(text, open));
      if (/\bthrow\b/.test(body)) continue;
      if (!k[1]) { note('catches errors without looking at them. Return the polite answer there.'); return null; }
      // Right before the route's own error answer, so its cleanup still runs.
      const ret = inCode(text, /\breturn\b/).filter((r) => r.index > open && r.index < open + body.length
        && !inCode(text, /{/).some((b) => b.index > open && b.index < r.index && closing(text, b.index) > r.index)).pop();
      // No answer of its own here: the route already carries on without the AI.
      if (!ret) return null;
      const line = text.lastIndexOf('\n', ret.index) + 1;
      const own = /^[ \t]*$/.test(text.slice(line, ret.index));
      const insert = `if (aiIsDown(${k[1]})) return politeAnswer();${own ? `\n${text.slice(line, ret.index)}` : ' '}`;
      return { text: text.slice(0, ret.index) + insert + text.slice(ret.index), names: ['aiIsDown', 'politeAnswer'] };
    }
  }
  const name = /\bhandle\b/.test(text) ? 'handlePost' : 'handle';
  if (new RegExp(`\\b${name}\\b`).test(text)) { note('needs the polite answer added by hand.'); return null; }
  const t = `${text.slice(0, route.index)}async function ${name}(${text.slice(route.index + route[0].length)}`.replace(/\n*$/, `\n\nexport const POST = withFallback(${name});\n`);
  return { text: t, names: ['withFallback'] };
}

/** Swap a held connection for `pool`, which takes one per query and always gives it back. */
function letGo(f: SourceFile, fns: string[], note: (s: string) => void): string {
  let t = f.text;
  for (let round = 0; round < 12; round++) {
    const held = heldConnections({ path: f.path, text: t }, fns);
    const todo = held.find((h) => h.declared && !h.transaction && plain(t, h));
    if (!todo) {
      for (const h of held) note(h.transaction
        ? 'this connection is inside a transaction. Move the AI call out of it by hand.'
        : 'holds a database connection during the AI call. Release it before the call and take a new one after.');
      return t;
    }
    const v = todo.variable;
    let inner = t.slice(todo.at + todo.match.length, todo.end);
    inner = inner.replace(new RegExp(`^[ \\t]*${v}!?\\??\\.release\\([^)]*\\);?[ \\t]*\\n`, 'gm'), '');
    // `if (db) db.release();` on one line goes as a whole.
    inner = inner.replace(new RegExp(`^[ \\t]*if\\s*\\(\\s*${v}\\s*\\)\\s*(?:{\\s*)?${v}\\.release\\([^)]*\\);?\\s*}?[ \\t]*\\n`, 'gm'), '');
    inner = inner.replace(new RegExp(`(finally\\s*{\\s*)${v}\\.release\\([^)]*\\);?(\\s*})`, 'g'), '$1$2');
    inner = inner.replace(/\s*finally\s*{\s*}/g, (m, at: number) => (/}\s*$/.test(inner.slice(0, at)) && hasCatch(inner, at) ? '' : m));
    const next = `${t.slice(0, todo.at)}const ${v} = ${todo.pool}; // one connection per query, never held during the AI call${inner}${t.slice(todo.end)}`;
    if (new RegExp(`\\b${v}(?:\\?|!)?\\.release\\b`).test(inner) || !balanced(next)) {
      note('holds a database connection during the AI call. Release it before the call and take a new one after.');
      return t;
    }
    t = next;
  }
  return t;
}

/** The block that ends at `at` is a catch, so its try can stand without the finally. */
function hasCatch(text: string, at: number) {
  const close = text.slice(0, at).trimEnd().length - 1;
  return inCode(text, /\bcatch\s*(?:\([^)]*\)\s*)?{/).some((c) => closing(text, c.index + c[0].length - 1) === close);
}

/** The connection is only used for `x.query()` and `x.release()`, so a pool can stand in for it. */
function plain(text: string, h: { variable: string; at: number; match: string; end: number }) {
  const rest = text.slice(h.at + h.match.length, h.end);
  const uses = inCode(rest, new RegExp(`(?<![\\w.])${h.variable}\\b(?!\\s*:)`));
  return uses.length > 0 && uses.every((u) => /^\s*[?!]?\.(?:query|release|sql)\b/.test(rest.slice(u.index + h.variable.length)) || new RegExp(`^${h.variable}\\s*\\)\\s*(?:{\\s*)?${h.variable}\\.release`).test(rest.slice(u.index)));
}

/** Put the guard next to the other helpers, or next to the AI code. */
function guardHome(files: SourceFile[]) {
  const home = files.find((f) => inCode(f.text, AI_CALL).length)?.path ?? files[0]?.path ?? 'lib/ai.ts';
  const dir = home.slice(0, home.lastIndexOf('/') + 1);
  const root = /^(.*?)(?:app|pages|src|lib)\//.exec(home)?.[1] ?? '';
  const lib = [`${root}src/lib/`, `${root}lib/`].find((d) => files.some((f) => f.path.startsWith(d)));
  const ts = files.some((f) => /\.tsx?$/.test(f.path));
  return { path: `${/(^|\/)lib\/$/.test(dir) ? dir : lib ?? dir}${GUARD}.${ts ? 'ts' : 'js'}`, js: !ts };
}

/** Turn "these settings survive" into the edits that apply them. */
export function makePatch(files: SourceFile[], from: Settings, to: Settings): Patch {
  const fns = aiFunctions(files);
  const changes: Change[] = [];
  const byHand = new Set<string>();
  const needsGuard = (to.aiCap > 0 && to.aiCap !== from.aiCap) || (to.breaker && !from.breaker) || (to.fallback && !from.fallback);
  const home = guardHome(files);
  const imported = new Set<string>();
  let looseHandler = false;
  const applied = { sdk: false, pool: false, loop: false };

  for (const f of files) {
    const note = (s: string) => byHand.add(`${f.path}: ${s}`);
    const crlf = f.text.includes('\r\n');
    const start = crlf ? f.text.replace(/\r\n/g, '\n') : f.text;
    if (!/\b(?:openai|anthropic|ai|Pool|postgres|pool|langchain|connect)\b/i.test(start)) continue;
    const client = /^\s*(['"])use client\1/m.test(start);
    let t = start;

    // AI library: retries and time limit.
    if (to.sdkRetries !== from.sdkRetries || to.timeoutMs !== from.timeoutMs) {
      const ai: Record<string, string> = {};
      if (to.sdkRetries !== from.sdkRetries) ai.maxRetries = String(to.sdkRetries);
      if (to.timeoutMs !== from.timeoutMs) ai.timeout = group(to.timeoutMs);
      for (let i = inCode(t, OPENAI).length - 1; i >= 0; i--) {
        const m = inCode(t, OPENAI)[i];
        const o = i ? null : options(t, OPENAI);
        const next = o ? setOptions(t, o, ai) : null;
        if (next) { t = next; applied.sdk = true; } else note(`set ${words(ai)} on ${m[0].replace(/\s*\($/, '')}.`);
      }
      for (let i = aiSdkCalls(t).length - 1; i >= 0; i--) {
        const o = aiSdkCalls(t)[i];
        const own: Record<string, string> = {};
        if (ai.maxRetries) own.maxRetries = ai.maxRetries;
        if (ai.timeout && !/\babortSignal\b/.test(o.body)) own.abortSignal = `AbortSignal.timeout(${ai.timeout})`;
        if (!Object.keys(own).length) continue;
        const next = setOptions(t, o, own);
        if (next) { t = next; applied.sdk = true; } else note(`set ${words(own)} on the AI call.`);
      }
    }

    // Postgres pool.
    if (to.poolMax !== from.poolMax || to.poolWaitMs !== from.poolWaitMs) {
      const pg: Record<string, string> = {};
      if (to.poolMax !== from.poolMax) pg.max = String(to.poolMax);
      if (to.poolWaitMs !== from.poolWaitMs) pg.connectionTimeoutMillis = group(to.poolWaitMs);
      const o = options(t, POOL);
      if (o) {
        const next = setOptions(t, o, pg);
        if (next) { t = next; applied.pool = true; } else note(`set ${words(pg)} on the Postgres pool.`);
      }
    }

    const loop = to.appRetries !== from.appRetries ? retryLoop({ path: f.path, text: t }) : null;
    if (loop) {
      const n = String(to.appRetries + 1 + loop.offset);
      const next = /^\d+$/.test(loop.limit)
        ? t.slice(0, loop.at) + t.slice(loop.at).replace(new RegExp(`(<=?\\s*)${loop.limit}\\b`), `$1${n}`)
        : t.replace(new RegExp(`(\\b(?:const|let)\\s+${loop.limit}\\b[^=\\n]*=\\s*)[\\d_]+`), `$1${n}`);
      if (next !== t) { t = next; applied.loop = true; } else if (loop.tries !== to.appRetries + 1) note(`lower ${loop.limit} to ${n}.`);
    }

    if (from.holdsConn && !to.holdsConn) t = letGo({ path: f.path, text: t }, fns, note);

    const names: string[] = [];
    if (needsGuard && !client) {
      const commonJs = !/^import\b/m.test(t) && /\brequire\(/.test(t);
      if (commonJs) {
        if (inCode(t, AI_CALL).length) note('uses require(). Wrap its AI call in guard() by hand.');
      } else {
        const name = /\bguard\b/.test(t) ? 'aiGuard' : 'guard';
        const polite = to.fallback && !from.fallback ? politeRoute({ path: f.path, text: t }, fns, note) : null;
        if (polite) t = polite.text;
        const w = wrapCalls(t, name, note);
        if (w.wrapped) { t = w.text; names.push(name === 'guard' ? 'guard' : 'guard as aiGuard'); }
        if (polite) names.push(...polite.names);
        if (polite?.names[0] === 'withFallback' && !/async function handle(?:Post)?\(\s*\w+\s*:\s*Request\s*\)/.test(t)) looseHandler = true;
        if (w.wrapped && !polite && to.fallback && !from.fallback && !/export\s+(?:async\s+)?function\s+(?!POST)\w+/.test(t)) note('when guard() throws, answer politely instead of with an error.');
        if (names.length) t = addImport(t, names, relative(f.path, home.path));
      }
    }
    if (t === start) continue;
    // Never hand out a file we may have broken.
    if (balanced(start) && !balanced(t)) { note('needs these changes by hand. The automatic edit was not safe here.'); continue; }
    names.forEach((n) => imported.add(n.replace(/ as .*/, '')));
    changes.push({ path: f.path, before: f.text, after: crlf ? t.replace(/\n/g, '\r\n') : t });
  }
  if (needsGuard && imported.size) changes.push({ path: home.path, before: '', after: guardFile(to, home.js, looseHandler, imported.has('aiIsDown')) });
  else if (needsGuard) byHand.add(files.some((f) => inCode(f.text, AI_CALL).length)
    ? 'Add a limit around your AI calls by hand. No call was safe to change automatically.'
    : 'No AI call was found in these files, so there is nothing to put a limit on.');
  if (to.sdkRetries !== from.sdkRetries && !applied.sdk) byHand.add(to.sdkRetries > from.sdkRetries ? `Retry failed AI calls ${times(to.sdkRetries)}, with a growing pause.` : `Retry failed AI calls at most ${times(to.sdkRetries)}.`);
  if (to.timeoutMs !== from.timeoutMs && !applied.sdk) byHand.add(`Stop waiting for the AI after ${to.timeoutMs / 1000} seconds.`);
  if (to.poolWaitMs !== from.poolWaitMs && !applied.pool) byHand.add(`Give up on a database connection after ${to.poolWaitMs / 1000} seconds.`);
  if (to.poolMax !== from.poolMax && !applied.pool) byHand.add(`Set the database pool to ${to.poolMax} connections.`);
  if (to.appRetries !== from.appRetries && !applied.loop) byHand.add(`Retry in your own code at most ${times(to.appRetries)}.`);
  if (to.instances !== from.instances) byHand.add(`Run ${to.instances} servers instead of ${from.instances}.`);
  return { changes, diff: changes.map(unified).join(''), byHand: [...byHand] };
}

const group = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, '_');
const times = (n: number) => (n === 0 ? 'zero times' : n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
const words = (v: Record<string, string>) => Object.entries(v).map(([k, x]) => `${k}: ${x}`).join(' and ');

/* ---------- unified diff ---------- */

export interface DiffLine { op: ' ' | '+' | '-'; text: string }

export function diffLines(before: string, after: string): DiffLine[] {
  const a = before ? before.replace(/\n$/, '').split('\n') : [];
  const b = after ? after.replace(/\n$/, '').split('\n') : [];
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
    lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { out.push({ op: ' ', text: a[i] }); i++; j++; }
    else if (i < a.length && (j >= b.length || lcs[i + 1][j] >= lcs[i][j + 1])) out.push({ op: '-', text: a[i++] });
    else out.push({ op: '+', text: b[j++] });
  }
  return out;
}

/** Hunks with 3 lines of context, in the format `git apply` reads. */
export function hunks(lines: DiffLine[]) {
  const out: { header: string; lines: DiffLine[] }[] = [];
  const changed = lines.flatMap((l, i) => (l.op === ' ' ? [] : [i]));
  let k = 0;
  while (k < changed.length) {
    const start = Math.max(0, changed[k] - 3);
    let end = changed[k];
    while (k + 1 < changed.length && changed[k + 1] - end <= 6) end = changed[++k];
    k++;
    const part = lines.slice(start, Math.min(lines.length, end + 4));
    const a0 = lines.slice(0, start).filter((l) => l.op !== '+').length;
    const b0 = lines.slice(0, start).filter((l) => l.op !== '-').length;
    const an = part.filter((l) => l.op !== '+').length;
    const bn = part.filter((l) => l.op !== '-').length;
    out.push({ header: `@@ -${an ? a0 + 1 : a0},${an} +${bn ? b0 + 1 : b0},${bn} @@`, lines: part });
  }
  return out;
}

/** Last line that isn't `skip`. */
function lastOf(lines: DiffLine[], skip: '+' | '-') {
  let i = lines.length - 1;
  while (i >= 0 && lines[i].op === skip) i--;
  return i;
}

function unified(c: Change): string {
  const head = c.before
    ? `diff --git a/${c.path} b/${c.path}\n--- a/${c.path}\n+++ b/${c.path}\n`
    : `diff --git a/${c.path} b/${c.path}\nnew file mode 100644\n--- /dev/null\n+++ b/${c.path}\n`;
  const lines = diffLines(c.before, c.after);
  const open = c.before !== '' && !c.before.endsWith('\n');
  const openAfter = !c.after.endsWith('\n');
  if (!open && !openAfter) return head + hunks(lines).map((h) => `${h.header}\n${h.lines.map((l) => l.op + l.text).join('\n')}\n`).join('');
  // One side has no newline at the end of the file, and git wants to be told which.
  const lastOld = lastOf(lines, '+');
  const lastNew = lastOf(lines, '-');
  if (open !== openAfter && lastOld === lastNew) {
    const text = lines[lastOld].text;
    lines.splice(lastOld, 1, { op: '-', text }, { op: '+', text });
  }
  const endOld = lastOf(lines, '+');
  const endNew = lastOf(lines, '-');
  const none = '\n\\ No newline at end of file';
  const mark = (l: DiffLine) => {
    const i = lines.indexOf(l);
    return (i === endOld && open) || (i === endNew && openAfter) ? none : '';
  };
  return head + hunks(lines).map((h) => `${h.header}\n${h.lines.map((l) => l.op + l.text + mark(l)).join('\n')}\n`).join('');
}
