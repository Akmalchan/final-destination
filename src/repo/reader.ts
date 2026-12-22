import type { Settings } from '../sim/types.ts';

export interface SourceFile { path: string; text: string }
export interface Found { from: 'code' | 'default' | 'assumed'; path?: string; line?: number; note: string }
export interface Reading {
  name: string;
  files: SourceFile[];
  settings: Settings;
  found: Record<keyof Settings, Found>;
  usesAi: boolean;
}

/* ---------- a small scanner: what is code, and what is a string or a comment ---------- */

const masks = new Map<string, Uint8Array>();

/** 1 where the character is code, 0 inside strings, comments, templates and regexes. */
export function codeMask(text: string): Uint8Array {
  const hit = masks.get(text);
  if (hit) return hit;
  const m = new Uint8Array(text.length).fill(1);
  const n = text.length;
  const hide = (a: number, b: number) => m.fill(0, a, Math.min(n, b));
  const nested: number[] = []; // open `${` expressions, with the braces opened inside each
  /** From inside a template: index just after its end, or after the next `${`. */
  const template = (from: number) => {
    let i = from;
    for (; i < n; i++) {
      if (text[i] === '\\') { i++; continue; }
      if (text[i] === '`') { hide(from, i + 1); return i + 1; }
      if (text[i] === '$' && text[i + 1] === '{') { hide(from, i + 2); nested.push(0); return i + 2; }
    }
    hide(from, n);
    return n;
  };
  let i = 0;
  while (i < n) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/' && text[i - 1] !== ':') {
      const e = text.indexOf('\n', i);
      hide(i, e < 0 ? n : e); i = e < 0 ? n : e; continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      const e = text.indexOf('*/', i + 2);
      hide(i, e < 0 ? n : e + 2); i = e < 0 ? n : e + 2; continue;
    }
    if (c === '"' || c === "'") {
      let e = i + 1;
      while (e < n && text[e] !== c && text[e] !== '\n') e += text[e] === '\\' ? 2 : 1;
      // An apostrophe in page text is not a string.
      if (text[e] === c) { hide(i, e + 1); i = e + 1; } else i++;
      continue;
    }
    if (c === '`') { hide(i, i + 1); i = template(i + 1); continue; }
    if (c === '/' && /(?:[(,=:[!&|?]|\breturn)\s*$/.test(text.slice(Math.max(0, i - 12), i))) {
      let e = i + 1;
      let set = false;
      while (e < n && text[e] !== '\n' && (set || text[e] !== '/')) {
        if (text[e] === '\\') e++;
        else if (text[e] === '[') set = true;
        else if (text[e] === ']') set = false;
        e++;
      }
      if (text[e] === '/') { hide(i, e + 1); i = e + 1; continue; }
    }
    if (nested.length) {
      if (c === '{') nested[nested.length - 1]++;
      else if (c === '}') {
        if (nested[nested.length - 1] === 0) { nested.pop(); hide(i, i + 1); i = template(i + 1); continue; }
        nested[nested.length - 1]--;
      }
    }
    i++;
  }
  if (masks.size > 600) masks.clear();
  masks.set(text, m);
  return m;
}

const PAIRS: Record<string, string> = { '(': ')', '{': '}', '[': ']' };

/** End index of the bracket that opens at `open`. Skips strings and comments. */
export function closing(text: string, open: number): number {
  const m = codeMask(text);
  const stack: string[] = [];
  for (let i = open; i < text.length; i++) {
    if (!m[i]) continue;
    const c = text[i];
    if (PAIRS[c]) stack.push(PAIRS[c]);
    else if (c === ')' || c === '}' || c === ']') {
      if (c !== stack.pop()) return -1;
      if (!stack.length) return i;
    }
  }
  return -1;
}

/** Every bracket in the file has its partner. */
export function balanced(text: string): boolean {
  const m = codeMask(text);
  const stack: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (!m[i]) continue;
    const c = text[i];
    if (PAIRS[c]) stack.push(PAIRS[c]);
    else if ((c === ')' || c === '}' || c === ']') && stack.pop() !== c) return false;
  }
  return !stack.length;
}

/** All matches of a pattern that start in real code, not in a comment or a string. */
export function inCode(text: string, re: RegExp): RegExpExecArray[] {
  const m = codeMask(text);
  return [...text.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'))].filter((x) => m[x.index]) as RegExpExecArray[];
}

export const lineOf = (text: string, i: number) => text.slice(0, i).split('\n').length;

export const AI_CALL = /\b\w+(?:\.\w+)*\.(?:chat\.completions|responses|messages|completions|embeddings)\.(?:create|stream|parse)\s*\(|\b(?:generateText|streamText|generateObject|streamObject)\s*\(|\b\w+\.create(?:Chat)?Completion\s*\(|\b\w*(?:llm|LLM|[mM]odel|[cC]hain)\w*\.(?:invoke|stream)\s*\(|\bfetch\s*\(\s*['"`]https:\/\/api\.(?:openai|anthropic)\.com/;
const CONNECT = /(?:\b(const|let|var)\s+)?\b(\w+)(?:\s*:\s*[\w.]+)?\s*=\s*await\s+(\w+(?:\.\w+)*)\.connect\(\s*\)\s*;?/;

/* ---------- functions ---------- */

export interface Fn { name: string; exported: boolean; start: number; open: number; end: number }

/** Named and anonymous functions with a body, wherever they are in the file. */
export function functions(text: string): Fn[] {
  const m = codeMask(text);
  const out: Fn[] = [];
  const next = (i: number) => { while (i < text.length && (!m[i] || /\s/.test(text[i]))) i++; return i; };
  /** The `{` of the body, past an optional return type. */
  const body = (after: number) => {
    let i = next(after);
    if (text[i] !== ':') return text[i] === '{' ? i : -1;
    let angle = 0;
    for (i++; i < text.length; i++) {
      if (!m[i]) continue;
      const c = text[i];
      if (c === '<') angle++;
      else if (c === '>' && text[i - 1] !== '=') angle--;
      else if (c === '=' && text[i + 1] === '>') return -1;
      else if (c === ';') return -1;
      else if (c === '{') {
        const before = text.slice(0, i).trimEnd().slice(-1);
        if (angle <= 0 && !/[:|&<,]/.test(before)) return i;
        const e = closing(text, i);
        if (e < 0) return -1;
        i = e;
      }
    }
    return -1;
  };
  for (const f of inCode(text, /(export\s+)?(?:default\s+)?(?:async\s+)?\bfunction\s*\*?\s*(\w*)\s*(?:<[^(]*>)?\s*\(/)) {
    const e = closing(text, f.index + f[0].length - 1);
    if (e < 0) continue;
    const open = body(e + 1);
    const end = open < 0 ? -1 : closing(text, open);
    if (end > 0) out.push({ name: f[2], exported: !!f[1], start: f.index, open, end });
  }
  for (const a of inCode(text, /=>\s*{/)) {
    const open = a.index + a[0].length - 1;
    const end = closing(text, open);
    if (end < 0) continue;
    const head = /(export\s+)?(?:const|let)\s+(\w+)(?:\s*:[^=\n]+)?\s*=\s*(?:async\s*)?(?:<[^(]*>)?\([^;]*$/.exec(text.slice(Math.max(0, a.index - 400), a.index));
    const paren = head ? Math.max(0, a.index - 400) + head.index + head[0].indexOf('(', head[0].indexOf('=')) : -1;
    const own = paren >= 0 && closing(text, paren) >= 0 && /^\s*(?::[^;]*)?$/.test(text.slice(closing(text, paren) + 1, a.index));
    out.push({ name: own ? head![2] : '', exported: own && !!head![1], start: own ? paren - head![0].indexOf('(', head![0].indexOf('=')) : a.index, open, end });
  }
  return out;
}

/** The innermost function around a position. */
export const around = (fns: Fn[], at: number): Fn | null =>
  fns.filter((f) => f.open < at && at < f.end).sort((a, b) => b.open - a.open)[0] ?? null;

const HANDLER = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|handler|main|default|)$/;
const imports = (text: string, name: string) => new RegExp(`(?:import|const|let)\\b[^;]*?\\b${name}\\b[^;]*?(?:from\\s*['"]|require\\()`).test(text);

/** Functions that call the AI inside, so calling them counts as calling the AI. */
export function aiFunctions(files: SourceFile[]): string[] {
  const found = new Set<string>();
  const parsed = files.map((f) => ({ f, fns: functions(f.text) }));
  for (let round = 0; round < 3; round++) {
    const before = found.size;
    for (const { f, fns } of parsed) {
      const calls = aiCalls(f, [...found]);
      for (const fn of fns) if (fn.exported && !HANDLER.test(fn.name) && calls.some((c) => c > fn.open && c < fn.end)) found.add(fn.name);
    }
    if (found.size === before) break;
  }
  return [...found];
}

/** Where a file calls the AI: directly, through its own helpers, or through an imported one. */
export function aiCalls(f: SourceFile, fns: string[]): number[] {
  const own = functions(f.text).filter((x) => !HANDLER.test(x.name));
  const at = new Set(inCode(f.text, AI_CALL).map((m) => m.index));
  const names = new Set(fns.filter((n) => imports(f.text, n)));
  for (let round = 0; round < 3; round++) {
    const before = names.size;
    for (const fn of own) if ([...at].some((c) => c > fn.open && c < fn.end)) names.add(fn.name);
    for (const n of names) for (const m of inCode(f.text, new RegExp(`(?<![\\w.])${n}\\s*\\(`))) if (!/function\s*$/.test(f.text.slice(Math.max(0, m.index - 12), m.index))) at.add(m.index);
    if (names.size === before) break;
  }
  return [...at].sort((a, b) => a - b);
}

/* ---------- settings ---------- */

/** A number in code: 10, 30_000, 30 * 1000, or a constant defined in the same file. */
function num(raw: string | undefined, text: string): number | null {
  if (!raw) return null;
  const s = raw.trim().replace(/_/g, '');
  if (/^[\d.]+(\s*\*\s*[\d.]+)*$/.test(s)) return s.split('*').reduce((a, b) => a * Number(b), 1);
  if (/^[A-Za-z]\w*$/.test(raw.trim())) {
    const m = new RegExp(`\\b(?:const|let)\\s+${raw.trim()}\\s*(?::\\s*number\\s*)?=\\s*([\\d_.* ]+)`).exec(text);
    return m ? num(m[1], '') : null;
  }
  return null;
}

export interface Options {
  at: number; open: number; end: number; body: string;
  /** An option by name: its number (null if we can't tell) and where it is. */
  get: (key: string) => { value: number | null; at: number } | null;
}

function optionsAt(text: string, at: number, open: number): Options | null {
  const end = closing(text, open);
  if (end < 0) return null;
  const body = text.slice(open + 1, end);
  const m = codeMask(text);
  const get = (key: string) => {
    const k = [...body.matchAll(new RegExp(`(?<![\\w.])${key}\\s*:\\s*([^,\\n}]+)`, 'g'))].find((x) => m[open + 1 + x.index]);
    return k ? { value: num(k[1], text), at: open + 1 + k.index } : null;
  };
  return { at, open, end, body, get };
}

/** `new Name({ ... })`: where the options are, and what they say. */
export function options(text: string, name: RegExp): Options | null {
  const m = inCode(text, name)[0];
  return m ? optionsAt(text, m.index, m.index + m[0].length - 1) : null;
}
export const OPENAI = /new\s+(?:OpenAI|Anthropic|ChatOpenAI|ChatAnthropic)\s*\(/;
export const POOL = /new\s+(?:\w+\.)?Pool\s*\(/;
/** Vercel AI SDK calls take their options in the call itself. */
export const AI_SDK = /\b(?:generateText|streamText|generateObject|streamObject)\s*\(/;
export const usesAiSdk = (text: string) => /from\s*['"]ai['"]|require\(\s*['"]ai['"]/.test(text);
export const aiSdkCalls = (text: string) => (usesAiSdk(text) ? inCode(text, AI_SDK).map((m) => optionsAt(text, m.index, m.index + m[0].length - 1)).filter((o): o is Options => !!o) : []);

export interface Held {
  variable: string; pool: string; at: number; match: string; leaks: boolean; transaction: boolean;
  /** The connection is declared right here (`const db = await pool.connect()`). */
  declared: boolean;
  /** Where the function around it starts and ends. */
  start: number; end: number;
}

/** Connections taken before an AI call and given back after it. */
export function heldConnections(f: SourceFile, fns: string[]): Held[] {
  const { text } = f;
  const found = inCode(text, CONNECT);
  if (!found.length) return [];
  const all = functions(text);
  const calls = aiCalls(f, fns);
  const out: Held[] = [];
  for (const c of found) {
    const v = c[2];
    const fn = around(all, c.index);
    const start = fn?.open ?? 0;
    const end = fn?.end ?? text.length;
    const again = found.find((o) => o.index > c.index && o[2] === v && o.index < end);
    const stop = again?.index ?? end;
    const releases = inCode(text, new RegExp(`\\b${v}(?:\\?|!)?\\.release\\s*\\(`)).filter((r) => r.index > c.index && r.index < stop);
    // `release(); return` inside an early exit is not where the work ends.
    const real = releases.find((r) => {
      const e = closing(text, r.index + r[0].length - 1);
      return !/^\s*;?\s*(return|throw)\b/.test(text.slice(e + 1, e + 40));
    });
    const until = real?.index ?? releases[releases.length - 1]?.index ?? stop;
    if (!calls.some((x) => x > c.index + c[0].length - 1 && x < until)) continue;
    const span = text.slice(c.index, until);
    const inside = (word: RegExp) => inCode(text, word).some((b) => {
      const open = b.index + b[0].length - 1;
      const e = closing(text, open);
      return b.index > start && e < end && releases.some((r) => r.index > open && r.index < e);
    });
    out.push({
      variable: v, pool: c[3], at: c.index, match: c[0], declared: !!c[1], start, end,
      leaks: !inside(/\bfinally\s*{/) && !inside(/\bcatch\s*(?:\([^)]*\)\s*)?{/),
      transaction: /\bBEGIN\b|START TRANSACTION|FOR UPDATE|SET LOCAL|set_config|advisory_lock/i.test(span),
    });
  }
  return out;
}
export const heldConnection = (f: SourceFile, fns: string[]): Held | null => heldConnections(f, fns)[0] ?? null;

/** The app's own retry loop around an AI call. */
export function retryLoop(f: SourceFile) {
  const { text } = f;
  const calls = inCode(text, AI_CALL).map((m) => m.index);
  if (!calls.length) return null;
  const loops = [
    ...inCode(text, /for\s*\(\s*let\s+(\w+)\s*=\s*([01])\s*;\s*\1\s*(<=?)\s*(\w+)\s*;/).map((m) => ({ at: m.index, name: m[1], first: Number(m[2]), op: m[3], limit: m[4] })),
    ...inCode(text, /while\s*\(\s*(\w*(?:attempt|retr|tries)\w*)\s*(<=?)\s*(\w+)\s*\)/i).map((m) => ({
      at: m.index, name: m[1], op: m[2], limit: m[3], first: Number(new RegExp(`\\b(?:let|var)\\s+${m[1]}\\s*=\\s*([01])\\b`).exec(text)?.[1] ?? 0),
    })),
  ];
  for (const l of loops) {
    const open = text.indexOf('{', text.indexOf(')', l.at));
    const end = open < 0 ? -1 : closing(text, open);
    if (end < 0 || !calls.some((c) => c > open && c < end)) continue;
    // An agent taking several steps also loops around the AI. That is not a retry.
    const retry = /attempt|retr|tries/i.test(l.name + ' ' + l.limit) || (/\bcatch\b/.test(text.slice(open, end)) && !/tool|round|step|turn|messages\.push/i.test(l.name + text.slice(open, end)));
    const n = num(l.limit, text);
    if (!retry || n === null || n > 20) continue;
    return { at: l.at, limit: l.limit, tries: n - l.first + (l.op === '<=' ? 1 : 0), offset: l.first - (l.op === '<=' ? 1 : 0) };
  }
  return null;
}

/** Test, tooling and seed files say nothing about the live app. */
const SIDE = /(^|\/)(scripts?|seeds?|migrations?|examples?|tests?|__tests__)\/|(^|\/)(seed|migrate)[\w-]*\.\w+$/;

export function read(name: string, files: SourceFile[]): Reading {
  const settings: Settings = {
    instances: 2, poolMax: 10, poolWaitMs: 0, holdsConn: false, leaksOnError: false,
    sdkRetries: 2, appRetries: 0, timeoutMs: 600_000, aiCap: 0, breaker: false, fallback: false,
  };
  const found: Reading['found'] = {
    instances: { from: 'assumed', note: 'not in the code, edit it' },
    poolMax: { from: 'default', note: 'pg default' },
    poolWaitMs: { from: 'default', note: 'pg default' },
    holdsConn: { from: 'default', note: 'not found' },
    leaksOnError: { from: 'default', note: 'not found' },
    sdkRetries: { from: 'default', note: 'SDK default' },
    appRetries: { from: 'default', note: 'no loop found' },
    timeoutMs: { from: 'default', note: 'SDK default' },
    aiCap: { from: 'default', note: 'none found' },
    breaker: { from: 'default', note: 'none found' },
    fallback: { from: 'default', note: 'none found' },
  };
  /** A value written in the code beats a default. Otherwise the first file wins. */
  const put = (key: keyof Settings, value: number | boolean, f: SourceFile, at: number, note?: string) => {
    if (found[key].from === 'code' || (note !== undefined && found[key].path)) return;
    (settings as unknown as Record<string, number | boolean>)[key] = value;
    found[key] = { from: note === undefined ? 'code' : 'default', path: f.path, line: lineOf(f.text, at), note: note ?? '' };
  };
  const live = files.filter((f) => !SIDE.test(f.path));
  const fns = aiFunctions(live);
  for (const f of live) {
    const { text } = f;
    const ai = options(text, OPENAI);
    if (ai) {
      const langchain = /^new\s+Chat/.test(text.slice(ai.at, ai.at + 12));
      for (const [key, opt] of [['sdkRetries', 'maxRetries'], ['timeoutMs', 'timeout']] as const) {
        const v = ai.get(opt);
        if (v && v.value !== null) put(key, v.value, f, v.at);
        else if (v) put(key, settings[key], f, v.at, 'set in the code, value unknown');
        else if (langchain && key === 'sdkRetries') put(key, 6, f, ai.at, 'LangChain default');
        else put(key, settings[key], f, ai.at, 'SDK default');
      }
    }
    for (const call of aiSdkCalls(text)) {
      const v = call.get('maxRetries');
      if (v && v.value !== null) put('sdkRetries', v.value, f, v.at);
      else put('sdkRetries', 2, f, call.at, 'AI SDK default');
      put('timeoutMs', 600_000, f, call.at, 'no time limit set');
    }
    const plain = inCode(text, /\bfetch\s*\(\s*['"`]https:\/\/api\.(?:openai|anthropic)\.com/)[0];
    if (plain) {
      put('sdkRetries', 0, f, plain.index, 'plain fetch, no retries');
      put('timeoutMs', 300_000, f, plain.index, 'plain fetch default');
    }
    const old = inCode(text, /\b\w+\.create(?:Chat)?Completion\s*\(/)[0];
    if (old) put('sdkRetries', 0, f, old.index, 'old SDK, no retries');

    const pg = options(text, POOL);
    if (pg) {
      for (const [key, opt] of [['poolMax', 'max'], ['poolWaitMs', 'connectionTimeoutMillis']] as const) {
        const v = pg.get(opt);
        if (v && v.value !== null) put(key, v.value, f, v.at);
        else if (v) put(key, settings[key], f, v.at, 'set in the code, value unknown');
        else put(key, settings[key], f, pg.at, 'pg default');
      }
    }
    if (/from\s*['"]postgres['"]/.test(text)) {
      const js = options(text, /(?<![\w.])postgres\s*\(/);
      const v = js?.get('max');
      if (js && v && v.value !== null) put('poolMax', v.value, f, v.at);
      else if (js) put('poolMax', 10, f, js.at, 'postgres.js default');
      if (js) put('poolWaitMs', 0, f, js.at, 'postgres.js waits forever');
    }
    const loop = retryLoop(f);
    if (loop) put('appRetries', Math.max(0, loop.tries - 1), f, loop.at);
    for (const held of heldConnections(f, fns)) {
      put('holdsConn', true, f, held.at);
      if (held.leaks) put('leaksOnError', true, f, held.at);
    }
    const cap = inCode(text, /\bpLimit\(\s*(\d+)\s*\)/)[0];
    if (cap && aiCalls(f, fns).length) put('aiCap', Number(cap[1]), f, cap.index);
    const brk = inCode(text, /new\s+CircuitBreaker\s*\(/)[0];
    if (brk) put('breaker', true, f, brk.index);
  }
  if (!found.poolMax.path) {
    const has = (re: RegExp) => live.some((f) => re.test(f.text));
    const note = has(/new\s+PrismaClient\b/) ? 'Prisma, size not in the code'
      : has(/@vercel\/postgres/) ? 'Vercel Postgres default'
        : has(/@neondatabase\/serverless|@supabase\//) ? 'database over HTTP, assumed'
          : 'no database found, assumed';
    found.poolMax = { from: 'assumed', note };
    found.poolWaitMs = { from: 'assumed', note };
  }
  return { name, files, settings, found, usesAi: live.some((f) => inCode(f.text, AI_CALL).length > 0) };
}
