import { useMemo, type PointerEvent } from 'react';
import { NODE_NAME, type Frame, type NodeId, type PlanScore, type Run, type SearchResult } from '../company/types.ts';

const n = (x: number) => Math.round(x).toLocaleString('en-US');
const usd = (x: number) => `$${n(x)}`;
const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(Math.floor(m % 60)).padStart(2, '0')}`;
const secs = (x: number) => (x < 1 ? `${n(x * 1000)} ms` : `${x.toFixed(1)} s`);

export interface Span { from: number; to: number }
interface Metric { title: string; pick: (f: Frame) => number; say: (v: number) => string; /** The line you must not reach, and what it means. */ limit?: [at: number, text: string]; bad: (v: number) => boolean; smooth?: boolean }

const METRICS: Metric[] = [
  { title: 'Database connections in use', pick: (f) => f.nodes.db.load * 100, say: (v) => `${n(v)}%`, limit: [100, 'all taken'], bad: (v) => v >= 95 },
  { title: 'Page load time, slowest 5%', pick: (f) => f.p95, say: secs, limit: [8, 'people give up'], bad: (v) => v >= 3 },
  { title: 'Failed requests a minute', pick: (f) => f.failed, say: n, bad: (v) => v >= 5, smooth: true },
  { title: 'Chats waiting for OpenAI', pick: (f) => f.nodes.ai.queue, say: n, bad: () => false, smooth: true },
  { title: 'Support tickets waiting', pick: (f) => f.nodes.support.queue, say: n, bad: (v) => v >= 20 },
  { title: 'Money lost', pick: (f) => f.sumLostMoney, say: usd, bad: (v) => v >= 1 },
];

/** A round number at or above x, for the top of a chart. */
function nice(x: number) {
  const p = 10 ** Math.floor(Math.log10(Math.max(x, 1e-6)));
  return [1, 2, 2.5, 5, 10].map((k) => k * p).find((v) => v >= x * 0.999) ?? x;
}

function Chart({ m, run, ghost, span, minute }: { m: Metric; run: Run; ghost: Run | null; span: Span; minute: number }) {
  const { line, area, old, top } = useMemo(() => {
    const of = (r: Run) => {
      const v = r.frames.map(m.pick);
      return m.smooth ? v.map((_, i) => { const s = v.slice(Math.max(0, i - 2), i + 3); return s.reduce((a, b) => a + b, 0) / s.length; }) : v;
    };
    const mine = of(run); const was = ghost ? of(ghost) : null;
    const seen = [...mine.slice(span.from, span.to + 1), ...(was?.slice(span.from, span.to + 1) ?? [])];
    const high = nice(Math.max(m.limit?.[0] ?? 0, ...seen, 1e-3));
    const path = (v: number[]) => v.slice(span.from, span.to + 1).map((y, i) => `${i ? 'L' : 'M'}${i} ${(100 - (y / high) * 100).toFixed(2)}`).join('');
    const l = path(mine);
    return { line: l, area: `${l}L${span.to - span.from} 100L0 100Z`, old: was && path(was), top: high };
  }, [m, run, ghost, span]);
  const wide = span.to - span.from; const at = Math.min(wide, Math.max(0, minute - span.from));
  const value = m.pick(run.frames[minute]); const bad = m.bad(value);
  const id = `m-${m.title.replace(/\W/g, '')}`;
  const hours = Array.from({ length: 24 }, (_, h) => h * 60).filter((h) => h > span.from + 10 && h < span.to - 10);
  const [a, b] = run.launch.aiTrouble;
  return (
    <figure className={bad ? 'mo-chart is-bad' : 'mo-chart'}>
      <figcaption><span>{m.title}</span><b>{m.say(value)}</b>{ghost && <i>was {m.say(m.pick(ghost.frames[minute]))}</i>}</figcaption>
      <div className="mo-plot">
        <svg viewBox={`0 0 ${wide} 100`} preserveAspectRatio="none" role="img" aria-label={`${m.title}: ${m.say(value)} at ${clock(minute)}`}>
          <clipPath id={id}><rect x="0" y="-5" width={at} height="110" /></clipPath>
          {b > a && <rect x={a - span.from} width={b - a} height="100" className="mo-slow" />}
          <line x1="0" x2={wide} y1="50" y2="50" className="mo-grid" /><line x1="0" x2={wide} y1="100" y2="100" className="mo-grid" />
          {hours.map((h) => <line key={h} x1={h - span.from} x2={h - span.from} y1="0" y2="100" className="mo-grid" />)}
          {old && <path d={old} className="mo-old" />}
          <g clipPath={`url(#${id})`}><path d={area} className="mo-area" /><path d={line} className="mo-line" /></g>
          {m.limit && <line x1="0" x2={wide} y1={100 - (m.limit[0] / top) * 100} y2={100 - (m.limit[0] / top) * 100} className="mo-limit" />}
          <line x1={at} x2={at} y1="0" y2="100" className="mo-now" />
        </svg>
        <span className="mo-top">{m.say(top)}{m.limit && m.limit[0] === top && ` · ${m.limit[1]}`}</span>
        {m.limit && m.limit[0] < top && <span className="mo-top" style={{ top: `${100 - (m.limit[0] / top) * 100}%` }}>{m.say(m.limit[0])} · {m.limit[1]}</span>}
      </div>
      <div className="mo-hours">{hours.map((h) => <span key={h} style={{ left: `${((h - span.from) / wide) * 100}%` }}>{clock(h)}</span>)}</div>
    </figure>
  );
}

/** Six numbers that decide a launch day, on one clock. Drag anywhere to move the clock. */
export function Charts({ run, ghost = null, span, minute, onSeek }: { run: Run; ghost?: Run | null; span: Span; minute: number; onSeek: (m: number) => void }) {
  const seek = (e: PointerEvent<HTMLDivElement>) => {
    const plot = (e.target as HTMLElement).closest('.mo-plot'); if (!plot) return;
    const r = plot.getBoundingClientRect();
    onSeek(Math.round(span.from + Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * (span.to - span.from)));
  };
  return <div className="mo-charts" onPointerDown={seek} onPointerMove={(e) => { if (e.buttons & 1) seek(e); }}>{METRICS.map((m) => <Chart key={m.title} {...{ m, run, ghost, span, minute }} />)}</div>;
}

const WORD = { ok: 'OK', strained: 'Slow', down: 'Down' } as const;
/** Every service right now: state, how full it is, and who is waiting. */
export function Services({ run, minute }: { run: Run; minute: number }) {
  const nodes = run.frames[minute].nodes;
  return (
    <table className="mo-table">
      <thead><tr><th>Service</th><th>State</th><th>In use</th><th>Waiting</th></tr></thead>
      <tbody>{(['web', 'db', 'ai', 'pay', 'support'] as NodeId[]).map((id) => {
        const x = nodes[id];
        return <tr key={id} className={`is-${x.health}`}><td>{NODE_NAME[id]}</td><td><i />{WORD[x.health]}</td><td>{n(Math.min(1, x.load) * 100)}%</td><td>{n(x.queue)}</td></tr>;
      })}</tbody>
    </table>
  );
}

/** Changing nothing, then the plans worth looking at, best first. While the search runs these are quick estimates. */
export function PlanTable({ scores, result }: { scores: PlanScore[]; result: SearchResult | null }) {
  const cost = useMemo(() => new Map(scores.map((s) => [s.plan.id, s.extraCost])), [scores]);
  const win = result?.winner?.plan.id;
  const rows = useMemo(() => {
    if (!result) return [...scores].filter((s) => s.survived && s.plan.changes.length).sort((a, b) => a.lostMoney - b.lostMoney || a.plan.changes.length - b.plan.changes.length).slice(0, 6).map((s) => ({ plan: s.plan, lostMoney: s.lostMoney, lived: null as boolean[] | null }));
    const list = result.finalists.filter((f) => f.plan.id !== 0);
    return [...result.finalists.filter((f) => f.plan.id === 0), ...[...list.filter((f) => f.plan.id === win), ...list.filter((f) => f.plan.id !== win)].slice(0, 5)];
  }, [scores, result, win]);
  return (
    <table className="mo-table mo-plans">
      <thead><tr><th>What you change</th><th>Extra cost</th><th>{result ? 'Average loss' : 'Money lost'}</th><th>Crowds survived</th></tr></thead>
      <tbody>{rows.map((r) => {
        const alive = r.lived?.filter(Boolean).length ?? 0; const all = r.lived?.length ?? 0;
        return (
          <tr key={r.plan.id} className={r.plan.id === win ? 'is-win' : r.plan.id === 0 ? 'is-now' : ''}>
            <td>{r.plan.changes.length ? r.plan.changes.map((c) => <span key={c.label}>{c.label}</span>) : <span>Nothing, as it is today</span>}</td>
            <td>{usd(cost.get(r.plan.id) ?? 0)}</td><td>{usd(r.lostMoney)}</td>
            <td>{r.lived ? <><em><u style={{ width: `${(100 * alive) / Math.max(1, all)}%` }} /></em>{alive} of {all}</> : 'checking'}</td>
          </tr>
        );
      })}</tbody>
    </table>
  );
}
