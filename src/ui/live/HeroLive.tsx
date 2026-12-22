import { useEffect, useMemo, useRef, useState } from 'react';
import type { PlanScore, Run } from '../../company/types.ts';
import { MacWindow } from '../MacWindow.tsx';
import { clamp, clock, int, stillMotion } from './canvas.ts';
import { Charts, PlanTable, Services } from '../Monitor.tsx';
import '../monitor.css';
import type { LandingData } from '../landing.data.ts';

const STEPS = ['Launch', 'It breaks', 'We test plans', 'It survives'];
const PLANS = 9; const HOLD = 2.4; const NONE: PlanScore[] = [];

/** Both days are simulated in the page's worker. The search takes too long for a landing page, so its saved result is replayed. */
function useHero() {
  const [d, set] = useState<LandingData>({});
  useEffect(() => {
    const w = new Worker(new URL('../landing.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<LandingData>) => set((x) => ({ ...x, ...e.data }));
    w.onerror = (e) => console.error('hero worker', e.message);
    return () => w.terminate();
  }, []);
  return { before: d.run, after: d.result?.after ?? undefined, scores: d.result?.scores ?? NONE, winner: d.result?.winner, result: d.result ?? null, done: !!d.result };
}

/** The hours worth watching, and how long each minute stays on screen: slow while it breaks, quick before and after. */
function script(before: Run) {
  const { launchMinute, aiTrouble } = before.launch; const from = Math.max(0, launchMinute - 30);
  const first = before.events.find((e) => e.kind !== 'back')?.minute ?? before.diedAt ?? launchMinute + 20; const died = before.diedAt ?? first;
  const to = Math.min(1439, Math.max(aiTrouble[1] + 40, died + 120));
  const at: number[] = [0]; for (let m = from; m < to; m++) at.push(at[at.length - 1] + (m >= first - 6 && m <= Math.min(died + 14, first + 40) ? 1 / 8 : 1 / 32));
  return { from, to, first, died, at, len: at[at.length - 1] };
}

/** The landing page hero: a Mac window that plays a whole day by itself (break, fix, survive), on a loop. */
export function HeroLive() {
  const d = useHero(); const { before, after, scores, winner } = d;
  const S = useMemo(() => (before ? script(before) : null), [before]);
  const [pos, setPos] = useState<{ act: 0 | 1 | 2; t: number }>({ act: 0, t: 0 }); // act 0: the bad day, 1: the plans, 2: the same day, fixed
  const still = useMemo(stillMotion, []); const box = useRef<HTMLDivElement>(null); const ready = useRef(d); ready.current = d;
  const span = useMemo(() => ({ from: S?.from ?? 510, to: S?.to ?? 780 }), [S]);
  const spent = S ? (S.to - S.from) / 32 : 1;

  useEffect(() => {
    if (!S) return;
    if (still) { setPos({ act: 0, t: S.at[clamp(S.died + 8 - S.from, 0, S.at.length - 1)] }); return; }
    let raf = 0; let last = 0; let seen = true;
    const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; }); if (box.current) io.observe(box.current);
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick); const dt = last ? Math.min(0.1, (now - last) / 1000) : 0; last = now; if (!seen) return;
      setPos((p) => {
        const t = p.t + dt; const long = [S.len + HOLD, PLANS, spent + HOLD][p.act];
        if (t < long) return { act: p.act, t };
        if (p.act === 0 && !ready.current.after) return { act: 0, t: long }; // nothing to show yet: stay on the bad day
        return { act: ((p.act + 1) % 3) as 0 | 1 | 2, t: 0 };
      });
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); io.disconnect(); };
  }, [S, still, spent]);

  let minute = 510;
  if (S) {
    if (pos.act === 0) { let i = 0; while (i < S.at.length - 1 && S.at[i + 1] <= pos.t) i++; minute = S.from + i; }
    else if (pos.act === 1) minute = S.to; else minute = Math.min(S.to, Math.floor(S.from + pos.t * 32));
  }
  const run = pos.act === 2 && after ? after : before ?? null; const plans = pos.act === 1; const fixed = pos.act === 2;
  const step = plans ? 2 : fixed ? 3 : S && minute >= S.first ? 1 : 0; const f = run?.frames[minute];
  const part = !S ? 0 : plans ? pos.t / PLANS : fixed ? pos.t / spent : step === 0 ? (minute - S.from) / (S.first - S.from) : (pos.t - S.at[S.first - S.from]) / (S.len - S.at[S.first - S.from]);
  const event = run?.events.filter((e) => e.minute <= minute).at(-1); const old = before?.frames[S?.to ?? 0].sumLostMoney ?? 0;
  /* The dots land over the act, in the order the search tried them. */
  const all = scores; const show = useMemo(() => (plans ? (still ? all : all.slice(0, Math.ceil(clamp(pos.t / (PLANS * 0.56), 0, 1) * all.length))) : []), [plans, all, Math.floor(pos.t * 12), still]); // eslint-disable-line
  const found = plans && d.done && !!winner && show.length === all.length;
  const jump = (i: number) => { if (S) setPos(i === 2 ? { act: 1, t: still ? PLANS : 0 } : i === 3 ? { act: 2, t: still ? spent : 0 } : { act: 0, t: i === 0 ? 0 : S.at[clamp((still ? S.died + 8 : S.first) - S.from, 0, S.at.length - 1)] }); };

  const seek = (m: number) => { if (S) setPos((p) => (p.act === 2 ? { act: 2, t: (m - S.from) / 32 } : { act: 0, t: S.at[clamp(m - S.from, 0, S.at.length - 1)] })); };

  return (
    <div className="lv-hero mo-room" ref={box}>
      <MacWindow title="Launch day">
        <div className="lv-show">
          <ol className="lv-steps">{STEPS.map((s, i) => <li key={s} className={i === step ? 'is-on' : i < step ? 'is-done' : ''}><button type="button" onClick={() => jump(i)} aria-current={i === step ? 'step' : undefined}><i><u style={{ transform: `scaleX(${i < step ? 1 : i === step ? clamp(part, 0, 1) : 0})` }} /></i>{s}</button></li>)}</ol>
          <div className="lv-stage">
            <div className={`lv-layer ${plans ? '' : 'is-on'}`}>{run && <Charts run={run} ghost={fixed ? before : null} span={span} minute={minute} onSeek={seek} />}</div>
            <div className={`lv-layer ${plans ? 'is-on' : ''}`}>{plans && <PlanTable scores={show} result={found ? d.result : null} />}</div>
          </div>
          <aside className="lv-side">
            {plans ? (
              <div className="lv-best">
                <span>Same day, every plan</span>
                <b>{int(show.length)}</b><span>plans tried</span><b>{int(show.reduce((n, s) => n + (s.survived ? 1 : 0), 0))}</b><span>survive</span>
                {found && <ul><li className="is-head">Best plan</li>{winner!.plan.changes.slice(0, 4).map((c) => <li key={c.label}>{c.label}</li>)}</ul>}
              </div>
            ) : (
              <>
                <div className="lv-clock"><time>{clock(minute)}</time><p className={event && event.kind !== 'back' ? `is-${event.kind}` : ''}>{!run ? 'Simulating the day' : event ? event.text : fixed ? 'Same day, with the fix' : 'Everything works'}</p></div>
                <div className="lv-money"><span>Money lost</span><b className={!fixed && f && f.sumLostMoney >= 1 ? 'is-bad' : ''}>{f ? `$${int(f.sumLostMoney)}` : '–'}</b>{fixed && old >= 1 && <em>was ${int(old)}</em>}</div>
                {run && <Services run={run} minute={minute} />}
                {run && <ul className="mo-log">{run.events.filter((e) => e.minute <= minute).slice(-3).reverse().map((e) => <li key={`${e.minute}${e.text}`} className={`is-${e.kind}`}><time>{clock(e.minute)}</time>{e.text}</li>)}</ul>}
              </>
            )}
          </aside>
        </div>
      </MacWindow>
    </div>
  );
}
