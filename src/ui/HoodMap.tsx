import type { Frame, Limit, Run, SearchResult } from '../company/types.ts';

/** Under the hood, as a schematic. Every curve and number comes from the simulated day, not from a drawing. */
const FROM = 8 * 60;
const TO = 14 * 60;
const NW = 190;
const NH = 86;
const PW = NW - 24;
const int = (v: number) => Math.round(v).toLocaleString('en-US');

type Tone = 'blue' | 'amber' | 'red' | 'green' | 'grey';

function Node({ x, y, name, value, rule, tone, run, pick }: { x: number; y: number; name: string; value: string; rule: string; tone: Tone; run: Run; pick: (f: Frame) => number }) {
  const v = run.frames.slice(FROM, TO).map(pick);
  const max = Math.max(...v, 1e-9);
  const px = (m: number) => ((m - FROM) / (TO - FROM)) * PW;
  const pts = v.map((n, i) => (i % 3 ? '' : 'L' + px(FROM + i).toFixed(1) + ' ' + (32 - (n / max) * 32).toFixed(1))).join('');
  const [a, b] = run.launch.aiTrouble;
  return (
    <g transform={'translate(' + x + ' ' + y + ')'} className={'hx-node t-' + tone}>
      <rect width={NW} height={NH} className="hx-box" />
      <rect width="3" height={NH} className="hx-tag" />
      <text x="12" y="19" className="hx-t">{name}</text>
      <text x={NW - 12} y="19" textAnchor="end" className="hx-v">{value}</text>
      <g transform="translate(12 28)">
        <rect x={px(a)} width={px(b) - px(a)} height="32" className="hx-band" />
        <path d={'M0 32' + pts + 'L' + PW + ' 32Z'} className="hx-area" />
        <path d={'M' + pts.slice(1)} className="hx-line" />
        <line x2={PW} y1="32" y2="32" className="hx-axis" />
        <line y1="0" y2="32" className="hx-now" />
      </g>
      <text x="12" y="77" className="hx-m">{rule}</text>
    </g>
  );
}

function Flow({ d, tone, dash = false }: { d: string; tone: Tone; dash?: boolean }) {
  return (
    <g className={'hx-flow t-' + tone}>
      <path d={d} markerEnd={'url(#hx-' + tone + ')'} className={dash ? 'is-dash' : undefined} />
    </g>
  );
}

const Frame_ = ({ x, y, w, h, n, name, note }: { x: number; y: number; w: number; h: number; n: string; name: string; note?: string }) => (
  <g className="hx-frame">
    <rect x={x} y={y} width={w} height={h} />
    <path d={'M' + x + ' ' + (y + 9) + 'V' + y + 'h9M' + (x + w - 9) + ' ' + y + 'h9v9M' + (x + w) + ' ' + (y + h - 9) + 'v9h-9M' + (x + 9) + ' ' + (y + h) + 'h-9v-9'} />
    <text x={x + 14} y={y + 21}><tspan className="hx-n">{n}</tspan><tspan dx="8" className="hx-h">{name}</tspan>{note && <tspan dx="10" className="hx-m">{note}</tspan>}</text>
  </g>
);

const Rows = ({ x, y, w, rows }: { x: number; y: number; w: number; rows: [string, string][] }) => (
  <g>{rows.map(([k, v], i) => (
    <g key={k} transform={'translate(' + x + ' ' + (y + i * 22) + ')'}><text className="hx-m">{k}</text><text x={w} textAnchor="end" className="hx-v">{v}</text><line x2={w} y1="7" y2="7" className="hx-rule" /></g>
  ))}</g>
);

export function HoodMap({ run, limit, result }: { run: Run; limit: Limit; result: SearchResult }) {
  const c = run.company;
  const l = run.launch;
  const peak = (f: (x: Frame) => number) => Math.max(...run.frames.map(f));
  const top = limit.curve[limit.curve.length - 1].visitors;
  const sx = (v: number) => 948 + (v / top) * 224;
  const sy = (v: number) => 132 - v * 84;
  const win = result.winner!;
  const lost = run.totals.lostMoney;
  const best = result.finalists.filter((f) => f.plan.id !== 0).slice(0, 8);
  const crowds = best[0]?.lived.length ?? 0;
  const wait = Array.from({ length: 47 }, (_, i) => { const r = i / 50; return (i ? 'L' : 'M') + (r * 180).toFixed(1) + ' ' + (54 - Math.min(54, (1 / (1 - r) - 1) * 4.4)).toFixed(1); }).join('');
  return (
    <svg className="hx" viewBox="0 0 1200 482" role="img" aria-label="Schematic. Settings from the repo and the launch feed a simulation of people, servers, database, OpenAI, payments and support. It gives your limit and the loss. The search tries 1,008 plans, replays the best on new crowds and writes the winner as a patch.">
      <defs>{(['blue', 'amber', 'red', 'green', 'grey'] as Tone[]).map((t) => <marker key={t} id={'hx-' + t} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto" className={'t-' + t}><path d="M0 0 8 4 0 8Z" /></marker>)}</defs>

      <Frame_ x={0} y={0} w={200} h={312} n="A" name="Input" />
      <text x="14" y="54" className="hx-t">From your code</text>
      <Rows x={14} y={78} w={172} rows={[['pool per server', String(c.poolMax)], ['servers', c.instances + ' to ' + c.maxInstances], ['AI tries', 'up to ' + (c.sdkRetries + 1) * (c.appRetries + 1)], ['AI timeout', c.timeoutMs / 1000 + ' s']]} />
      <text x="14" y="190" className="hx-t">From you</text>
      <Rows x={14} y={214} w={172} rows={[['people', int(l.visitors)], ['price', '$' + l.price], ['launch', '0' + l.launchMinute / 60 + ':00'], ['OpenAI', l.aiSlowX + '× slower']]} />

      <Frame_ x={226} y={0} w={674} h={312} n="B" name="Engine" note={'every request simulated, 08:00 to 14:00 shown'} />
      <Node x={242} y={122} name="People" value={int(peak((f) => f.arrivals)) + '/min'} rule="Δt = −μ · ln(1 − u)" tone="blue" run={run} pick={(f) => f.arrivals} />
      <Node x={468} y={122} name="Servers" value={'peak ' + run.totals.peakInstances} rule="60% full: start one" tone="blue" run={run} pick={(f) => f.nodes.web.load} />
      <Node x={694} y={34} name="Database" value={int(peak((f) => f.nodes.db.load) * 100) + '% full'} rule={'servers × ' + c.poolMax + ', max ' + (c.dbMax - 3)} tone="red" run={run} pick={(f) => f.nodes.db.load} />
      <Node x={694} y={126} name="OpenAI" value={int(peak((f) => f.nodes.ai.queue)) + ' waiting'} rule="log-normal, σ = 0.45" tone="amber" run={run} pick={(f) => f.nodes.ai.queue} />
      <Node x={694} y={218} name="Payments" value={int(peak((f) => f.nodes.pay.rate)) + '/min'} rule="0.8 s, gives up at 5 s" tone="blue" run={run} pick={(f) => f.nodes.pay.rate} />
      <Node x={468} y={218} name="Support" value={int(peak((f) => f.nodes.support.queue)) + ' waiting'} rule={c.supportStaff + ' people, 6 min each'} tone="red" run={run} pick={(f) => f.nodes.support.queue} />

      <Frame_ x={926} y={0} w={274} h={312} n="C" name="Output" />
      <text x="1186" y="21" textAnchor="end" className="hx-m">pages that load</text>
      <g className="t-green">
        <line x1="948" x2="1172" y1={sy(0)} y2={sy(0)} className="hx-axis" /><line x1="948" x2="1172" y1={sy(1)} y2={sy(1)} className="hx-rule" />
        <path d={limit.curve.map((p, i) => (i ? 'L' : 'M') + sx(p.visitors).toFixed(1) + ' ' + sy(p.pagesOk).toFixed(1)).join('')} className="hx-line" />
        <line x1={sx(limit.visitors)} x2={sx(limit.visitors)} y1={sy(1) - 6} y2={sy(0)} className="hx-lim" />
        <text x={sx(limit.visitors) + 8} y={sy(0) - 10} className="hx-v">limit {int(limit.visitors)}</text>
      </g>
      <text x="948" y="150" className="hx-m">0</text><text x="1172" y="150" textAnchor="end" className="hx-m">{int(top)} people</text>
      <text x="948" y="192" className="hx-t">Today, at {int(l.visitors)} people</text>
      <Rows x={948} y={218} w={224} rows={[['money lost', '$' + int(lost)], ['signups lost', int(run.totals.lostSignups)], ['minutes down', String(run.downMinutes)]]} />
      <text x="948" y="294" className="hx-m">cause: {c.holdsConn ? 'connection held during AI' : 'see report'}</text>

      <Frame_ x={0} y={338} w={1200} h={144} n="D" name="Search" note="same day, same people, a different plan each time" />
      <g transform="translate(14 374)">
        <text className="hx-t" y="10">{int(result.scores.length)} plans</text>
        <g transform="translate(0 20)">{result.scores.map((s, i) => <rect key={s.plan.id} x={(i % 56) * 3.4} y={Math.floor(i / 56) * 3.4} width="2.5" height="2.5" className={s.survived ? 'hx-ok' : 'hx-no'} />)}</g>
        <text y="98" className="hx-m">green survives</text>
      </g>
      <g transform="translate(262 374)" className="t-blue">
        <text className="hx-t" y="10">Fast model</text>
        <g transform="translate(0 24)"><path d={wait} className="hx-line" /><line x2="180" y1="54" y2="54" className="hx-axis" /><line x1="180" x2="180" y2="54" className="hx-lim" /></g>
        <text y="98" className="hx-m">M/M/c queue, line vs load</text>
      </g>
      <g transform="translate(508 374)">
        <text className="hx-t" y="10">Full engine</text>
        <g transform="translate(0 22)">{best.flatMap((f, r) => f.lived.map((ok, i) => <rect key={r + '-' + i} x={i * 15} y={r * 7.4} width="12" height="5" className={ok ? 'hx-ok' : 'hx-no'} />))}</g>
        <text y="98" className="hx-m">{best.length} best × {crowds} new crowds</text>
      </g>
      <g transform="translate(754 374)">
        <text className="hx-t" y="10">Winner</text>
        <rect y="24" width="120" height="16" className="hx-no" /><text x="128" y="37" className="hx-v">${int(lost)}</text>
        <rect y="54" width={(120 * win.lostMoney) / lost} height="16" className="hx-ok" /><text x={(120 * win.lostMoney) / lost + 8} y="67" className="hx-v">${int(win.lostMoney)}</text>
        <text y="98" className="hx-m">loses the least money</text>
      </g>
      <g transform="translate(990 374)">
        <text className="hx-t" y="10">Patch</text>
        <rect y="24" width="196" height="20" className="hx-del" /><text x="6" y="39" className="hx-v">- await pool.connect()</text>
        <rect y="48" width="196" height="20" className="hx-add" /><text x="6" y="63" className="hx-v">+ const db = pool</text>
        <text y="98" className="hx-m">ready for git apply</text>
      </g>

      <Flow d="M200 165H240" tone="blue" />
      <Flow d="M432 165H466" tone="blue" />
      <Flow d="M658 150H676V77H692" tone="red" />
      <Flow d="M658 165H692" tone="amber" />
      <Flow d="M658 180H676V261H692" tone="blue" />
      <Flow d="M563 122V80H337V120" tone="red" dash />
      <text x="450" y="72" textAnchor="middle" className="hx-m">refresh, p = 0.5</text>
      <Flow d="M337 208V261H466" tone="red" dash />
      <text x="346" y="280" className="hx-m">angry, p = 0.1</text>
      <Flow d="M900 165H924" tone="green" />
      <Flow d="M563 312V336" tone="green" />
      <Flow d="M212 423H254" tone="grey" />
      <Flow d="M452 423H500" tone="grey" />
      <Flow d="M698 423H746" tone="grey" />
      <Flow d="M936 423H982" tone="grey" />
    </svg>
  );
}
