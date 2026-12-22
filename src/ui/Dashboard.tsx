import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { DEMO } from '../repo/demo.ts';
import { fetchRepo } from '../repo/github.ts';
import { makePatch } from '../repo/patch.ts';
import { read, type Reading } from '../repo/reader.ts';
import { Sim, simulate } from '../sim/engine.ts';
import { solve } from '../sim/solve.ts';
import { candidates, type Solution, type Timeline } from '../sim/solver.ts';
import { WORLD, poolSize, type Settings, type World } from '../sim/types.ts';
import { Fix } from './Fix.tsx';
import { dayChart, peak, type DayView } from './day.ts';
import { Futures, Logo } from './parts.tsx';
import { EMPTY, Player, type Frame } from './player.ts';
import { beatText, evidence, fixes, n, pct } from './words.ts';

type Step = 'ready' | 'dying' | 'dead' | 'solving' | 'solved' | 'again' | 'survived' | 'unsolved';
const demo = read(DEMO.name, DEMO.files);

export function Dashboard() {
  const [repo, setRepo] = useState<Reading>(demo);
  const [s, setS] = useState<Settings>(demo.settings);
  const [w, setW] = useState<World>(WORLD);
  const [step, setStep] = useState<Step>('ready');
  const [f, setF] = useState<Frame>(EMPTY);
  const [tried, setTried] = useState<Timeline[]>([]);
  const [sol, setSol] = useState<Solution | null>(null);
  const [showFix, setShowFix] = useState(false);
  const [url, setUrl] = useState('');
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(false);
  const stage = useRef<HTMLCanvasElement>(null);
  const view = useRef<DayView>({ max: 100, before: null });
  const player = useRef<Player | null>(null);

  const first = useMemo(() => simulate(s, w), [s, w]);
  const total = useMemo(() => candidates(s).length, [s]);
  const fixed = sol?.best.s ?? null;
  const after = useMemo(() => (fixed ? simulate(fixed, w) : null), [fixed, w]);
  const patch = useMemo(() => (fixed ? makePatch(repo.files, repo.settings, { ...fixed, instances: repo.settings.instances }) : null), [fixed, repo]);
  const code = useMemo(() => evidence(repo, w), [repo, w]);
  const shown = (step === 'solved' || step === 'again' || step === 'survived') && fixed ? fixed : s;
  const name = repo === demo ? 'PocketChef' : repo.name.split('/').pop()!;

  const secondsOf = (x: Settings) => { const sim = new Sim(x, w, 7); sim.runUntil(w.end); return sim.seconds; };
  // eslint-disable-next-line
  const before = useMemo(() => secondsOf(s), [s, w]);
  // eslint-disable-next-line
  const max = useMemo(() => (fixed ? peak(before, secondsOf(fixed)) : peak(before)), [before, fixed]);
  view.current = { max, before: step === 'again' || step === 'survived' ? (fixed ? before : null) : null };

  useEffect(() => {
    const p = new Player(stage.current!, s, w, setF, dayChart(() => view.current));
    player.current = p;
    return () => p.stop();
    // The player lives as long as the page; settings reach it through reset().
    // eslint-disable-next-line
  }, []);

  const restart = useCallback((ns: Settings, nw: World) => {
    setS(ns); setW(nw); setStep('ready'); setSol(null); setTried([]); player.current?.reset(ns, nw);
  }, []);

  useEffect(() => {
    if (step === 'dying' && f.diedAt !== null && f.t > f.diedAt + 1.6) setStep('dead');
    if (step === 'dying' && f.done && f.done.diedAt === null) setStep(f.done.survived ? 'survived' : 'dead');
    if (step === 'again' && f.done) setStep('survived');
  }, [f, step]);

  const act = useCallback(async () => {
    if (step === 'ready') { setNote(''); player.current?.reset(s, w); player.current?.play(); setStep('dying'); return; }
    if (step === 'dead') {
      setStep('solving'); setTried([]);
      const shownFrom = performance.now(); let buf: Timeline[] = [];
      const flush = setInterval(() => { if (buf.length) { const b = buf; buf = []; setTried((t) => [...t, ...b]); } }, 60);
      try {
        const r = await solve(s, w, (t) => { buf.push(...t); });
        // Leave the last frame of the search up long enough to see it.
        await new Promise((ok) => setTimeout(ok, Math.max(0, 1500 - (performance.now() - shownFrom))));
        setSol(r); setStep(r ? 'solved' : 'unsolved');
      } catch { setNote('The search stopped with an error. Reload the page and try again.'); setStep('dead'); }
      finally { clearInterval(flush); if (buf.length) { const b = buf; setTried((t) => [...t, ...b]); } }
      return;
    }
    if (step === 'solved' && fixed) { player.current?.reset(fixed, w); player.current?.play(); setStep('again'); return; }
    if (step === 'survived' && patch) { setShowFix(true); return; }
    if (step === 'survived' || step === 'unsolved') restart(s, w);
  }, [step, s, w, fixed, patch, restart]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || showFix || /INPUT|BUTTON|SUMMARY|SELECT|A/.test((e.target as HTMLElement).tagName.replace('MAIN', ''))) return;
      e.preventDefault(); void act();
    };
    addEventListener('keydown', key); return () => removeEventListener('keydown', key);
  }, [act, showFix]);

  const load = async (e: FormEvent) => {
    e.preventDefault(); if (!url.trim()) return;
    setLoading(true); setNote('');
    try {
      const got = await fetchRepo(url); const r = read(got.name, got.files);
      if (!r.usesAi) { setNote(`We found no AI calls in ${got.name}, so an OpenAI launch won’t crash it.`); return; }
      setRepo(r); restart(r.settings, w);
    } catch (err) { setNote(err instanceof Error ? err.message : 'Couldn’t read that repo.'); }
    finally { setLoading(false); }
  };

  const busy = step === 'dying' || step === 'solving' || step === 'again';
  const died = first.diedAt !== null; const since = died ? Math.round(first.diedAt! - w.launchAt) : 0;
  const button = { ready: 'Run launch day', dying: 'Running…', dead: 'Find a fix', solving: 'Searching…', solved: 'Run it again', again: 'Running…', survived: patch ? 'Get the code' : 'Start over', unsolved: 'Start over' }[step];
  const lived = tried.filter((t) => t.survived).length; const pool = poolSize(shown);
  const health = Math.round(100 * (f.sec?.health ?? 1)); const down = f.dead;
  const status = down ? `Down after ${since} s` : step === 'survived' ? 'Survived' : f.launching ? 'OpenAI launch' : 'Healthy';
  const editW = (p: Partial<World>) => restart(s, { ...w, ...p });

  return (
    <div className="dash">
      <header className="topbar">
        <a href="#/" aria-label="Back to the home page"><Logo /></a>
        <strong className="app">{name}</strong>
        <span className={`status${down ? ' bad' : f.launching && step !== 'survived' ? ' warn' : ''}`}>{status}</span>
        <form onSubmit={load}>
          <label htmlFor="repo" className="sr">GitHub repo</label>
          <input id="repo" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="github.com/you/your-app" autoComplete="off" spellCheck={false} />
          <button className="btn" disabled={loading || busy}>{loading ? 'Reading…' : 'Load repo'}</button>
        </form>
      </header>

      <main>
        <dl className="kpis">
          <div className={health < 50 ? 'bad' : ''}><dt>Pages loading</dt><dd>{health}%</dd></div>
          <div className={f.failed > 50 ? 'bad' : ''}><dt>Failed requests</dt><dd>{n(f.failed)}</dd></div>
          <div className={f.busy >= pool ? 'bad' : ''}><dt>Database seats</dt><dd>{f.busy}<small> / {pool}</small></dd></div>
          <div className={f.waiting > 6 ? 'bad' : ''}><dt>Waiting in line</dt><dd>{n(f.waiting)}</dd></div>
        </dl>
        <section className="chart">
          <header><h2>Requests per second</h2><ul className="key"><li className="k-ok">Answered</li>{shown.fallback && <li className="k-soft">Asked to retry later</li>}<li className="k-bad">Failed</li></ul></header>
          <div><canvas ref={stage} role="img" aria-label="Requests per second on launch day, answered and failed" /></div>
        </section>
      </main>

      <aside className="panel">
        <div className="scroll">
          {note && <p className="note" role="status">{note}</p>}
          {step === 'ready' && <>
            <h2>Launch day</h2>
            <dl className="rows"><div><dt>Visitors</dt><dd>{w.trafficX}×</dd></div><div><dt>OpenAI answers in</dt><dd>{(w.aiMs * w.slowX) / 1000} s</dd></div><div><dt>AI calls rejected</dt><dd>{Math.round(w.rejectShare * 100)}%</dd></div><div><dt>Servers</dt><dd>{s.instances}</dd></div></dl>
            <details><summary>Adjust</summary>
              <Knob label="Visitors" unit="×" v={w.trafficX} min={1} max={10} on={(v) => editW({ trafficX: v })} />
              <Knob label="OpenAI slowdown" unit="×" v={w.slowX} min={1} max={20} on={(v) => editW({ slowX: v })} />
              <Knob label="AI calls rejected" unit="%" v={Math.round(w.rejectShare * 100)} min={0} max={90} on={(v) => editW({ rejectShare: v / 100 })} />
              <Knob label="Servers" unit="" v={s.instances} min={1} max={16} on={(v) => restart({ ...s, instances: v }, w)} />
            </details>
          </>}
          {(step === 'dying' || step === 'again') && <>
            <h2>Database seats</h2>
            <Seats pool={pool} busy={f.busy} held={f.heldByAi} leaked={f.leaked} />
            <ul className="key"><li className="k-chat">Waiting for OpenAI</li><li className="k-login">Logging in</li></ul>
          </>}
          {step === 'dead' && <>
            <h2>{died ? 'Cause' : 'What went wrong'}</h2>
            {code && s.holdsConn ? <><p>Chats hold every database seat while they wait for OpenAI.</p><div className="code"><header>{code.path}</header>{code.lines.map((l) => <div key={l.line}><i>{l.line}</i><code>{l.text}</code></div>)}</div></>
              : <ul className="ticks x">{first.beats.filter((b) => b.beat !== 'launchOver' && b.beat !== 'launch').slice(0, 4).map((b) => <li key={b.beat}>{beatText(b.beat, s, w)}</li>)}</ul>}
          </>}
          {(step === 'solving' || step === 'solved' || step === 'unsolved') && <>
            <h2>{step === 'solving' ? 'Trying fixes' : step === 'solved' ? 'Fix found' : 'No fix survives'}</h2>
            <Futures total={total} list={tried} best={sol?.best.i ?? null} />
            <ul className="key"><li className="k-ok">{n(lived)} survive</li><li className="k-bad">{n(tried.length - lived)} fail</li></ul>
          </>}
          {step === 'solved' && sol && <ul className="ticks">{fixes(s, sol.best.s).map((x) => <li key={x}>{x}</li>)}</ul>}
          {step === 'survived' && (fixed && after ? <>
            <h2>Result</h2>
            <table><thead><tr><th /><th>Before</th><th>After</th></tr></thead><tbody>
              <tr><th>Pages loaded</th><td>{pct(first.pageOk, first.pageTotal)}</td><td>{pct(after.pageOk, after.pageTotal)}</td></tr>
              <tr><th>Failed requests</th><td>{n(first.failed)}</td><td>{n(after.failed)}</td></tr>
              <tr><th>AI answers</th><td>{pct(first.chatOk, first.chatTotal)}</td><td>{pct(after.chatOk, after.chatTotal)}</td></tr>
              <tr><th>Servers</th><td>{s.instances}</td><td>{fixed.instances}</td></tr>
            </tbody></table>
          </> : <><h2>Already safe</h2><p>This app gets through this launch day.</p></>)}
        </div>
        <div className="dock">
          <button className="btn go" onClick={() => void act()} disabled={busy}>{button}</button>
          {step !== 'ready' && !busy && <button className="btn plain" onClick={() => restart(s, w)}>Start over</button>}
        </div>
      </aside>
      {showFix && patch && <Fix patch={patch} name={name} onClose={() => setShowFix(false)} />}
    </div>
  );
}

function Seats({ pool, busy, held, leaked }: { pool: number; busy: number; held: number; leaked: number }) {
  const total = Math.min(pool, 60); const k = total / pool;
  return <div className={`seats${busy >= pool ? ' full' : ''}`} aria-hidden="true">{Array.from({ length: total }, (_, i) => <i key={i} className={i < (leaked + held) * k ? 'chat' : i < busy * k ? 'login' : ''} />)}</div>;
}

function Knob({ label, unit, v, min, max, on }: { label: string; unit: string; v: number; min: number; max: number; on: (v: number) => void }) {
  return <label className="knob"><span>{label}</span><b>{v}{unit}</b><input type="range" min={min} max={max} value={v} onChange={(e) => on(Number(e.target.value))} /></label>;
}
