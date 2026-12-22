import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type PointerEvent, type ReactNode } from 'react';
import { readReport } from '../company/report.ts';
import { SCENARIOS, toCompany, type Company, type Diagnosis, type Launch, type Limit, type PlanScore, type Run, type ScenarioId, type SearchResult } from '../company/types.ts';
import { DEMO } from '../repo/demo.ts';
import { fetchRepo } from '../repo/github.ts';
import { makePatch, type Patch } from '../repo/patch.ts';
import { read, type Reading } from '../repo/reader.ts';
import { WORLD, type Settings } from '../sim/types.ts';
import { Fix } from './Fix.tsx';
import type { Job, Reply } from './control.worker.ts';
import { CauseChain, DayChart, Finalists, HeatDay, LimitCurve, LiveMap, PlanCloud, useReplay } from './live/index.tsx';
import { evidence } from './words.ts';
import './control.css';

type Stage = 'setup' | 'live' | 'broke' | 'search' | 'fix' | 'again' | 'after';
const STEPS = ['Setup', 'Launch day', 'What broke', 'The fix'];
const AT: Record<Stage, number> = { setup: 0, live: 1, broke: 2, search: 3, fix: 3, again: 3, after: 3 };

const demo = read(DEMO.name, DEMO.files);
const PR = 'Pull request';
const n = (x: number) => Math.round(x).toLocaleString('en-US');
const usd = (x: number) => (Math.abs(x) >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : `$${n(x)}`);
const clock = (m: number) => { const t = Math.max(0, Math.min(1439, Math.floor(m))); return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

/** The settings patch.ts can write into code. Servers are not in the code. */
const CODE_KEYS = ['poolMax', 'poolWaitMs', 'holdsConn', 'leaksOnError', 'sdkRetries', 'appRetries', 'timeoutMs', 'aiCap', 'breaker', 'fallback'] as const satisfies readonly (keyof Settings)[];
function patchFor(repo: Reading, plan: Company): Patch | null {
  try {
    const to = { ...repo.settings, ...Object.fromEntries(CODE_KEYS.map((k) => [k, plan[k]])) } as Settings;
    const p = makePatch(repo.files, repo.settings, to);
    return p.changes.length ? p : null;
  } catch { return null; }
}

/** Runs one job in its own worker. New inputs kill the old worker, so stale answers cannot arrive. */
function useJob(kind: Job['kind'], company: Company, launch: Launch, on: boolean, onReply: (r: Reply) => void) {
  const cb = useRef(onReply); cb.current = onReply;
  useEffect(() => {
    if (!on) return;
    let worker: Worker | null = null; let live = true;
    const say = (r: Reply) => { if (live) cb.current(r); };
    const t = setTimeout(() => {
      worker = new Worker(new URL('./control.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (e: MessageEvent<Reply>) => say(e.data);
      worker.onerror = (e) => say({ kind: 'error', message: e.message || 'The worker stopped.' });
      worker.postMessage({ kind, company, launch } satisfies Job);
    }, kind === 'day' ? 80 : 0);
    return () => { live = false; clearTimeout(t); worker?.terminate(); };
  }, [kind, company, launch, on]);
}

/** The hours worth watching, at a speed that shows the break after about 6 s and ends after about 15 s. */
function windowOf(run: Run) {
  const post = run.launch.launchMinute;
  const broke = run.diedAt ?? run.events.find((e) => e.kind === 'down')?.minute ?? post + 90;
  const from = clamp(Math.min(post - 10, broke - 25), 0, 1380);
  const lead = Math.max(20, broke - from);
  const to = clamp(Math.round(from + lead * 2.6), from + 40, 1439);
  return { from, to, secondsPerDay: (15 * 1440) / (to - from) };
}

/** Moves the trouble windows together with the launch post. */
function shiftDay(l: Launch, minute: number): Launch {
  const d = minute - l.launchMinute;
  const move = ([a, b]: [number, number]): [number, number] => (a === b ? [a, b] : [clamp(a + d, 0, 1440), clamp(b + d, 0, 1440)]);
  return { ...l, launchMinute: minute, aiTrouble: move(l.aiTrouble), payTrouble: move(l.payTrouble) };
}

export function Control() {
  // A link from the bot brings the numbers of one pull request, and starts with its launch day.
  const [report] = useState(() => readReport(location.hash));
  const [repo, setRepo] = useState<Reading>(() => (report ? { ...demo, name: PR, files: [], settings: report.company, found: {} as Reading['found'], usesAi: report.launch.chatsPerUser > 0 } : demo));
  const [company, setCompany] = useState<Company>(() => report?.company ?? toCompany(demo.settings));
  const [launch, setLaunch] = useState<Launch>(report?.launch ?? SCENARIOS.everything.launch);
  const [typed, setTyped] = useState<ReadonlySet<string>>(new Set());
  const [stage, setStage] = useState<Stage>(report ? 'live' : 'setup');
  const [url, setUrl] = useState('');
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const [loading, setLoading] = useState(false);
  const [showFix, setShowFix] = useState(false);

  const [day, setDay] = useState<{ run: Run; diagnosis: Diagnosis } | null>(null);
  const [limit, setLimit] = useState<Limit | null>(null);
  const [limitError, setLimitError] = useState(false);
  const [scores, setScores] = useState<{ list: PlanScore[]; total: number }>({ list: [], total: 0 });
  const [result, setResult] = useState<SearchResult | null>(null);
  const [error, setError] = useState<{ where: 'day' | 'search'; message: string } | null>(null);
  const [wantSearch, setWantSearch] = useState(false);
  const [shown, setShown] = useState(0);

  // Any new input throws away every answer that came from the old ones.
  const forget = useCallback(() => {
    setDay(null); setLimit(null); setLimitError(false); setScores({ list: [], total: 0 }); setResult(null); setError(null); setWantSearch(false); setShown(0);
  }, []);
  const editCompany = (p: Partial<Company>) => { forget(); setCompany((c) => ({ ...c, ...p })); setTyped((t) => new Set([...t, ...Object.keys(p)])); };
  const editLaunch = (p: Partial<Launch>, keys = Object.keys(p)) => { forget(); setLaunch((l) => ({ ...l, ...p })); setTyped((t) => new Set([...t, ...keys])); };

  useJob('day', company, launch, !day && error?.where !== 'day', (r) => {
    if (r.kind === 'day') setDay({ run: r.run, diagnosis: r.diagnosis }); else if (r.kind === 'error') setError({ where: 'day', message: r.message });
  });
  useJob('limit', company, launch, !!day && !limit && !limitError, (r) => {
    if (r.kind === 'limit') setLimit(r.limit); else if (r.kind === 'error') setLimitError(true);
  });
  useJob('search', company, launch, wantSearch && !result && error?.where !== 'search', (r) => {
    if (r.kind === 'progress') setScores({ list: r.progress.scores, total: r.progress.total });
    else if (r.kind === 'search') { setScores((s) => ({ list: r.result.scores, total: Math.max(s.total, r.result.scores.length) })); setResult(r.result); }
    else if (r.kind === 'error') setError({ where: 'search', message: r.message });
  });

  // The search may be ahead of the viewer. Show its real results at a speed people can follow.
  const all = scores.list.length;
  useEffect(() => {
    if (stage !== 'search' || error) return;
    if (result && shown >= all) { const t = setTimeout(() => setStage('fix'), 500); return () => clearTimeout(t); }
    if (shown >= all) return;
    const t = setTimeout(() => setShown((x) => Math.min(all, x + Math.max(1, Math.ceil(Math.max(all, scores.total) / 50)))), 50);
    return () => clearTimeout(t);
  }, [stage, error, result, shown, all, scores.total]);

  const winner = result?.winner ?? null; const after = result?.after ?? null;
  const before = result?.before ?? day?.run ?? null;
  const patch = useMemo(() => (winner ? patchFor(repo, winner.plan.company) : null), [winner, repo]);
  // Inputs stay as they are, so the answers we already have stay right.
  const restart = () => { setError(null); setShown(0); setNote(null); setStage('setup'); };

  // A day can be survived and still cost money, for example when only payments fail.
  const hurt = !!day && (!day.run.survived || day.run.totals.lostMoney >= 1);
  const main: { label: string; go: (() => void) | null } = (() => {
    if (error?.where === 'day') return { label: 'Try again', go: restart };
    switch (stage) {
      case 'setup': return loading ? { label: 'Reading the repo', go: null } : { label: 'Run launch day', go: () => { setNote(null); setStage('live'); } };
      case 'live': return !day ? { label: 'Building the day', go: null } : { label: hurt ? 'See what broke' : 'See the result', go: () => { setWantSearch(hurt); setStage('broke'); } };
      case 'broke': return !hurt ? { label: 'Try another day', go: restart } : { label: 'Find a fix', go: () => { setWantSearch(true); setStage('search'); } };
      case 'search': return error ? { label: 'Search again', go: () => { setScores({ list: [], total: 0 }); setShown(0); setError(null); } } : { label: all && all >= scores.total ? 'Checking the best' : 'Trying plans', go: null };
      case 'fix': return winner?.plan.changes.length && after ? { label: 'Run it again', go: () => setStage('again') } : { label: 'Change the day', go: restart };
      case 'again': return { label: 'See the difference', go: () => setStage('after') };
      case 'after': return patch ? { label: 'Get the code', go: () => setShowFix(true) } : { label: 'Try another day', go: restart };
    }
  })();
  const press = useRef(main.go); press.current = main.go;

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
      // These already do something with the space bar.
      if ((e.target as HTMLElement).closest('button, a, summary, select, input:not([type=radio]):not([inputmode])')) return;
      e.preventDefault(); press.current?.();
    };
    addEventListener('keydown', key); return () => removeEventListener('keydown', key);
  }, []);

  const takeRepo = (r: Reading) => {
    forget(); setRepo(r);
    setCompany((c) => ({ ...toCompany(r.settings), instances: c.instances, maxInstances: c.maxInstances, autoscale: c.autoscale, supportStaff: c.supportStaff, dbMax: c.dbMax }));
    setTyped((t) => new Set([...t].filter((k) => !(CODE_KEYS as readonly string[]).includes(k))));
    setLaunch((l) => ({ ...l, chatsPerUser: !r.usesAi ? 0 : l.chatsPerUser || SCENARIOS[l.scenario].launch.chatsPerUser }));
    setNote(r.usesAi ? null : { text: 'No AI calls found in this repo. AI chats are set to 0.', bad: false });
  };
  const load = async (e: FormEvent) => {
    e.preventDefault(); if (!url.trim() || loading) return;
    setLoading(true); setNote(null);
    try { const got = await fetchRepo(url); takeRepo(read(got.name, got.files)); }
    catch (err) { setNote({ text: err instanceof TypeError ? 'Couldn’t reach GitHub. Check the connection.' : err instanceof Error ? err.message : 'Couldn’t read that repo.', bad: true }); }
    finally { setLoading(false); }
  };

  const pick = (id: ScenarioId) => {
    const l = SCENARIOS[id].launch; forget();
    const kept = Object.fromEntries((['signupRate', 'payRate', 'price', 'chatsPerUser', 'aiCost'] as const).filter((k) => typed.has(k)).map((k) => [k, launch[k]]));
    setLaunch(shiftDay({ ...l, ...kept, ...(repo.usesAi ? {} : { chatsPerUser: 0 }) }, typed.has('launchMinute') ? launch.launchMinute : l.launchMinute));
    setTyped((t) => new Set([...t].filter((k) => !['visitors', 'spike', 'aiMs', 'aiSlowX', 'aiRejectShare'].includes(k))));
  };

  const name = repo.name === DEMO.name ? 'PocketChef' : repo.name.split('/').pop()!;
  const dock = <div className="c-dock">
    <button type="button" className="c-btn c-go" aria-disabled={!main.go} onClick={() => main.go?.()}>{main.label}</button>
    <p>{stage === 'setup' ? 'A simulation. It does not read your live servers.' : 'Dollars come from your price and rates.'}</p>
    {stage !== 'setup' && main.go !== restart && <button type="button" className="c-link" onClick={restart}>Start over</button>}
  </div>;

  const screen = error?.where === 'day' ? <Message title="The simulation stopped" text={error.message} dock={dock} />
    : stage === 'setup' ? <Setup {...{ company, launch, typed, repo, url, setUrl, load, loading, note, pick, editCompany, editLaunch, dock, preview: day?.run ?? null }} onDemo={() => { setUrl(''); takeRepo(demo); }} />
    : !day || (stage === 'again' && !after) ? <Message title="Building the day" dock={dock} />
    : stage === 'live' ? <Live key="live" run={day.run} dock={dock} />
    : stage === 'broke' ? <Broke {...day} limit={limit} limitError={limitError} repo={repo} dock={dock} />
    : stage === 'search' && error ? <Message title="The search stopped" text={error.message} dock={dock} />
    : stage === 'search' || stage === 'fix' ? <Search scores={stage === 'fix' ? scores.list : scores.list.slice(0, shown)} total={scores.total} result={stage === 'fix' ? result : null} lost={day.run.totals.lostMoney} dock={dock} />
    : stage === 'again' ? <Live key="again" run={after!} ghost={before} dock={dock} />
    : after && before && winner ? <After before={before} after={after} winner={winner} hasPatch={!!patch} fromPr={repo.name === PR} dock={dock} /> : null;

  return (
    <div className="control">
      <header className="c-top">
        <a href="#/" className="c-brand">Final Destination</a>
        <strong>{name}</strong>
        {stage !== 'setup' && <span>{SCENARIOS[launch.scenario].name}</span>}
        <ol className="c-steps">{STEPS.map((s, i) => <li key={s} className={i < AT[stage] ? 'past' : i === AT[stage] ? 'now' : ''} aria-current={i === AT[stage] ? 'step' : undefined}>{s}</li>)}</ol>
      </header>
      {screen}
      {showFix && patch && <Fix patch={patch} name={name} onClose={() => setShowFix(false)} />}
    </div>
  );
}

function Panel({ dock, children }: { dock: ReactNode; children?: ReactNode }) {
  return <aside className="c-panel"><div className="c-scroll">{children}</div>{dock}</aside>;
}
function Message({ title, text, dock }: { title: string; text?: string; dock: ReactNode }) {
  return <><main className="c-main"><h1>{title}</h1>{text && <p className="c-soft">{text}</p>}</main><Panel dock={dock} /></>;
}
function Kpi({ label, v, bad = false, was }: { label: string; v: ReactNode; bad?: boolean; was?: ReactNode }) {
  return <div className={bad ? 'trouble' : ''}><dt>{label}</dt><dd>{v}</dd>{was !== undefined && was !== null && <dd className="was">was {was}</dd>}</div>;
}

/* ---------- 1. Setup ---------- */

const ABOUT: Record<ScenarioId, string> = { normal: 'A good day', viral: 'Far more people', 'ai-slow': 'Slow, rejected calls', 'pay-down': 'Nobody can pay', everything: 'All in one morning' };

function Setup(p: {
  company: Company; launch: Launch; typed: ReadonlySet<string>; repo: Reading; url: string; setUrl: (s: string) => void; load: (e: FormEvent) => void; loading: boolean;
  note: { text: string; bad: boolean } | null; pick: (id: ScenarioId) => void; onDemo: () => void; preview: Run | null; dock: ReactNode;
  editCompany: (c: Partial<Company>) => void; editLaunch: (l: Partial<Launch>, keys?: string[]) => void;
}) {
  const { company: c, launch: l, typed, repo, editCompany, editLaunch } = p;
  const from = (k: string) => {
    if (typed.has(k)) return 'typed in';
    const f = repo.found[k as keyof Settings];
    return !f ? 'assumed' : f.from === 'code' ? 'from the code' : f.from === 'default' ? 'default' : 'assumed';
  };
  const code = (k: keyof Company, label: string, min: number, max: number, unit = '', scale = 1) =>
    <Num label={label} v={(c[k] as number) / scale} min={min} max={max} unit={unit} tag={from(k)} on={(v) => editCompany({ [k]: Math.round(v * scale) })} />;
  const day = (k: keyof Launch, label: string, min: number, max: number, unit = '', scale = 1) =>
    <Num label={label} v={(l[k] as number) / scale} min={min} max={max} unit={unit} tag={from(k)} whole={false} on={(v) => editLaunch({ [k]: v * scale })} />;
  return <>
    <main className="c-main">
      <div className="c-pick" role="radiogroup" aria-label="Launch day">
        {(Object.keys(SCENARIOS) as ScenarioId[]).map((id) => (
          <label key={id} className={l.scenario === id ? 'on' : ''}>
            <input type="radio" name="scenario" checked={l.scenario === id} onChange={() => p.pick(id)} />
            <b>{SCENARIOS[id].name}</b><span>{ABOUT[id]}</span>
          </label>
        ))}
      </div>
      <div className="c-kpis c-ask">
        <Num label="People expected" v={l.visitors} min={100} max={2_000_000} on={(visitors) => editLaunch({ visitors })} />
        <Num label="Price" pre="$" v={l.price} min={0} max={100_000} whole={false} on={(price) => editLaunch({ price })} />
        <Num label="Servers" v={c.instances} min={1} max={200} on={(instances) => editCompany(instances > c.maxInstances ? { instances, maxInstances: instances } : { instances })} />
      </div>
      <section className="c-fill c-preview">{p.preview && <DayChart run={p.preview} minute={1439} series="online" title="People online that day" height={440} />}</section>
    </main>
    <Panel dock={p.dock}>
      <form onSubmit={p.load} className="c-repo">
        <label htmlFor="c-repo">GitHub repo</label>
        <div><input id="c-repo" value={p.url} onChange={(e) => p.setUrl(e.target.value)} placeholder="github.com/you/app" autoComplete="off" spellCheck={false} />
          <button className="c-btn" aria-disabled={p.loading}>{p.loading ? 'Reading' : 'Read'}</button></div>
        <p className={p.note?.bad ? 'trouble' : ''} role="status">{p.note?.text ?? (repo.name === DEMO.name ? 'Using PocketChef, our demo app.' : repo.name === PR ? 'Settings from a pull request.' : `${repo.files.length} files read.`)}{repo.name !== DEMO.name && <button type="button" className="c-link" onClick={p.onDemo}>Use the demo app</button>}</p>
      </form>
      <details className="c-assume">
        <summary>Assumptions</summary>
        {day('signupRate', 'Sign up', 0, 100, '%', 0.01)}
        {day('payRate', 'Of those, pay', 0, 100, '%', 0.01)}
        {day('spike', 'Peak over average', 1, 60, '×')}
        <Num label="Post goes out" v={l.launchMinute / 60} min={0} max={22} unit="h" tag={from('launchMinute')} on={(h) => editLaunch(shiftDay(l, h * 60), ['launchMinute'])} />
        {day('chatsPerUser', 'AI chats a person', 0, 100)}
        {day('aiCost', 'Cost of an AI call', 0, 10, '$')}
        {day('aiMs', 'AI answers in', 0.1, 120, 's', 1000)}
        {day('aiSlowX', 'AI slows down', 1, 50, '×')}
        {day('aiRejectShare', 'AI calls rejected', 0, 100, '%', 0.01)}
        {code('poolMax', 'Connections a server', 1, 500)}
        {code('dbMax', 'Database connections', 5, 5000)}
        <label className="c-num"><span>Held during AI calls<em>{from('holdsConn')}</em></span><select value={c.holdsConn ? 'yes' : 'no'} onChange={(e) => editCompany({ holdsConn: e.target.value === 'yes' })}><option value="yes">Yes</option><option value="no">No</option></select></label>
        {code('timeoutMs', 'AI time limit', 1, 3600, 's', 1000)}
        {code('sdkRetries', 'AI library retries', 0, 20)}
        {code('appRetries', 'App retries', 0, 20)}
        <Num label="Most servers" v={c.maxInstances} min={c.instances} max={1000} tag={from('maxInstances')} on={(maxInstances) => editCompany({ maxInstances })} />
        {code('supportStaff', 'Support people', 0, 500)}
      </details>
    </Panel>
  </>;
}

function Num({ label, v, on, min, max, unit, pre, tag, whole = true }: { label: string; v: number; on: (v: number) => void; min: number; max: number; unit?: string; pre?: string; tag?: string; whole?: boolean }) {
  const [text, setText] = useState<string | null>(null);
  const change = (t: string) => {
    setText(t); const x = Number(t.replace(/[,\s$]/g, ''));
    if (!t.trim() || !Number.isFinite(x)) return;
    const ok = clamp(whole ? Math.round(x) : x, min, max); if (ok !== v) on(ok);
  };
  return <label className="c-num"><span>{label}{tag && <em>{tag}</em>}</span>
    <div>{pre && <i>{pre}</i>}<input inputMode="decimal" value={text ?? v.toLocaleString('en-US', { maximumFractionDigits: 3 })} onChange={(e) => change(e.target.value)} onBlur={() => setText(null)} autoComplete="off" />{unit && <i>{unit}</i>}</div></label>;
}

/* ---------- 2. Launch day, and the same day again with the winner ---------- */

function Live({ run, ghost = null, dock }: { run: Run; ghost?: Run | null; dock: ReactNode }) {
  const win = useMemo(() => windowOf(ghost ?? run), [run, ghost]);
  const { minute: at, playing, done, play, pause, seek } = useReplay(run, win);
  // The replay keeps to the busy hours; dragging the timeline can go anywhere in the day.
  const [held, setHeld] = useState<number | null>(null); const minute = held ?? at;
  const start = useRef({ seek, play }); start.current = { seek, play };
  useEffect(() => { start.current.seek(win.from); start.current.play(); }, [win]);
  const m = clamp(Math.floor(minute), 0, 1439); const f = run.frames[m]; const old = ghost?.frames[m];
  const events = run.events.filter((e) => e.minute <= m).slice(-5);
  return <>
    <main className="c-main c-live">
      <dl className="c-kpis c-five">
        <div className="c-clock"><dt>{ghost ? 'Same day, with the fix' : 'Launch day'}</dt><dd>{clock(m)}</dd></div>
        <Kpi label="Online now" v={n(f.online)} was={old && n(old.online)} />
        <Kpi label="Pages loading" v={`${Math.round(f.pagesOk * 100)}%`} bad={f.pagesOk < 0.5} was={old && `${Math.round(old.pagesOk * 100)}%`} />
        <Kpi label="Failed requests" v={n(f.sumFailed)} bad={!ghost && f.sumFailed > 100} was={old && n(old.sumFailed)} />
        <Kpi label="Money lost" v={usd(f.sumLostMoney)} bad={!ghost && f.sumLostMoney >= 1} was={old && usd(old.sumLostMoney)} />
      </dl>
      <section className="c-fill c-map"><LiveMap run={run} minute={minute} playing={playing} /></section>
      <Scrub run={run} minute={minute} onSeek={(x) => { pause(); setHeld(x); }} />
    </main>
    <Panel dock={dock}>
      <DayChart run={run} minute={minute} series="pagesOk" title="Pages loading" ghost={ghost} height={120} />
      <DayChart run={run} minute={minute} series="sumLostMoney" title="Money lost" ghost={ghost} height={120} />
      <div className="c-row2"><h2>Events</h2><button type="button" className="c-link" onClick={() => { if (playing) pause(); else { seek(held === null ? (done ? win.from : at) : held >= win.to ? win.from : held); setHeld(null); play(); } }}>{playing ? 'Pause' : done && held === null ? 'Replay' : 'Play'}</button></div>
      <Events list={events.length ? events : [{ minute: m, kind: 'back', text: 'All good' }]} />
    </Panel>
  </>;
}

function Events({ list }: { list: { minute: number; kind: string; text: string }[] }) {
  return <ol className="c-events">{list.map((e, i) => <li key={`${e.minute}-${e.text}-${i}`} className={e.kind}><time>{clock(e.minute)}</time><span>{e.text}</span></li>)}</ol>;
}

function Scrub({ run, minute, onSeek }: { run: Run; minute: number; onSeek: (m: number) => void }) {
  const at = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect(); const names = 88; // HeatDay keeps this much room for the row names
    onSeek(Math.round(clamp((e.clientX - r.left - names) / Math.max(1, r.width - names - 1), 0, 1) * 1439));
  };
  return <div className="c-heat" onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); at(e); }} onPointerMove={(e) => { if (e.buttons & 1) at(e); }}><HeatDay run={run} minute={minute} /></div>;
}

/* ---------- 3. What broke ---------- */

const LIMIT_TOP = 2_000_000; // findLimit looks no further than this
function Broke({ run, diagnosis, limit, limitError, repo, dock }: { run: Run; diagnosis: Diagnosis; limit: Limit | null; limitError: boolean; repo: Reading; dock: ReactNode }) {
  const t = run.totals;
  const code = useMemo(() => { try { return run.company.holdsConn && !run.survived ? evidence(repo, WORLD) : null; } catch { return null; } }, [repo, run]);
  return <>
    <main className="c-main c-broke">
      <h1>{diagnosis.headline}</h1>
      <dl className="c-kpis c-three">
        <Kpi label="Money lost" v={usd(t.lostMoney)} bad={t.lostMoney >= 1} />
        <Kpi label="Signups lost" v={n(t.lostSignups)} bad={t.lostSignups >= 1} />
        <Kpi label="Minutes down" v={n(run.downMinutes)} bad={run.downMinutes > 0} />
      </dl>
      {diagnosis.chain.length > 0 && <section className="c-cause"><CauseChain run={run} chain={diagnosis.chain} /></section>}
      <section className="c-fill">
        <h2>{limit ? (limit.visitors >= LIMIT_TOP ? 'No breaking point up to 2,000,000 visitors a day' : `You break at ${n(limit.visitors)} visitors a day`) : limitError ? 'The limit could not be worked out' : 'Finding your limit'}</h2>
        {limit && <LimitCurve limit={limit} now={run.launch.visitors} />}
      </section>
    </main>
    <Panel dock={dock}>
      {code && <><h2>In the code</h2><div className="c-code"><header>{code.path}</header>{code.lines.map((l) => <div key={l.line}><i>{l.line}</i><code>{l.text}</code></div>)}</div></>}
      <h2>That day</h2>
      {run.events.length ? <Events list={run.events.slice(0, code ? 5 : 8)} /> : <p className="c-soft">Nothing broke.</p>}
    </Panel>
  </>;
}

/* ---------- 4. The fix ---------- */

function Changes({ list }: { list: PlanScore['plan']['changes'] }) {
  return <ul className="c-changes">{list.map((c) => <li key={c.label}><span>{c.label}</span><em>{c.code ? 'In code' : 'By hand'}</em></li>)}</ul>;
}

function Search({ scores, total, result, lost, dock }: { scores: PlanScore[]; total: number; result: SearchResult | null; lost: number; dock: ReactNode }) {
  const held = scores.reduce((a, s) => a + Number(s.survived), 0); const w = result?.winner ?? null;
  const least = scores.length ? Math.min(...scores.map((s) => s.lostMoney)) : null;
  // The panel has room for two rows: the winner, and the company as it is today.
  const duel = useMemo(() => result && { ...result, finalists: w ? result.finalists.filter((f) => f.plan.id === w.plan.id || f.plan.id === 0) : result.finalists.slice(0, 3) }, [result, w]);
  return <>
    <main className="c-main">
      <dl className="c-kpis">
        <Kpi label="Plans tried" v={n(scores.length)} />
        <Kpi label="Survive" v={n(held)} />
        <Kpi label="Money lost today" v={usd(lost)} bad={lost >= 1} />
        <Kpi label={w ? 'With this plan' : 'Best so far'} v={w ? usd(w.lostMoney) : least === null ? '–' : usd(least)} />
      </dl>
      <section className="c-fill c-cloud"><PlanCloud scores={scores} total={total} winner={w ? w.plan.id : null} /></section>
    </main>
    <Panel dock={dock}>
      <h2>{!result ? 'Trying plans' : w ? (w.plan.changes.length ? 'This plan holds' : 'Nothing beats what you have') : 'No plan we tried survives'}</h2>
      {w && <Changes list={w.plan.changes} />}
      {result && !w && <p className="c-soft">Try fewer people, or more servers.</p>}
      {duel && duel.finalists.length > 0 && <Finalists result={duel} />}
    </Panel>
  </>;
}

function After({ before, after, winner, hasPatch, fromPr, dock }: { before: Run; after: Run; winner: PlanScore; hasPatch: boolean; fromPr: boolean; dock: ReactNode }) {
  const pages = (r: Run) => { const all = r.frames.reduce((a, x) => a + x.arrivals, 0); return `${Math.round((100 * r.frames.reduce((a, x) => a + x.arrivals * x.pagesOk, 0)) / Math.max(1, all))}%`; };
  return <>
    <main className="c-main">
      <h1>{after.survived ? 'Same day. Still standing.' : 'Better, but not safe yet.'}</h1>
      <dl className="c-kpis">
        <Kpi label="Money lost" v={usd(after.totals.lostMoney)} was={usd(before.totals.lostMoney)} />
        <Kpi label="Signups lost" v={n(after.totals.lostSignups)} was={n(before.totals.lostSignups)} />
        <Kpi label="Minutes down" v={n(after.downMinutes)} was={n(before.downMinutes)} />
        <Kpi label="Pages loaded" v={pages(after)} was={pages(before)} />
      </dl>
      <section className="c-fill c-pair">
        <DayChart run={after} minute={1439} series="pagesOk" title="Pages loading" ghost={before} height={215} />
        <DayChart run={after} minute={1439} series="sumLostMoney" title="Money lost" ghost={before} height={215} />
      </section>
    </main>
    <Panel dock={dock}>
      <h2>What changed</h2><Changes list={winner.plan.changes} />
      <p className="c-soft">Extra cost that day: {usd(winner.extraCost)}</p>
      {!hasPatch && <p className="c-soft">{fromPr ? 'The bot’s patch is in its comment on the pull request.' : 'None of this can be written into this repo as code. Make these changes by hand.'}</p>}
    </Panel>
  </>;
}
