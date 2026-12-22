/**
 * Works out what the landing page shows, with the real engine and search, for the demo app on a day when OpenAI slows down.
 * Run it again after any change to src/company: node scripts/landing-data.ts
 */
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const at = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const load = async <T>(p: string) => (await runnerImport<T>(at(p))).module;
const { findLimit, searchPlans } = await load<typeof import('../src/company/search.ts')>('src/company/search.ts');
const { company, launch } = await load<typeof import('../src/ui/landing.data.ts')>('src/ui/landing.data.ts');

const { simulateDay } = await load<typeof import('../src/company/engine.ts')>('src/company/engine.ts');
const { makePlans } = await load<typeof import('../src/company/plans.ts')>('src/company/plans.ts');

/** Every plan on the page is judged by the full engine, not the fast model. Split over 8 processes. */
const SHARDS = 8;
type Row = [number, number, number, number];
const shard = process.argv[2];
if (shard !== undefined) {
  const rows: Row[] = [];
  makePlans(company, launch).forEach((p, i) => {
    if (i % SHARDS !== Number(shard)) return;
    const d = simulateDay(p.company, launch, 7);
    rows.push([i, Number(d.survived), Math.round(d.totals.lostMoney), d.downMinutes]);
  });
  process.stdout.write(JSON.stringify(rows), () => process.exit(0));
  await new Promise(() => {});
}
const full: Row[] = (await Promise.all(Array.from({ length: SHARDS }, (_, i) => new Promise<Row[]>((ok, no) => execFile(process.execPath, [fileURLToPath(import.meta.url), String(i)], { maxBuffer: 1e8 }, (e, out) => (e ? no(e) : ok(JSON.parse(out.slice(out.indexOf('[['))) as Row[]))))))).flat();
const exact = new Map(full.map((r) => [r[0], r]));

const limit = await findLimit(company, launch);
const r = await searchPlans(company, launch, () => {});
const out = {
  limit,
  /** By plan id: survived, money lost, minutes down, extra cost. */
  scores: r.scores.map((s) => { const x = exact.get(s.plan.id)!; return [x[1], x[2], x[3], s.extraCost]; }),
  finalists: r.finalists.map((f) => ({ id: f.plan.id, lived: f.lived, lostMoney: f.lostMoney })),
  winner: r.winner && { ...r.winner, plan: r.winner.plan.id },
};
writeFileSync(at('src/ui/landing.result.json'), JSON.stringify(out));

console.log(`${r.scores.length} plans, ${out.scores.filter((s) => s[0]).length} survive (full engine). Limit ${limit.visitors}.`);
console.log(`Before: ${r.before.downMinutes} minutes down, $${r.before.totals.lostMoney} lost.`);
console.log(r.after ? `After: ${r.after.downMinutes} minutes down, $${r.after.totals.lostMoney} lost.` : 'Nothing holds.');
console.log(r.winner?.plan.changes.map((c) => c.label).join(' + '));
console.log(out.finalists.map((f) => `${f.id}: ${f.lived.filter(Boolean).length}/${f.lived.length}`).join(', '));
const split = (open: boolean) => { const ids = r.scores.filter((s) => s.plan.company.holdsConn === open).map((s) => exact.get(s.plan.id)!); return `${ids.filter((x) => x[1]).length} of ${ids.length}`; };
console.log(`Connection kept open: ${split(true)} survive. Closed first: ${split(false)} survive.`);
