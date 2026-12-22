import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseRepo } from '../src/repo/github.ts';
import { makePatch } from '../src/repo/patch.ts';
import { read, type SourceFile } from '../src/repo/reader.ts';
import { simulate } from '../src/sim/engine.ts';
import { VERIFY_SEEDS, candidates, finalists, play, rank, type Timeline } from '../src/sim/solver.ts';
import { WORLD } from '../src/sim/types.ts';

const PATHS = ['lib/ai.ts', 'lib/db.ts', 'app/api/chat/route.ts', 'app/login/page.tsx'];
const demo: SourceFile[] = PATHS.map((path) => ({ path, text: readFileSync(join('demo-app', path), 'utf8') }));
const one = (text: string, path = 'app/api/chat/route.ts') => read('t', [{ path, text }]);
const ROUTE = (body: string) => `import OpenAI from 'openai';\nconst openai = new OpenAI();\nexport async function POST(req: Request) {\n${body}\n}\n`;
const CALL = "const a = await openai.responses.create({ model: 'x', input: 'hi' });";

describe('reading the code', () => {
  it('finds the demo app’s settings, and where they are', () => {
    const r = read('demo', demo);
    expect(r.usesAi).toBe(true);
    expect(r.settings).toMatchObject({
      poolMax: 10, poolWaitMs: 0, holdsConn: true, leaksOnError: true, sdkRetries: 2, appRetries: 2,
      timeoutMs: 600_000, aiCap: 0, breaker: false, fallback: false,
    });
    expect(r.found.holdsConn).toMatchObject({ from: 'code', path: 'app/api/chat/route.ts' });
    // The line it points at really is the line.
    const at = (k: 'holdsConn' | 'appRetries' | 'poolMax') => {
      const f = r.found[k];
      return demo.find((x) => x.path === f.path)!.text.split('\n')[f.line! - 1];
    };
    expect(at('holdsConn')).toContain('pool.connect()');
    expect(at('appRetries')).toContain('for (let attempt');
    expect(at('poolMax')).toContain('new Pool(');
    expect(r.found.poolMax.from).toBe('default');
  });

  it('reads options that are set', () => {
    const r = one("const openai = new OpenAI({ apiKey: k, timeout: 30 * 1000, maxRetries: 5 });\nconst pool = new Pool({\n  max: 25,\n  connectionTimeoutMillis: 5_000,\n});", 'lib/x.ts');
    expect(r.settings).toMatchObject({ timeoutMs: 30_000, sdkRetries: 5, poolMax: 25, poolWaitMs: 5000 });
    expect(r.found.poolMax).toMatchObject({ from: 'code', line: 3 });
  });

  it('knows a connection given back in finally is held but not leaked', () => {
    const r = one(ROUTE(`const db = await pool.connect();\ntry { ${CALL} } finally { db.release(); }`));
    expect(r.settings).toMatchObject({ holdsConn: true, leaksOnError: false });
  });

  it('is fine with a connection given back before the AI call', () => {
    const r = one(ROUTE(`const db = await pool.connect();\nawait db.query('select 1');\ndb.release();\n${CALL}`));
    expect(r.settings.holdsConn).toBe(false);
  });

  it('says when there is no AI at all', () => {
    expect(one('export const add = (a: number, b: number) => a + b;', 'lib/add.ts').usesAi).toBe(false);
  });

  it('understands the usual ways to write a repo', () => {
    const want = { owner: 'a-b', repo: 'c.d', ref: 'HEAD', dir: '' };
    for (const s of ['a-b/c.d', ' https://github.com/a-b/c.d ', 'github.com/a-b/c.d/', 'https://github.com/a-b/c.d.git']) expect(parseRepo(s)).toEqual(want);
    expect(parseRepo('https://github.com/a/b/tree/main/apps/web')).toEqual({ owner: 'a', repo: 'b', ref: 'main', dir: 'apps/web' });
    expect(parseRepo('hello')).toBeNull();
    expect(parseRepo('')).toBeNull();
  });
});

describe('cheating death', () => {
  const start = read('demo', demo).settings;
  let first: Timeline[];
  let top: Timeline[];
  let best: Timeline;
  const lived = (t: Timeline) => VERIFY_SEEDS.filter((seed) => simulate(t.s, WORLD, seed).survived).length;

  beforeAll(() => {
    // Half the grid the app searches (one pool-wait value), which keeps this quick.
    first = candidates(start).filter((c) => c.poolWaitMs === start.poolWaitMs).map((s, i) => play(i, s, WORLD));
    top = finalists(first, start);
    const scores = top.map(lived);
    best = rank(top.filter((_, i) => scores[i] === Math.max(...scores)), start)[0];
  }, 60_000);

  it('tries 960 different fixes, one of them being no fix', () => {
    const all = candidates(start);
    expect(all).toHaveLength(960);
    expect(new Set(all.map((s) => JSON.stringify(s))).size).toBe(960);
    expect(all).toContainEqual(start);
  });

  it('finds fixes that live and fixes that don’t', () => {
    const n = first.filter((t) => t.survived).length;
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(first.length);
  });

  it('picks a fix that survives 20 other crowds on the same servers', () => {
    expect(lived(best)).toBe(20);
    expect(best.s.instances).toBe(start.instances);
  });

  it('throws out at least one fix that only got lucky', () => {
    expect(top.some((t) => lived(t) < 20)).toBe(true);
  });

  it('writes a patch git accepts, and the patched code reads as fixed', () => {
    const patch = makePatch(demo, start, best.s);
    expect(patch.byHand).toEqual([]);
    const dir = mkdtempSync(join(tmpdir(), 'final-destination-'));
    try {
      for (const f of demo) { mkdirSync(dirname(join(dir, f.path)), { recursive: true }); writeFileSync(join(dir, f.path), f.text); }
      writeFileSync(join(dir, 'fix.patch'), patch.diff);
      const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
      git('init', '-q');
      git('apply', '--check', 'fix.patch');
      git('apply', 'fix.patch');
      for (const c of patch.changes) expect(readFileSync(join(dir, c.path), 'utf8')).toBe(c.after);
      const after = read('fixed', demo.map((f) => ({ path: f.path, text: readFileSync(join(dir, f.path), 'utf8') }))).settings;
      const { holdsConn, leaksOnError, sdkRetries, appRetries, timeoutMs, poolMax, poolWaitMs } = best.s;
      expect(after).toMatchObject({ holdsConn, leaksOnError, sdkRetries, appRetries, timeoutMs, poolMax, poolWaitMs });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('can write every kind of change', () => {
    const to = { ...start, holdsConn: false, leaksOnError: false, sdkRetries: 0, appRetries: 0, timeoutMs: 20_000, poolWaitMs: 5000, aiCap: 40, breaker: true, fallback: true };
    const p = makePatch(demo, start, to);
    const text = (path: string) => p.changes.find((c) => c.path === path)!.after;
    expect(text('lib/ai.ts')).toMatch(/maxRetries: 0,[\s\S]*timeout: 20_000,/);
    expect(text('lib/ai.ts')).toContain('guard(() => openai.chat.completions.create(');
    expect(text('lib/ai.ts')).toContain('MAX_ATTEMPTS = 1;');
    expect(text('lib/db.ts')).toContain('connectionTimeoutMillis: 5_000,');
    expect(text('lib/cheat-death.ts')).toMatch(/MAX_IN_FLIGHT = 40[\s\S]*COOLDOWN_MS/);
    expect(text('app/api/chat/route.ts')).toContain('export const POST = withFallback(handle);');
  });

  it('leaves a transaction alone and says so', () => {
    const f = { path: 'app/api/chat/route.ts', text: ROUTE(`const db = await pool.connect();\nawait db.query('BEGIN');\n${CALL}\nawait db.query('COMMIT');\ndb.release();`) };
    const from = read('t', [f]).settings;
    const p = makePatch([f], from, { ...from, holdsConn: false, leaksOnError: false });
    expect(p.changes).toEqual([]);
    expect(p.byHand[0]).toContain('transaction');
  });
});

describe('other disasters', () => {
  it('the fix also survives launch days it was not tuned on, and the original code survives none', () => {
    const files = ['lib/ai.ts', 'lib/db.ts', 'app/api/chat/route.ts'].map((path) => ({ path, text: readFileSync(`demo-app/${path}`, 'utf8') }));
    const before = read('demo', files).settings;
    const after = { ...before, holdsConn: false, leaksOnError: false, sdkRetries: 1, aiCap: 80, fallback: true };
    for (const slowX of [2, 4, 8, 12, 16]) for (const trafficX of [2, 3, 4, 5]) for (const rejectShare of [0.1, 0.25, 0.5]) {
      const w = { ...WORLD, slowX, trafficX, rejectShare };
      expect(simulate(before, w, 1).survived, `before ${slowX}/${trafficX}/${rejectShare}`).toBe(false);
      expect(simulate(after, w, 1).survived, `after ${slowX}/${trafficX}/${rejectShare}`).toBe(true);
    }
  });
});
