import type { NodeId, Run } from '../../company/types.ts';
import { Chart, type Series } from './charts.tsx';
import { MapCanvas } from './LiveMap.tsx';
import './live.css';

/** The live company map. Paints run.frames[minute] with moving traffic. */
export function LiveMap(p: { run: Run; minute: number; playing: boolean; focus?: NodeId | null }) { return <MapCanvas {...p} />; }
/** One time chart up to `minute`. `ghost` = the run before the fix, dashed. */
export function DayChart(p: { run: Run; minute: number; series: Series; title: string; ghost?: Run | null; height?: number }) { return <Chart {...p} />; }
export type { Series };
export { HeatDay, LimitCurve } from './charts.tsx';
export { Finalists, PlanCloud } from './plans.tsx';
export { CauseChain } from './CauseChain.tsx';
export { HeroLive } from './HeroLive.tsx';
export { useReplay } from './useReplay.ts';
