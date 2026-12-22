import type { ReactElement } from 'react';
import { FINALISTS, TRIED, WINNER } from './facts.ts';

/* Architecture: AC/DC's diagram with our parts in it. */
type Tone = 'plain' | 'accent' | 'data' | 'human' | 'good';
function Box({ x, y, w, h, title, sub, tone = 'plain' }: { x: number; y: number; w: number; h: number; title: string; sub: string; tone?: Tone }) {
  return (
    <g transform={`translate(${x} ${y})`} className={`ax-box ax-box--${tone}`}>
      <rect width={w} height={h} rx="2" />
      <text x="16" y={h / 2 - 4} className="ax-title">{title}</text>
      <text x="16" y={h / 2 + 17} className="ax-sub">{sub}</text>
    </g>
  );
}
function Zone({ x, y, w, h, label }: { x: number; y: number; w: number; h: number; label: string }) {
  return <g className="ax-zone"><rect x={x} y={y} width={w} height={h} rx="2" /><text x={x + 16} y={y + 24}>{label}</text></g>;
}
const PATHS: { d: string; label?: string; lx?: number; ly?: number; anchor?: 'start'; tone?: string }[] = [
  { d: 'M262 118 H314', label: 'files', lx: 291, ly: 108 },
  { d: 'M419 156 V202' },
  { d: 'M520 237 H574', label: 'settings', lx: 549, ly: 227 },
  { d: 'M262 371 H574', label: 'the disaster', lx: 420, ly: 361, tone: 'data' },
  { d: 'M740 290 V320', label: '960 fixes', lx: 750, ly: 311, anchor: 'start' },
  { d: 'M960 371 H979 V128 H986' },
  { d: 'M1090 162 V246' },
  { d: 'M1090 312 V466', label: '240 more days', lx: 1080, ly: 392 },
  { d: 'M990 500 H526', label: 'winning fix', lx: 755, ly: 490, tone: 'good' },
  { d: 'M318 500 H268', label: 'patch', lx: 291, ly: 490, tone: 'good' },
];
/** 2 × 2 × 2 × 2 × 3 × 4 × 5 = 960. The green ones make up the winner. */
const KNOBS: [string, string[], number][] = [
  ['Database seat', ['keep', 'free'], 1], ['Wait for a seat', ['forever', '5 s'], 0], ['Circuit breaker', ['off', 'on'], 0], ['Your retries', ['2', '0'], 0],
  ['Library retries', ['2', '1', '0'], 1], ['AI timeout', ['10 min', '30 s', '20 s', '10 s'], 0], ['AI calls at once', ['any', '80', '60', '40', '20'], 1],
];
export function ArchitectureDiagram() {
  return (
    <svg className="arch" viewBox="0 0 1200 580" role="img" aria-label="How Final Destination works, from your repo to a tested patch">
      <defs><marker id="ax-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z" fill="currentColor" stroke="none" /></marker></defs>
      <Zone x={20} y={40} w={262} h={520} label="YOU" />
      <Zone x={300} y={40} w={240} h={520} label="CODE · src/repo" />
      <Zone x={560} y={40} w={400} h={250} label="SEARCH · 7 KNOBS, 960 FIXES" />
      <Zone x={560} y={300} w={400} h={140} label="SIMULATOR · src/sim" />
      <Zone x={970} y={40} w={210} h={520} label="PROOF" />

      <Box x={40} y={80} w={222} h={76} title="Your GitHub repo" sub="public, Next.js + pg" />
      <Box x={40} y={335} w={222} h={72} title="Launch day" sub="3× visitors, 12 s answers" tone="data" />
      <Box x={40} y={462} w={222} h={76} title="Your project" sub="git apply, review, merge" tone="human" />
      <Box x={318} y={80} w={202} h={76} title="Reader" sub="every setting, file:line" tone="accent" />
      <Box x={318} y={206} w={202} h={62} title="Your settings" sub="retries, timeouts, seats" />
      <Box x={318} y={462} w={202} h={76} title="Patch writer" sub="edits your real files" tone="accent" />

      {KNOBS.map(([name, options, win], r) => (
        <g key={name} transform={`translate(580 ${78 + r * 29})`}>
          <text x="0" y="16" className="ax-model">{name}</text>
          {options.map((o, c) => <g key={o} transform={`translate(${118 + c * 51} 0)`}><rect width="47" height="23" rx="1" className={`ax-lane${c === win ? ' win' : ''}`} /><text x="23.5" y="16" textAnchor="middle" className={`ax-lane__t${c === win ? ' win' : ''}`}>{o}</text></g>)}
        </g>
      ))}
      {['Visitors', 'Server', 'Database', 'OpenAI'].map((t, i) => (
        <g key={t} transform={`translate(${582 + i * 92} 346)`} className="ax-box"><rect width="80" height="40" rx="2" /><text x="40" y="25" textAnchor="middle" className="ax-model">{t}</text></g>
      ))}
      <text x="582" y="414" className="ax-sub">every request, retry and refresh, one by one</text>

      <Box x={990} y={96} w={170} h={64} title="Survivors" sub="416 of 960" />
      <Box x={990} y={250} w={170} h={60} title="Best 12" sub="× 20 other crowds" />
      <Box x={990} y={470} w={170} h={64} title="Winner" sub="survived 20 of 20" tone="good" />
      {PATHS.map((p) => (
        <g key={p.d} className={`ax-path ${p.tone ? `ax-path--${p.tone}` : ''}`}><path d={p.d} markerEnd="url(#ax-arrow)" />{p.label && <text x={p.lx} y={p.ly} textAnchor={p.anchor ?? (p.lx === 1080 ? 'end' : 'middle')} className="ax-label">{p.label}</text>}</g>
      ))}
    </svg>
  );
}

/* Seats needed at once (Little's law) against the 20 the demo app has. */
const NEED = [
  { name: 'Normal day', page: 0.8, chat: 9.24 },
  { name: 'Launch day', page: 2.4, chat: 216.72 },
  { name: 'Launch day, fixed', page: 2.4, chat: 0.72 },
];
export function SeatsNeeded() {
  const max = 260;
  return (
    <div className="pd">
      <div className="pd__legend">Database seats needed at once</div>
      {NEED.map((r, i) => (
        <div className={`pd__row${i === 1 ? ' over' : ''}`} key={r.name}>
          <div className="pd__name">{r.name}</div>
          <div className="pd__track">
            {i === 0 && <div className="pd__have" style={{ left: `${(20 / max) * 100}%`, bottom: -108 }}><em>you have 20</em></div>}
            <div className="pd__bar"><span className="pd-air" style={{ width: `${(r.page / max) * 100}%` }} /><span className="pd-liq" style={{ width: `${(r.chat / max) * 100}%` }} /><b style={{ marginLeft: i === 1 ? 12 : `calc(${((22 - r.page - r.chat) / max) * 100}% + 8px)` }}>{Math.round(r.page + r.chat)} seats</b></div>
          </div>
        </div>
      ))}
    </div>
  );
}

/* The demo app, 4 seconds after the launch, as the simulator sees it. */
export function SeatLayers() {
  const out: ReactElement[] = [];
  const layer = (cols: number, rowsN: number, S: number, ox: number, oy: number, fill: (i: number) => [string, string], key: string) => {
    const iso = (x: number, y: number) => `${(ox + (x - y) * S * 0.866).toFixed(1)},${(oy + (x + y) * S * 0.5).toFixed(1)}`;
    for (let y = 0; y < rowsN; y++) for (let x = 0; x < cols; x++) {
      const [f, s] = fill(y * cols + x);
      out.push(<polygon key={`${key}${x}-${y}`} points={[iso(x, y), iso(x + 1, y), iso(x + 1, y + 1), iso(x, y + 1)].join(' ')} fill={f} stroke={s} strokeWidth="0.8" />);
    }
  };
  const chat: [string, string] = ['rgba(255,255,255,.16)', 'rgba(255,255,255,.75)'];
  layer(10, 2, 21, 105, 12, () => chat, 'seat');
  layer(20, 10, 11, 110, 158, (i) => (i < 20 ? chat : ['rgba(229,83,75,.16)', 'rgba(229,83,75,.7)']), 'slot');
  return (
    <svg className="voxel" viewBox="0 0 440 345" role="img" aria-label="All 20 database seats are held by chats, and 180 of 200 server slots are stuck in line">
      {out}
      <text x="296" y="92" className="voxel__cap">20 database seats</text><text x="296" y="108" className="voxel__cap" style={{ fill: '#f2f2f3' }}>all held by chats</text>
      <text x="310" y="252" className="voxel__cap">200 server slots</text><text x="310" y="268" className="voxel__cap" style={{ fill: '#f0716a' }}>180 stuck in line</text>
      <text x="14" y="340" className="voxel__cap">4 s after the launch, demo app</text>
    </svg>
  );
}

/* How long a person waits before they leave. */
export function PatienceRuler() {
  const hi = 36; const at = (a: number, b: number) => ({ left: `${(a / hi) * 100}%`, width: `${((b - a) / hi) * 100}%` });
  return (
    <div className="tr">
      <div className="tr__row"><div className="tr__name">A page</div><div className="tr__track"><span className="tr__z z-ok" style={at(0, 1)} /><span className="tr__z z-warn" style={at(1, 8)}>Slow</span><span className="tr__z z-trip" style={at(8, hi)}>Gone, half hit refresh</span></div></div>
      <div className="tr__row"><div className="tr__name">A chat</div><div className="tr__track"><span className="tr__z z-ok" style={at(0, 30)}>Still waiting</span><span className="tr__z z-trip" style={at(30, hi)}>Gone</span></div></div>
      <div className="tr__row"><div /><div className="tr__ticks">{[1, 8, 30].map((v) => <span key={v} style={{ left: `${(v / hi) * 100}%` }}>{v} s</span>)}</div></div>
    </div>
  );
}

/** Every fix we tried, one square each. Top half keeps the seat, bottom half gives it back. */
export function Grid960({ cols = 48, split = true }: { cols?: number; split?: boolean }) {
  const s = 12; const gap = split ? 22 : 0; const rowsN = 960 / cols; const at = [...TRIED];
  return (
    <svg className="grid960" viewBox={`0 0 ${cols * s} ${rowsN * s + gap}`} role="img" aria-label="960 fixes tried, 416 survived">
      {at.map((b, i) => <rect key={i} x={(i % cols) * s + 1} y={Math.floor(i / cols) * s + 1 + (i >= 480 ? gap : 0)} width={s - 2} height={s - 2} fill={i === WINNER ? '#fff' : b === '1' ? '#8f9097' : '#3a1f1f'} stroke={i === WINNER ? '#fff' : 'none'} strokeWidth="3" />)}
    </svg>
  );
}

export function Crowds() {
  return (
    <div className="race">
      <div className="crowds">
        <div className="crowds__row head"><span>#</span><span>Fix (all give the seat back)</span><span>20 other random crowds</span><span style={{ textAlign: 'right' }}>Lived</span></div>
        {FINALISTS.map((f, k) => (
          <div className={`crowds__row${f.i === WINNER ? ' win' : ''}`} key={f.i}><code>{k + 1}</code><span>{f.what}</span><div className="crowds__cells">{[...f.lived].map((b, i) => <i key={i} className={b === '1' ? '' : 'x'} />)}</div><b>{[...f.lived].filter((b) => b === '1').length}/20</b></div>
        ))}
      </div>
    </div>
  );
}

/* Real server next to our simulator: reality/results.json */
type Arm = { name: string; v: number; text: string; cls: string };
const LOGIN: Arm[] = [
  { name: 'Before the fix · expected', v: 1.4, text: '1.4%', cls: 'poor sim' }, { name: 'Before the fix · measured', v: 2.1, text: '2.1%', cls: 'poor' },
  { name: 'After the fix · expected', v: 100, text: '100%', cls: 'good sim' }, { name: 'After the fix · measured', v: 100, text: '100%', cls: 'good' },
];
const CHAT: Arm[] = [
  { name: 'Before the fix · expected', v: (100 * 441) / 462, text: '441 of 462', cls: 'poor sim' }, { name: 'Before the fix · measured', v: (100 * 406) / 428, text: '406 of 428', cls: 'poor' },
  { name: 'After the fix · expected', v: (100 * 2) / 450, text: '2 of 450', cls: 'good sim' }, { name: 'After the fix · measured', v: (100 * 4) / 427, text: '4 of 427', cls: 'good' },
];
const Panel = ({ title, sub, arms }: { title: string; sub: string; arms: Arm[] }) => (
  <div className="bc__panel"><div className="bc__head"><strong>{title}</strong><span>{sub}</span></div>
    {arms.map((a) => <div className={`bc__row ${a.cls}`} key={a.name}><div className="bc__line"><span className="bc__name">{a.name}</span><span className="bc__v">{a.text}</span></div><div className="bc__track"><div className="bc__bar" style={{ width: `${a.v}%` }} /></div></div>)}
  </div>
);
export const BenchChart = () => <div className="bc"><Panel title="Login pages that loaded" sub="During the launch · higher is better" arms={LOGIN} /><Panel title="Chats that failed" sub="During the launch · lower is better" arms={CHAT} /></div>;
