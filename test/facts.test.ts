import { expect, it } from 'vitest';
import { DEMO } from '../src/repo/demo.ts';
import { read } from '../src/repo/reader.ts';
import { VERIFY_SEEDS, candidates, finalists, play } from '../src/sim/solver.ts';
import { connectionsNeeded } from '../src/sim/theory.ts';
import { WORLD } from '../src/sim/types.ts';
import { FINALISTS, TRIED, WINNER } from '../src/ui/facts.ts';

it('the landing page shows what the solver really finds', () => {
  const s = read(DEMO.name, DEMO.files).settings;
  const all = candidates(s).map((c, i) => play(i, c, WORLD));
  expect(all.map((t) => (t.survived ? 1 : 0)).join('')).toBe(TRIED);
  expect(all.filter((t) => t.s.holdsConn && t.survived)).toHaveLength(0);
  expect(all.filter((t) => !t.s.holdsConn && t.survived)).toHaveLength(416);
  const top = finalists(all, s).map((t) => ({ i: t.i, lived: VERIFY_SEEDS.map((seed) => (play(t.i, t.s, WORLD, seed).survived ? 1 : 0)).join('') }));
  expect(top).toEqual(FINALISTS.map(({ i, lived }) => ({ i, lived })));
  expect(top.find((t) => !t.lived.includes('0'))!.i).toBe(WINNER);
  const need = (x: typeof s, launch: boolean) => Math.round(connectionsNeeded(x, WORLD, launch));
  expect([need(s, false), need(s, true), need({ ...s, holdsConn: false }, true)]).toEqual([10, 219, 3]);
}, 60_000);
