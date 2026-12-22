// Reality check: runs the real demo app (Next.js + pg + the OpenAI SDK) before and after the generated patch,
// against a real Postgres and a fake OpenAI that turns slow, and compares it with the simulation.
// Needs Postgres (initdb, postgres) on the PATH.   node --experimental-transform-types reality/run.mjs <work dir>
// The work dir has the built apps in before/ and after/ (see README in results.json: "how").
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Sim, rng } from '../src/sim/engine.ts';
import { WORLD } from '../src/sim/types.ts';

const dir = resolve(process.argv[2]);
const CALM = 10, LAUNCH = 45, AFTER = 10;
// One server's share of the simulated startup: half the traffic, half the AI rate limit.
// next start has no request cap, so the simulation gets none here either.
const W = { ...WORLD, pageRps: 20, chatRps: 3, aiLimitRps: 7.5, launchAt: CALM, launchEnd: CALM + LAUNCH, end: CALM + LAUNCH + AFTER + 35, slots: 1e6 };
const kids = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
process.on('exit', () => kids.forEach((k) => k.kill('SIGINT')));

const data = mkdtempSync(join(tmpdir(), 'fd-pg-'));
const PG = 55439;
execFileSync('initdb', ['-D', data, '-U', 'fd', '-A', 'trust', '--locale=C', '-E', 'UTF8'], { stdio: 'ignore' });
kids.push(spawn('postgres', ['-D', data, '-p', String(PG), '-k', '', '-h', '127.0.0.1'], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, LC_ALL: 'C' } }));
const { Client } = createRequire(join(dir, 'before/package.json'))('pg');
for (let i = 0; ; i++) {
  await sleep(300);
  const c = new Client(`postgres://fd@127.0.0.1:${PG}/postgres`);
  try { await c.connect(); } catch (e) { if (i > 30) throw e; continue; }
  await c.query('create database before'); await c.query('create database after'); await c.end(); break;
}

/** Fake OpenAI: same assumptions as the simulation (answer time, 25% rejected, rate limit). */
function fakeAi(port, clock) {
  const rand = rng(11);
  const stats = { calls: 0, rejected: 0 };
  let tokens = W.aiLimitRps * 2, last = 0;
  http.createServer((req, res) => {
    req.resume();
    const t = clock(), launch = t >= W.launchAt && t < W.launchEnd;
    const limit = W.aiLimitRps * (launch ? 1 : 3);
    tokens = Math.min(limit * 2, tokens + (t - last) * limit); last = t;
    stats.calls++;
    if (tokens < 1 || (launch && rand() < W.rejectShare)) {
      stats.rejected++;
      setTimeout(() => { res.writeHead(429, { 'content-type': 'application/json' }); res.end('{"error":{"message":"overloaded"}}'); }, 150 + rand() * 200);
      return;
    }
    tokens--;
    const n = Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
    const s = (W.aiMs / 1000) * (launch ? W.slowX : 1) * Math.exp(0.45 * n - 0.45 ** 2 / 2);
    setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"id":"x","object":"chat.completion","choices":[{"index":0,"finish_reason":"stop","message":{"role":"assistant","content":"Soup."}}]}'); }, s * 1000);
  }).listen(port, '127.0.0.1');
  return stats;
}

const agent = new http.Agent({ keepAlive: true, maxSockets: Infinity });
function hit(port, kind, patience) {
  return new Promise((done) => {
    const req = http.request({ host: '127.0.0.1', port, agent, path: kind === 'page' ? '/login' : '/api/chat', method: kind === 'page' ? 'GET' : 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
      let b = '';
      res.on('data', (d) => (b += d));
      res.on('end', () => { clearTimeout(timer); done(res.statusCode !== 200 ? 'error' : b.includes('"degraded"') ? 'fallback' : 'ok'); });
      res.on('error', () => {});
    });
    const timer = setTimeout(() => { req.destroy(); done('gave up'); }, patience * 1000);
    req.on('error', () => { clearTimeout(timer); done('error'); });
    req.end(kind === 'page' ? undefined : '{"userId":1,"text":"What can I cook?"}');
  });
}

const phase = (t) => (t < W.launchAt ? 'calm' : t < W.launchEnd ? 'launch' : 'after');
const empty = () => ({ page: { calm: {}, launch: {}, after: {} }, chat: { calm: {}, launch: {}, after: {} } });
const add = (o, kind, t, what) => { const x = o[kind][phase(t)]; x[what] = (x[what] ?? 0) + 1; x.total = (x.total ?? 0) + 1; };

async function real(name, port) {
  const db = `postgres://fd@127.0.0.1:${PG}/${name}`;
  const c = new Client(db); await c.connect();
  await c.query('create table messages (id serial primary key, user_id int, role text, content text); create index on messages (user_id, id); create table users (id serial primary key); insert into users select generate_series(1, 1000)');
  await c.end();
  let t0 = Infinity;
  const clock = () => Math.max(0, (performance.now() - t0) / 1000);
  const ai = fakeAi(port + 1, clock);
  kids.push(spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: join(dir, name), stdio: 'ignore', env: { ...process.env, DATABASE_URL: db, OPENAI_API_KEY: 'fake', OPENAI_BASE_URL: `http://127.0.0.1:${port + 1}/v1` },
  }));
  for (let i = 0; (await hit(port, 'page', 5)) !== 'ok'; i++) { if (i > 40) throw new Error(`${name} did not start`); await sleep(300); }
  t0 = performance.now();
  const out = empty(), open = [], rand = rng(5);
  const user = async (kind, tries) => {
    const born = clock();
    const what = await hit(port, kind, kind === 'page' ? W.pagePatience : W.chatPatience);
    add(out, kind, born, what);
    if (what === 'gave up' && tries < 2 && rand() < W.refresh && clock() < CALM + LAUNCH + AFTER) { await sleep(500 + rand() * 1000); await user(kind, tries + 1); }
  };
  const flow = async (kind, rps) => {
    let next = 0;
    while (next < CALM + LAUNCH + AFTER) {
      next += -Math.log(1 - rand()) / (rps * (phase(next) === 'launch' ? W.trafficX : 1));
      const wait = next - clock();
      if (wait > 0) await sleep(wait * 1000);
      open.push(user(kind, 0));
    }
  };
  await Promise.all([flow('page', W.pageRps), flow('chat', W.chatRps)]);
  await Promise.all(open);
  return { ...out, aiCalls: ai.calls, ai429: ai.rejected };
}

function simulated(s) {
  const out = empty(), seen = new Set();
  const sim = new Sim(s, W, 7, (sig, r) => {
    if (sig === 'arrive') return void (r.born < CALM + LAUNCH + AFTER && seen.add(r));
  });
  sim.runUntil(W.end);
  for (const r of seen) add(out, r.kind, r.born, r.done === 'fail' || !r.done ? 'failed' : r.done);
  return out;
}

const bad = { instances: 1, poolMax: 10, poolWaitMs: 0, holdsConn: true, leaksOnError: true, sdkRetries: 2, appRetries: 2, timeoutMs: 600000, aiCap: 0, breaker: false, fallback: false };
const good = { ...bad, holdsConn: false, leaksOnError: false, sdkRetries: 1, aiCap: 80, fallback: true };
const [before, after] = await Promise.all([real('before', 41730), real('after', 41740)]);
const pct = (x) => Math.round((1000 * (x.ok ?? 0)) / x.total) / 10;
const loginPct = (r) => ({ calm: pct(r.page.calm), launch: pct(r.page.launch), after: pct(r.page.after) });
const sims = { before: simulated(bad), after: simulated(good) };
const results = {
  ran: new Date().toISOString(),
  how: 'npm install && next build in copies of demo-app: before/ as is, after/ with `node --experimental-transform-types reality/patch.ts | git apply`. Real Next.js server, real pg pool, real Postgres, real OpenAI SDK, fake OpenAI server.',
  timeline: `${CALM}s calm, ${LAUNCH}s launch, ${AFTER}s after`,
  loginAnsweredWithin8sPct: { before: { real: loginPct(before), simulated: loginPct(sims.before) }, after: { real: loginPct(after), simulated: loginPct(sims.after) } },
  chatDuringLaunch: { before: { real: before.chat.launch, simulated: sims.before.chat.launch }, after: { real: after.chat.launch, simulated: sims.after.chat.launch } },
  raw: { before, after, simulated: sims },
};
writeFileSync(new URL('./results.json', import.meta.url), JSON.stringify(results, null, 2) + '\n');
console.log(JSON.stringify({ login: results.loginAnsweredWithin8sPct, chat: results.chatDuringLaunch }, null, 1));
process.exit(0);
