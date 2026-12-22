import { beforeAll, describe, expect, it } from 'vitest';
import { simulateDay } from '../src/company/engine.ts';
import { PLAN_KEYS, changesFrom, extraCost, makePlans } from '../src/company/plans.ts';
import { LIMIT_SEEDS, diagnose, findLimit, searchPlans } from '../src/company/search.ts';
import { SCENARIOS, toCompany, type Company, type DayEvent, type Run, type SearchResult } from '../src/company/types.ts';
import { DEMO } from '../src/repo/demo.ts';
import { makePatch } from '../src/repo/patch.ts';
import { read } from '../src/repo/reader.ts';

const company = toCompany(read(DEMO.name, DEMO.files).settings);
const launch = SCENARIOS['ai-slow'].launch;

describe('plans', () => {
  const plans = makePlans(company, launch);

  it('is a real grid, starts with the unchanged company and has no doubles', () => {
    expect(plans.length).toBeGreaterThan(300);
    expect(plans.length).toBeLessThan(1500);
    expect(plans[0].company).toEqual(company);
    expect(plans[0].changes).toEqual([]);
    expect(new Set(plans.map((p) => JSON.stringify(p.company))).size).toBe(plans.length);
    expect(plans.map((p) => p.id)).toEqual(plans.map((_, i) => i));
  });

  it('lists exactly the settings that differ', () => {
    for (const p of plans) {
      const diff = (Object.keys(company) as (keyof Company)[]).filter((k) => company[k] !== p.company[k]);
      // Every setting that moved is one we have words for, so nothing changes silently.
      for (const k of diff) expect(PLAN_KEYS).toContain(k);
      // One line per setting. The leak is part of the connection fix.
      const lines = diff.filter((k) => !(k === 'leaksOnError' && diff.includes('holdsConn')));
      expect(p.changes).toHaveLength(lines.length);
      const each = lines.map((k) => changesFrom(company, { ...company, [k]: p.company[k] })[0]);
      expect(p.changes.map((c) => c.label).sort()).toEqual(each.map((c) => c.label).sort());
    }
  });

  it('says "code" only for what the patch really writes', () => {
    const seen = new Map<string, boolean>();
    for (const p of plans) for (const k of PLAN_KEYS) {
      if (p.company[k] === company[k] || k === 'leaksOnError') continue;
      const one = { ...company, [k]: p.company[k], ...(k === 'holdsConn' ? { leaksOnError: false } : {}) };
      const [change] = changesFrom(company, one);
      if (seen.has(change.label)) continue;
      const patch = makePatch(DEMO.files, company, one);
      const written = patch.changes.length > 0 && patch.byHand.length === 0;
      expect([change.label, change.code]).toEqual([change.label, written]);
      seen.set(change.label, written);
    }
    expect([...seen.values()]).toContain(true);
    expect([...seen.values()]).toContain(false);
  });

  it('charges for extra servers and people, never for less', () => {
    expect(extraCost(company, company)).toBe(0);
    expect(extraCost(company, { ...company, supportStaff: company.supportStaff + 1 })).toBeGreaterThan(0);
    expect(extraCost(company, { ...company, maxInstances: 1 })).toBe(0);
  });

  it('offers pay-later only when payments break', () => {
    expect(plans.some((p) => p.company.payLater)).toBe(false);
    expect(makePlans(company, SCENARIOS['pay-down'].launch).some((p) => p.company.payLater)).toBe(true);
  });
});

describe('search', () => {
  let r: SearchResult;
  const seen: number[] = [];
  beforeAll(async () => { r = await searchPlans(company, launch, (p) => { seen.push(p.tried); expect(p.scores).toHaveLength(p.tried); }); }, 180_000);

  it('streams progress up to every plan', () => {
    expect(seen.length).toBeGreaterThan(10);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(seen[seen.length - 1]).toBe(r.scores.length);
  });

  it('has a winner that is at least as good as today', () => {
    expect(r.before.survived).toBe(false);
    expect(r.winner).not.toBeNull();
    expect(r.after!.survived).toBe(true);
    expect(r.after!.totals.lostMoney).toBeLessThanOrEqual(r.before.totals.lostMoney);
    const lived = (id: number) => r.finalists.find((f) => f.plan.id === id)!.lived.filter(Boolean).length;
    expect(lived(r.winner!.plan.id)).toBeGreaterThanOrEqual(lived(0));
    for (const f of r.finalists) expect(lived(r.winner!.plan.id)).toBeGreaterThanOrEqual(lived(f.plan.id));
  });

  it('takes the winner from full-engine days, on the main crowd', () => {
    const again = simulateDay(r.winner!.plan.company, launch, 7);
    expect(r.after!.seed).toBe(7);
    expect(again.totals.lostMoney).toBe(r.winner!.lostMoney);
    expect(again.downMinutes).toBe(r.winner!.downMinutes);
  }, 30_000);

  it('gives no winner when nothing can hold', async () => {
    const hopeless = { ...company, dbMax: 1, instances: 1, maxInstances: 1, autoscale: false, poolMax: 1 };
    const dead = await searchPlans(hopeless, { ...launch, visitors: 60_000, spike: 200 }, () => {});
    expect(dead.before.survived).toBe(false);
    expect(dead.winner).toBeNull();
    expect(dead.after).toBeNull();
  }, 180_000);
});

describe('diagnosis', () => {
  const check = (run: Run) => {
    const d = diagnose(run);
    const minutes = d.chain.map((i) => run.events[i].minute);
    expect(minutes).toEqual([...minutes].sort((a, b) => a - b));
    expect(d.headline.split(/\s+/).length).toBeLessThan(14);
    if (d.chain.length) {
      expect(run.events[d.chain[0]].node).toBe(d.root);
      expect(run.events[d.chain[0]].cause).toBeNull();
      for (const i of d.chain.slice(1)) expect(d.chain).toContain(run.events[i].cause);
    }
    return d;
  };

  it('is in time order and every step has its cause, on every kind of day', () => {
    for (const s of Object.values(SCENARIOS)) check(simulateDay(company, s.launch, 7));
  }, 60_000);

  it('starts the ai-slow day at OpenAI', () => {
    const run = simulateDay(company, launch, 7);
    const d = check(run);
    expect(d.root).toBe('ai');
    expect(d.chain.length).toBeGreaterThan(1);
  }, 30_000);

  it('follows the events it gets, not a script', () => {
    const run = simulateDay(company, launch, 7);
    const e = (minute: number, node: DayEvent['node'], kind: DayEvent['kind'], text: string, cause: number | null): DayEvent => ({ minute, node, kind, text, cause });
    const d = check({ ...run, survived: false, diedAt: 40, events: [
      e(10, 'support', 'strained', 'A long line for support', null),
      e(20, 'pay', 'down', 'Payments stop', null),
      e(30, 'db', 'strained', 'Orders pile up', 1),
      e(40, 'web', 'down', 'Pages stop loading', 2),
      e(50, 'db', 'back', 'Database is back', 3),
      e(60, 'support', 'down', 'Support is flooded', 3),
    ] });
    expect(d.chain).toEqual([1, 2, 3, 5]);
    expect(d.root).toBe('pay');
    expect(d.headline).toBe('Payments stop, then orders pile up, so pages stop loading.');
  }, 30_000);
});

describe('limit', () => {
  it('survives below the limit and fails clearly above it', async () => {
    const l = await findLimit(company, launch);
    // The limit means: all of these crowds survive. Between that and "none survives" luck decides, so count crowds.
    const alive = (x: number) => LIMIT_SEEDS.filter((s) => simulateDay(company, { ...launch, visitors: Math.round(l.visitors * x) }, s).survived).length;
    const all = LIMIT_SEEDS.length;
    expect(l.visitors).toBeGreaterThan(0);
    expect(l.curve).toHaveLength(12);
    expect(l.curve.map((p) => p.visitors)).toEqual([...l.curve.map((p) => p.visitors)].sort((a, b) => a - b));
    expect(l.curve[0].pagesOk).toBeGreaterThan(l.curve[11].pagesOk);
    expect([0.5, 0.8, 1].map(alive)).toEqual([all, all, all]);
    expect(alive(1.2)).toBeLessThan(all);
    expect([1.5, 2].map(alive)).toEqual([0, 0]);
  }, 180_000);
});
