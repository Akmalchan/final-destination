import { NODE_NAME, type Run } from '../../company/types.ts';
import { clock } from './canvas.ts';

export function CauseChain({ run, chain }: { run: Run; chain: number[] }) {
  return (
    <ol className="lv-chain">
      {chain.map((i, n) => { const e = run.events[i]; return e && (
        <li key={i} className={`is-${e.kind}`} style={{ animationDelay: `${n * 260}ms` }}>
          <time>{clock(e.minute)}</time><b>{NODE_NAME[e.node]}</b><p>{e.text}</p>
        </li>
      ); })}
    </ol>
  );
}
