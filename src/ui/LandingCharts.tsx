import type { Run, SearchResult } from '../company/types.ts';

const usd = (v: number) => '$' + Math.round(v).toLocaleString('en-US');
const COLS = 56;
const CELL = 16;

/** Every plan is one square, in two groups: the connection stays open during the AI call, or it closes first. */
export function PlanSplit({ result }: { result: SearchResult }) {
  const win = result.winner?.plan.id;
  const groups = [
    { open: true, text: 'survive if the database connection stays open' },
    { open: false, text: 'survive if it closes before calling OpenAI' },
  ];
  return (
    <div className="split">
      {groups.map((g) => {
        const list = result.scores
          .filter((s) => s.plan.company.holdsConn === g.open)
          .sort((a, b) => Number(b.plan.id === win) - Number(a.plan.id === win));
        const alive = list.filter((x) => x.survived).length;
        const rows = Math.ceil(list.length / COLS);
        return (
          <div className={alive ? 'split__row' : 'split__row is-dead'} key={g.text}>
            <svg viewBox={[-3, -3, COLS * CELL + 4, rows * CELL + 4].join(' ')} role="img" aria-label={alive + ' of ' + list.length + ' plans ' + g.text}>
              {list.map((x, i) => (
                <rect key={x.plan.id} x={(i % COLS) * CELL} y={Math.floor(i / COLS) * CELL} width={CELL - 3} height={CELL - 3} className={x.plan.id === win ? 'win' : x.survived ? 'ok' : 'no'} />
              ))}
            </svg>
            <div><strong>{alive} <small>of {list.length}</small></strong><p>{g.text}</p></div>
          </div>
        );
      })}
    </div>
  );
}

const FROM = 8 * 60 + 30;
const TO = 13 * 60;
const W = 1200;
const H = 400;
const RIGHT = 250;
const BOTTOM = 40;
const TOP = 16;

/** Money lost over the morning, without and with the fix, on one scale. */
export function TwoEndings({ before, after }: { before: Run; after: Run }) {
  const end = (r: Run) => r.frames[TO].sumLostMoney;
  const max = Math.max(end(before), end(after), 1) * 1.08;
  const x = (m: number) => ((m - FROM) / (TO - FROM)) * (W - RIGHT);
  const y = (v: number) => TOP + (1 - v / max) * (H - BOTTOM - TOP);
  const line = (r: Run) => r.frames.slice(FROM, TO + 1).map((f, i) => (i ? 'L' : 'M') + x(FROM + i).toFixed(1) + ' ' + y(f.sumLostMoney).toFixed(1)).join('');
  const area = (r: Run) => line(r) + 'L' + x(TO) + ' ' + y(0) + 'L0 ' + y(0) + 'Z';
  const [slow, back] = before.launch.aiTrouble;
  const side = x(TO) + 20;
  return (
    <svg className="ends" viewBox={[0, 0, W, H].join(' ')} role="img" aria-label={'Money lost by 13:00: ' + usd(end(before)) + ' without the fix, ' + usd(end(after)) + ' with it'}>
      <path d={area(before)} className="a-bad" />
      <path d={area(after)} className="a-ok" />
      <line x1={x(slow)} x2={x(slow)} y1={TOP} y2={y(0)} className="when" />
      <text x={x(slow) + 10} y={TOP + 16} className="t">OpenAI slows down</text>
      <line x1={x(back)} x2={x(back)} y1={TOP} y2={y(0)} className="when" />
      <text x={x(back) - 10} y={y(end(after)) - 16} className="t" textAnchor="end">OpenAI is back</text>
      <path d={line(before)} className="l-bad" />
      <path d={line(after)} className="l-ok" />
      <line x1="0" x2={x(TO)} y1={y(0)} y2={y(0)} className="axis" />
      {[9, 10, 11, 12, 13].map((h) => <text key={h} x={x(h * 60)} y={H - 10} className="t" textAnchor={h === 13 ? 'end' : 'middle'}>{h}:00</text>)}
      <text x={side} y={y(end(before)) + 16} className="big bad">{usd(end(before))}</text>
      <text x={side} y={y(end(before)) + 46} className="cap">lost without the fix</text>
      <text x={side} y={y(end(after)) - 14} className="big">{usd(end(after))}</text>
      <text x={side} y={y(end(after)) + 16} className="cap">lost with the fix</text>
    </svg>
  );
}
