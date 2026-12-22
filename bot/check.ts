import { appendFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { simulateDay } from '../src/company/engine.ts';
import { diagnose, findLimit } from '../src/company/search.ts';
import { reportHash } from '../src/company/report.ts';
import { SCENARIOS, toCompany, type Company, type Frame, type Launch, type Run, type ScenarioId } from '../src/company/types.ts';
import { makePatch } from '../src/repo/patch.ts';
import type { Found, SourceFile } from '../src/repo/reader.ts';
import type { Settings } from '../src/sim/types.ts';
import { fixTransactions, readStack, type AppReading, type Fix } from './stack.ts';

/**
 * The pull request bot. Reads the code before and after, simulates the launch day for both and writes a comment.
 *
 *   node bot/check.ts --base <folder> --head <folder> [--folder demo-app] [--visitors 50000] [--scenario ai-slow]
 *
 * The checked code is only ever read as text. It is never imported, run, or passed to a shell.
 */

/** Hidden first line of the comment, so the next run can find it and update it. */
export const MARKER = '<!-- final-destination-launch-check -->';
const SEED = 7;

/* ---------- reading a folder ---------- */

const SKIP = /(^|\/)(node_modules|dist|build|coverage|vendor|public|tests?|__tests__|__mocks__|e2e|scripts?|migrations?|seeds?|examples?|\.[^/]+)(\/|$)|\.(test|spec|d|stories|seed)\.[jt]sx?$/;
const MAX_FILES = 2000;
const MAX_BYTES = 200_000;

/** Every JS/TS file under `root/folder`. Links are skipped: one could point outside the checkout. */
export function readFolder(root: string, folder = ''): SourceFile[] {
  const top = realpathSync(resolve(root));
  const start = realpathSync(resolve(top, folder));
  if (start !== top && !start.startsWith(top + sep)) throw new Error('The folder has to be inside the repo.');
  const files: SourceFile[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      const path = relative(start, full).split(sep).join('/');
      if (SKIP.test(path)) continue;
      const info = lstatSync(full);
      if (info.isDirectory()) walk(full);
      else if (info.isFile() && /\.m?[jt]sx?$/.test(name) && info.size <= MAX_BYTES) {
        if (files.length >= MAX_FILES) throw new Error(`More than ${MAX_FILES} code files. Point "folder" at one app.`);
        files.push({ path, text: readFileSync(full, 'utf8') });
      }
    }
  };
  walk(start);
  return files;
}

/* ---------- comparing two versions ---------- */

/** What the code can't tell: how many servers there are. No maxServers means the host adds servers under load. */
export interface Servers { servers?: number; maxServers?: number }

export interface Side { run: Run; /** Most visitors this version survives. */ limit: number; /** It still survives at the most we test. */ top: boolean }
export interface Cause { key: keyof Settings; path?: string; line?: number; text: string; /** The line is in the old version: this change took it away. */ gone?: boolean }
export interface Result {
  verdict: 'worse' | 'better' | 'same' | 'unchanged' | 'nothing';
  launch: Launch;
  before: Side | null;
  after: Side | null;
  causes: Cause[];
  /** The edits, and how the day goes once they are applied and the code is read again. */
  fix: { diff: string; byHand: string[]; after: Side } | null;
  /** What to do by hand when no edit was safe. */
  advice: string[];
  /** What has to change, in words: what the fix did, or else the old values. */
  todo: string[];
  hasDb: boolean;
  servers: Servers;
}

const KEYS: (keyof Settings)[] = ['holdsConn', 'leaksOnError', 'aiCap', 'breaker', 'fallback', 'sdkRetries', 'appRetries', 'timeoutMs', 'poolMax', 'poolWaitMs', 'instances'];
const AI_KEYS: (keyof Settings)[] = ['aiCap', 'breaker', 'fallback', 'sdkRetries', 'appRetries', 'timeoutMs'];

function companyOf(app: AppReading, s: Servers): Company {
  const c = toCompany(app.reading.settings);
  if (s.servers) c.instances = s.servers;
  if (s.maxServers !== undefined) { c.maxInstances = Math.max(s.maxServers, c.instances); c.autoscale = c.maxInstances > c.instances; }
  // No database in the code: give the simulation one that can never be the reason something breaks.
  return app.hasDb ? c : { ...c, poolMax: 1_000_000, dbMax: 1_000_000 };
}

/** The most visitors we test: ten times the launch. */
const most = (l: Launch) => l.visitors * 10;

async function side(company: Company, launch: Launch): Promise<Side> {
  const run = simulateDay(company, launch, SEED);
  const lives = (share: number) => simulateDay(company, { ...launch, visitors: Math.round(most(launch) * share) }, SEED).survived;
  // Still fine at every size up to the most we test: no need to look for the limit.
  if (run.survived && [0.25, 0.5, 1].every(lives)) return { run, limit: most(launch), top: true };
  const limit = Math.min((await findLimit(company, launch)).visitors, most(launch));
  return { run, limit, top: false };
}

const secs = (ms: number) => (ms >= 120_000 ? `${Math.round(ms / 60_000)} minutes` : `${ms / 1000} seconds`);
const wait = (ms: number) => (ms ? secs(ms) : 'forever');
const say: Record<keyof Settings, (a: Settings, b: Settings) => string> = {
  holdsConn: (_, b) => `A database connection stays taken while the app waits for the AI. There are ${b.poolMax} per server, so slow answers use up all of them and every page has to wait.`,
  leaksOnError: () => 'When the AI call fails, the database connection is never given back.',
  aiCap: (a, b) => (b.aiCap ? `At most ${b.aiCap} AI calls at once instead of ${a.aiCap || 'no limit'}.` : 'The limit on AI calls at once is gone.'),
  breaker: () => 'AI calls are no longer paused while most of them fail.',
  fallback: () => 'There is no polite answer any more when the AI is down.',
  sdkRetries: (a, b) => `Failed AI calls are retried ${b.sdkRetries} times instead of ${a.sdkRetries}.`,
  appRetries: (a, b) => `The app repeats a failed AI call ${b.appRetries} times instead of ${a.appRetries}.`,
  timeoutMs: (a, b) => `The app waits up to ${secs(b.timeoutMs)} for the AI instead of ${secs(a.timeoutMs)}.`,
  poolMax: (a, b) => `Each server has ${b.poolMax} database connections instead of ${a.poolMax}.`,
  poolWaitMs: (a, b) => `Requests wait ${wait(b.poolWaitMs)} for a database connection instead of ${wait(a.poolWaitMs)}.`,
  instances: (a, b) => `The app starts with ${b.instances} servers instead of ${a.instances}.`,
};

/** The same change as an instruction. Empty when there is nothing sensible to ask for. */
const ask: Record<keyof Settings, (to: Settings) => string> = {
  holdsConn: (t) => (t.holdsConn ? '' : 'Do not hold a database connection or transaction while waiting for the AI.'),
  leaksOnError: (t) => (t.leaksOnError ? '' : 'Always give the database connection back, also when the AI call fails.'),
  aiCap: (t) => (t.aiCap ? `Allow at most ${t.aiCap} AI calls at once per server.` : 'Remove the limit on AI calls at once.'),
  breaker: (t) => (t.breaker ? 'Pause AI calls for a few seconds while most of them fail.' : ''),
  fallback: (t) => (t.fallback ? 'When the AI is down or over its limit, answer politely instead of with an error.' : ''),
  sdkRetries: (t) => `Set the retries of the AI library to ${t.sdkRetries}.`,
  appRetries: (t) => `Set the retries of AI calls in the app's own code to ${t.appRetries}.`,
  timeoutMs: (t) => `Stop waiting for the AI after ${secs(t.timeoutMs)}.`,
  poolMax: (t) => `Set the database pool to ${t.poolMax} connections per server.`,
  poolWaitMs: (t) => (t.poolWaitMs ? `Stop waiting for a free database connection after ${secs(t.poolWaitMs)}.` : 'Remove the time limit on waiting for a free database connection.'),
  instances: (t) => `Start with ${t.instances} ${t.instances === 1 ? 'server' : 'servers'}.`,
};
const asks = (from: Settings, to: Settings) => KEYS.filter((k) => from[k] !== to[k]).map((k) => ask[k](to)).filter(Boolean);

export async function compare(baseFiles: SourceFile[], headFiles: SourceFile[], launch: Launch, servers: Servers = {}): Promise<Result> {
  const a = readStack(baseFiles);
  const b = readStack(headFiles);
  const none = { launch, before: null, after: null, causes: [], fix: null, advice: [], todo: [], hasDb: b.hasDb, servers };
  if (![a, b].some((x) => x.usesAi || x.hasDb)) return { ...none, verdict: 'nothing' };
  const sa = a.reading.settings;
  const sb = b.reading.settings;
  // AI settings mean nothing in a version that has no AI yet, so they can't have changed.
  const changed = KEYS.filter((k) => sa[k] !== sb[k] && (a.usesAi || !AI_KEYS.includes(k)));
  if (!changed.length && a.hasDb === b.hasDb && a.usesAi === b.usesAi) return { ...none, verdict: 'unchanged' };

  // An app without AI has no AI chats.
  const day = (x: AppReading): Launch => (x.usesAi ? launch : { ...launch, chatsPerUser: 0 });
  const ca = companyOf(a, servers);
  const cb = companyOf(b, servers);
  const before = await side(ca, day(a));
  const after = await side(cb, day(b));
  const worse = (before.run.survived && !after.run.survived) || after.limit < before.limit * 0.9 || after.run.downMinutes > before.run.downMinutes + 5;
  const better = (!before.run.survived && after.run.survived) || after.limit > before.limit * 1.1 || after.run.downMinutes < before.run.downMinutes - 5;
  if (!worse) return { ...none, verdict: better ? 'better' : 'same', before, after };

  // Which change did it: put the old value back, one at a time, and run the day again.
  const pain = (r: Run) => (r.survived ? 0 : 1e9) + r.downMinutes * 1e5 + r.totals.lostMoney;
  const groups: (keyof Settings)[][] = changed.includes('holdsConn') ? [['holdsConn', 'leaksOnError']] : [];
  for (const k of changed) if (!groups.some((g) => g.includes(k))) groups.push([k]);
  const old = (keys: (keyof Settings)[], from: Settings) => Object.fromEntries(keys.map((k) => [k, from[k]]));
  // If launch day still survives, look at a day big enough to break it.
  const hard = after.run.survived ? { ...day(b), visitors: Math.min(before.limit, Math.ceil(after.limit * 1.3)) } : day(b);
  const broken = after.run.survived ? pain(simulateDay(cb, hard, SEED)) : pain(after.run);
  const ranked = groups.length < 2 ? groups.map((g) => ({ g, pain: 0 }))
    : groups.map((g) => ({ g, pain: pain(simulateDay({ ...cb, ...old(g, ca) }, hard, SEED)) })).sort((x, y) => x.pain - y.pain);
  const keys = ranked.length && ranked[0].pain < broken * 0.9 ? ranked[0].g : changed;
  const causes = keys.filter((k) => changed.includes(k)).map((key): Cause => {
    const gone = !b.reading.found[key].path && !!a.reading.found[key].path;
    const at: Found = gone ? a.reading.found[key] : b.reading.found[key];
    return { key, path: at.path, line: at.line, text: say[key](sa, sb), ...(gone ? { gone } : {}) };
  });

  // The fix has to work on the code itself: apply it, read the result again, simulate that.
  let edits: Fix | null = keys.includes('holdsConn') ? fixTransactions(headFiles, sb) : null;
  if (!edits) {
    const patch = makePatch(headFiles, sb, { ...sb, ...old(keys, sa) } as Settings);
    const next = new Map(headFiles.map((f) => [f.path, f]));
    for (const c of patch.changes) next.set(c.path, { path: c.path, text: c.after });
    edits = { files: [...next.values()], diff: patch.diff, byHand: patch.byHand };
  }
  let fix: Result['fix'] = null;
  let todo = asks(sb, { ...sb, ...old(keys, sa) } as Settings);
  if (edits.diff) {
    const f = readStack(edits.files);
    const fixed = await side(companyOf(f, servers), day(f));
    if (fixed.limit > after.limit && fixed.run.downMinutes <= after.run.downMinutes) {
      fix = { diff: edits.diff, byHand: edits.byHand, after: fixed };
      todo = asks(sb, f.reading.settings);
    }
  }
  return { ...none, verdict: 'worse', before, after, causes, fix, advice: fix ? [] : edits.byHand, todo };
}

/* ---------- the comment ---------- */

/** Control and direction-changing characters become visible, so text can't hide or reorder anything. */
const visible = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const ticks = (s: string) => Math.max(0, ...[...s.matchAll(/`+/g)].map((m) => m[0].length));
/** Text from the repo as inline code. Nothing in it can become markdown, HTML or a mention. */
export function code(s: string): string {
  const t = visible(s.replace(/[\r\n\t]+/g, ' ')).slice(0, 200);
  const fence = '`'.repeat(ticks(t) + 1);
  return fence.length > 1 ? `${fence} ${t} ${fence}` : `\`${t}\``;
}
/** A code block that its own content can't close. */
export function block(text: string, lang: string): string {
  const t = visible(text.replace(/\r\n/g, '\n')).replace(/\n*$/, '');
  const fence = '`'.repeat(Math.max(2, ticks(t)) + 1);
  return `${fence}${lang}\n${t}\n${fence}`;
}

const num = (n: number) => Math.round(n).toLocaleString('en-US');
const many = (s: Side) => `${num(s.limit)}${s.top ? '+' : ''}`;
const clock = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;

const BARS = ' ▁▂▃▄▅▆▇█';
const STEP = 5;
const WIDTH = 60;
const LABEL = 15;

/** Five hours around the launch, one bar per five minutes, one row per part. Red rows: this pull request. Green rows: the fix. */
export function strips(l: Launch, now: Run, fixed: Run | null): string {
  const from = Math.min(1440 - STEP * WIDTH, Math.max(0, Math.floor((l.launchMinute - 60) / 60) * 60));
  const window = (r: Run) => r.frames.slice(from, from + STEP * WIDTH);
  const both = [now, ...(fixed ? [fixed] : [])];
  const top = (f: (x: Frame) => number) => Math.max(1e-9, ...both.flatMap((r) => window(r).map(f)));
  const rows: { name: string; f: (x: Frame) => number; max: number; end: (v: number[]) => string }[] = [
    { name: 'Pages load', f: (x) => x.pagesOk, max: 1, end: (v) => `low ${num(Math.min(...v) * 100)}%` },
    { name: 'Database full', f: (x) => x.nodes.db.load, max: 1, end: (v) => `top ${num(Math.max(...v) * 100)}%` },
    { name: 'Waiting for DB', f: (x) => x.nodes.db.queue, max: top((x) => x.nodes.db.queue), end: (v) => `top ${num(Math.max(...v))}` },
    { name: 'Waiting for AI', f: (x) => x.nodes.ai.queue, max: top((x) => x.nodes.ai.queue), end: (v) => `top ${num(Math.max(...v))}` },
    { name: 'Support line', f: (x) => x.nodes.support.queue, max: top((x) => x.nodes.support.queue), end: (v) => `top ${num(Math.max(...v))}` },
    { name: 'Sales lost', f: (x) => x.sumLostMoney, max: top((x) => x.sumLostMoney), end: (v) => `$${num(v[v.length - 1])}` },
  ];
  const draw = (sign: string, r: Run) => rows.map(({ name, f, max, end }) => {
    const v = window(r).map(f);
    const bars = Array.from({ length: WIDTH }, (_, k) => {
      const mean = v.slice(k * STEP, (k + 1) * STEP).reduce((a, b) => a + b, 0) / STEP / max;
      return BARS[mean <= 0.001 ? 0 : Math.max(1, Math.min(8, Math.round(mean * 8)))];
    }).join('');
    return `${sign} ${name.padEnd(LABEL)}${bars}  ${end(v)}`;
  });
  const hours = Array.from({ length: (STEP * WIDTH) / 60 }, (_, h) => clock(from + h * 60).padEnd(60 / STEP)).join('');
  return block([
    `@@ ${'THIS PR'.padEnd(LABEL - 1)}${hours}`,
    ...draw('-', now),
    ...(fixed ? [`@@ ${'WITH THE FIX'.padEnd(LABEL - 1)}${hours}`, ...draw('+', fixed)] : []),
  ].map((t) => t.trimEnd()).join('\n'), 'diff');
}

/** Every step from the first cause to the last effect, with the time it happened. */
function timeline(run: Run): string[] {
  return diagnose(run).chain.map((i) => run.events[i]).map((e) => `| **${clock(e.minute)}** | ${e.text.replace(/[^\w ,.%'-]/g, '')} |`);
}

/** Where the app is: its folder in the repo, and optionally the repo and commit to link to. */
export interface Where { folder?: string; repo?: string; sha?: string }
function place(c: Cause, w: Where): string {
  if (!c.path) return '';
  const full = [w.folder, c.path].filter(Boolean).join('/');
  const label = code(`${full}:${c.line}`);
  if (!/^[\w.-]+\/[\w.-]+$/.test(w.repo ?? '') || !/^[0-9a-f]{40}$/.test(w.sha ?? '')) return `${label} `;
  const path = full.split('/').map((p) => encodeURIComponent(p).replace(/[()]/g, (x) => `%${x.charCodeAt(0).toString(16)}`)).join('/');
  return `[${label}](https://github.com/${w.repo}/blob/${w.sha}/${path}#L${c.line}) `;
}

/** Paths in the diff count from the top of the repo, so `git apply` works there. */
function fromTop(diff: string, folder?: string): string {
  if (!folder) return diff;
  let head = false;
  return diff.split('\n').map((l) => {
    if (l.startsWith('diff --git ')) head = true;
    else if (l.startsWith('@@')) head = false;
    return head ? l.replace(/^diff --git a\/(.*) b\/\1$/, (_, p) => `diff --git a/${folder}/${p} b/${folder}/${p}`).replace(/^(--- a|\+\+\+ b)\//, (m) => `${m}${folder}/`) : l;
  }).join('\n');
}

/** Paths come from the pull request and end up in somebody's AI, so only plain ones get in: no spaces, no sentences. */
const PLAIN_PATH = /^[\w./@()[\]+-]{1,200}$/;
/** What the bot found, as a prompt for a coding agent. Null when there is nothing definite to ask for. */
export function prompt(r: Result, w: Where = {}): string | null {
  const full = (path: string) => [w.folder, path].filter(Boolean).join('/');
  const where = (c: Cause) => {
    if (!c.path || !PLAIN_PATH.test(full(c.path))) return '';
    return c.gone ? `${full(c.path)}, line ${c.line} before this pull request: ` : `${full(c.path)}, line ${c.line}: `;
  };
  // Without a fix, the steps with no path say the same as `todo`.
  const hand = (r.fix ? r.fix.byHand : r.advice).flatMap((h) => {
    const at = /^(.*?\.m?[jt]sx?)((?::\d+)?: .*)$/s.exec(h);
    if (at) return PLAIN_PATH.test(full(at[1])) ? [`${full(at[1])}${at[2]}`] : [];
    return r.fix && !h.startsWith('No ') ? [h] : [];
  });
  if (!r.causes.length || !(r.todo.length || hand.length)) return null;
  return [
    'Fix this launch day problem in the code of this pull request.',
    '', 'What is wrong:', ...r.causes.map((c) => `- ${where(c)}${c.text}`),
    ...(r.todo.length ? ['', 'What to change:', ...r.todo.map((t) => `- ${t}`)] : []),
    ...(hand.length ? ['', 'Check by hand:', ...hand.map((h) => `- ${h}`)] : []),
    '', "Don't change anything else.",
  ].join('\n');
}

const PROMO = '**Final Destination** · Live your launch day before it happens. **[Test your own app →](https://final-destination-nu.vercel.app/#/app)**';

/** Where the report opens. For now that is the app running on the same computer (npm run dev). */
const SITE = 'http://localhost:5199/';
const MAX_DIFF = 30_000;
const DAY: Record<ScenarioId, string> = { normal: 'a normal day', viral: 'the launch goes viral', 'ai-slow': 'the AI slows down', 'pay-down': 'payments go down', everything: 'everything goes wrong at once' };

export function comment(r: Result, w: Where = {}): string {
  const { before: a, after: b, launch: l } = r;
  const day = `${num(l.visitors)} visitors, ${DAY[l.scenario]}`;
  const one = (s: string) => `${MARKER}\n**Launch check:** ${s}\n\n${PROMO}\n`;
  if (r.verdict === 'nothing') return one('no AI calls and no database found here, so there is nothing to simulate.');
  if (r.verdict === 'unchanged' || !a || !b) return one('nothing changed for your launch day.');
  if (r.verdict === 'same') return one(b.run.survived
    ? `your app still survives launch day (${day}). It holds up to ${many(b)} visitors. Before: ${many(a)}.`
    : `this change makes no difference. Launch day (${day}) already breaks: the app holds ${many(b)} visitors.`);
  if (r.verdict === 'better') return one(`this change helps your launch day (${day}). It now holds ${many(b)} visitors. Before: ${many(a)}.`);

  const dead = !b.run.survived;
  const fixed = r.fix?.after;
  const row = (name: string, f: (s: Side) => string) => `| ${name} | ${f(a)} | **${f(b)}** |${fixed ? ` ${f(fixed)} |` : ''}`;
  const slowest = (s: Side) => { const v = Math.max(...s.run.frames.map((f) => f.p95)); return v < 1 ? `${num(v * 1000)} ms` : `${v.toFixed(1)} s`; };
  const out = [
    MARKER,
    dead ? `# Time of death: ${clock(b.run.diedAt ?? 0)}` : '# Launch day got weaker',
    '> [!CAUTION]',
    dead
      ? `> **Do not merge.** ${diagnose(b.run).headline} ${num(b.run.downMinutes)} minutes offline and $${num(b.run.totals.lostMoney)} in lost sales on launch day.`
      : `> **You survive this one, with less room.** You held ${many(a)} visitors. Now it is ${many(b)}.`,
    '',
    `**[Open the full report](${SITE}${reportHash(b.run.company, b.run.launch)})** and watch this launch day minute by minute.`,
    '',
    dead ? '### Cause of death' : '### Why',
    ...r.causes.map((c) => `${place(c, w)}\n${c.text}\n`),
    '### The damage',
    `| ${num(l.visitors)} visitors, ${DAY[l.scenario]} | Before | This PR |${fixed ? ' With the fix |' : ''}`,
    `|---|--:|--:|${fixed ? '--:|' : ''}`,
    row('Visitors you can take', many),
    row('Minutes offline', (s) => num(s.run.downMinutes)),
    row('Sales lost', (s) => `$${num(s.run.totals.lostMoney)}`),
    row('Signups lost', (s) => num(s.run.totals.lostSignups)),
    row('Failed requests', (s) => num(s.run.totals.failed)),
    row('Slowest page load', slowest),
    row('Support tickets', (s) => num(s.run.totals.tickets)),
    '',
    ...(dead && timeline(b.run).length > 1 ? ['### How it spread', '| Time | What happened |', '|--:|---|', ...timeline(b.run), ''] : []),
    '### The whole launch, every 5 minutes',
    strips(l, b.run, fixed?.run ?? null),
  ];
  if (r.fix) {
    const full = fromTop(r.fix.diff, w.folder);
    const diff = full.length > MAX_DIFF ? `${full.slice(0, MAX_DIFF)}\n(cut here, too long for a comment)` : full;
    out.push('', '> [!TIP]', `> **${dead ? 'Cheat death.' : 'Get it back.'}** We applied this patch and ran the same day again: ${num(r.fix.after.run.downMinutes)} minutes offline, room for ${many(r.fix.after)} visitors.`, '', '<details><summary><b>Show the patch</b></summary>', '', block(diff, 'diff'), '');
    if (r.fix.byHand.length) out.push('By hand:', ...r.fix.byHand.map((h) => `- ${code(h)}`), '');
    out.push('</details>');
  } else if (r.advice.length) out.push('', '**Fix by hand**', ...r.advice.map((h) => `- ${code(h)}`));
  const paste = prompt(r, w);
  if (paste) out.push('', '### Fix it with AI', 'Paste this into Claude Code or Cursor:', '', block(paste, ''));
  const top = a.top || b.top || r.fix?.after.top;
  const count = b.run.company.instances;
  const host = `${num(count)} ${count === 1 ? 'server' : 'servers'}${b.run.company.autoscale ? `, up to ${num(b.run.company.maxInstances)} under load` : ''}`;
  out.push('', `<sub>A simulation, not a measurement of your app. Assumed: ${num(l.visitors)} visitors, $${l.price} a sale, ${num(l.signupRate * 100)}% sign up and ${num(l.payRate * 100)}% of those pay, ${num(l.chatsPerUser)} AI questions each, ${host}, and the time per page, query and AI answer. Change them in the workflow.${top ? ` + means it still survived ${num(most(l))}, the most we test.` : ''}${r.hasDb ? '' : ' No database found, so none is simulated.'}</sub>`, '', PROMO);
  return `${out.join('\n')}\n`;
}

/** The JSON result: numbers only, without the 1,440 minutes. */
export function summary(r: Result, w: Where = {}) {
  const s = (x: Side | null) => x && { visitorsSurvived: x.limit, atMostTested: x.top, survivesLaunch: x.run.survived, minutesDown: x.run.downMinutes, lostMoney: Math.round(x.run.totals.lostMoney) };
  return { verdict: r.verdict, launch: r.launch, servers: r.servers, before: s(r.before), after: s(r.after), causes: r.causes, fix: r.fix && { ...s(r.fix.after), diff: fromTop(r.fix.diff, w.folder), byHand: r.fix.byHand }, advice: r.advice };
}

/* ---------- command line ---------- */

/** An empty input means "use the default". Anything that is not a sensible number is an error. */
function amount(name: string, raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw?.trim()) return fallback;
  const v = Number(raw.replace(/[_,]/g, ''));
  if (!Number.isFinite(v) || v < min || v > max) throw new Error(`${name} has to be a number from ${min} to ${max}.`);
  return v;
}

type Flags = Record<string, string | undefined>;
export function launchFrom(o: Flags): Launch {
  const id = o.scenario?.trim() || 'ai-slow';
  if (!Object.hasOwn(SCENARIOS, id)) throw new Error(`scenario has to be one of: ${Object.keys(SCENARIOS).join(', ')}.`);
  const l = SCENARIOS[id as ScenarioId].launch;
  return {
    ...l,
    visitors: Math.round(amount('visitors', o.visitors, l.visitors, 100, 200_000)),
    price: amount('price', o.price, l.price, 0, 1_000_000),
    signupRate: amount('signup-rate', o['signup-rate'], l.signupRate, 0, 1),
    payRate: amount('pay-rate', o['pay-rate'], l.payRate, 0, 1),
  };
}
export function serversFrom(o: Flags): Servers {
  const n = Math.round(amount('servers', o.servers, 0, 0, 1000));
  const m = Math.round(amount('max-servers', o['max-servers'], 0, 0, 1000));
  return { ...(n ? { servers: n } : {}), ...(m ? { maxServers: m } : {}) };
}

async function main() {
  const str = { type: 'string' } as const;
  const { values } = parseArgs({
    options: { base: str, head: str, folder: str, visitors: str, scenario: str, price: str, 'signup-rate': str, 'pay-rate': str, servers: str, 'max-servers': str, out: str, json: str, repo: str, sha: str, 'no-fail': { type: 'boolean' } },
  });
  const { 'no-fail': noFail, ...rest } = values;
  const v: Flags = rest;
  if (!v.base || !v.head) throw new Error('Usage: node bot/check.ts --base <folder> --head <folder> [--folder <sub-folder>] [--visitors 50000] [--scenario ai-slow]');
  const folder = (v.folder ?? '').replace(/^\.?\/+|\/+$/g, '').replace(/^\.$/, '');
  // The app may be new in this pull request, so the old version may not have the folder.
  const load = (root: string, optional: boolean) => {
    try { return readFolder(root, folder); } catch (e) {
      if (optional && (e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
  };
  const result = await compare(load(v.base, true), load(v.head, false), launchFrom(v), serversFrom(v));
  const text = comment(result, { folder, repo: v.repo, sha: v.sha });
  const save = (path: string, body: string) => { mkdirSync(dirname(resolve(path)), { recursive: true }); writeFileSync(path, body); };
  if (v.out) save(v.out, text); else process.stdout.write(text);
  if (v.json) save(v.json, `${JSON.stringify(summary(result, { folder }), null, 2)}\n`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `worse=${result.verdict === 'worse'}\n`);
  if (result.verdict === 'worse' && !noFail) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)
  main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 2; });
