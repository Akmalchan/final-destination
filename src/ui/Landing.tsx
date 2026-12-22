import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { CHECK, INCIDENTS, type LandingData } from './landing.data.ts';
import { HoodMap } from './HoodMap.tsx';
import { PlanSplit, TwoEndings } from './LandingCharts.tsx';
import { CauseChain, HeatDay, HeroLive, LimitCurve } from './live/index.tsx';
import { Logo } from './parts.tsx';
import { Sun } from './Sun.tsx';
import './landing.css';

const REPO = 'https://github.com/Akmalchan/final-destination';
const APP = '#/app';
const go = (e: MouseEvent, id: string) => { e.preventDefault(); document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' }); };

function useLandingData() {
  const [data, setData] = useState<LandingData>({});
  useEffect(() => {
    const w = new Worker(new URL('./landing.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<LandingData>) => setData((d) => ({ ...d, ...e.data }));
    return () => w.terminate();
  }, []);
  return data;
}

function Section({ id, kicker, title, line, children }: { id: string; kicker: string; title: [string, string]; line?: string; children: ReactNode }) {
  return (
    <section id={id} className="l-section"><div className="l-wrap">
      <header className="l-head"><div className="l-kicker">{kicker}</div><h2>{title[0]} <span className="dim">{title[1]}</span></h2>{line && <p className="l-lede">{line}</p>}</header>
      <div className="l-body">{children}</div>
    </div></section>
  );
}
const Wait = () => <p className="l-wait" role="status">Simulating the day</p>;

export function Landing() {
  const { run, chain, limit, result } = useLandingData();
  const after = result?.after;
  return (
    <div className="landing">
      <nav className="l-nav"><div className="l-wrap l-nav__in">
        <a href="#/" className="l-nav__brand" aria-label="Final Destination, home" onClick={(e) => { e.preventDefault(); scrollTo({ top: 0, behavior: 'smooth' }); }}><Logo /></a>
        <div className="l-nav__cta"><a className="l-link" href={REPO} target="_blank" rel="noreferrer">GitHub</a><a className="l-btn l-btn--sm" href={APP}>Run your launch day</a></div>
      </div></nav>

      <header className="l-hero"><Sun /><div className="l-wrap">
        <div className="l-hero__title">
        <h1 className="mark">Final Destination</h1>
        <p className="l-hero__tag">Live your launch day before it happens.</p>
        <div className="l-ctas">
          <a className="l-btn" href={APP}>Run your launch day<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4" /></svg></a>
          <a className="l-btn l-btn--ghost" href="#watch" onClick={(e) => go(e, 'watch')}>How it works</a>
        </div>
        </div>
        <div id="watch" className="l-hero__live"><HeroLive /></div>
      </div></header>

      <Section id="problem" kicker="01 · The problem" title={['Launch days', 'kill companies.']} line="One service gets slow, and everything that waits for it stops too.">
        <div className="incidents">{INCIDENTS.map((x) => (
          <a className="incident" key={x.who} href={x.src} target="_blank" rel="noreferrer">
            <div className="incident__top"><b>{x.who}</b><span>{x.when}</span></div>
            <strong>{x.stat}</strong><p>{x.line}</p><span className="incident__src">Source ↗</span>
          </a>
        ))}</div>
      </Section>

      <Section id="cause" kicker="02 · How it breaks" title={['One slow part', 'takes down the rest.']} line="Chats wait for OpenAI and keep the database busy. Soon nobody else gets in.">
        {run && chain ? <div className="l-stack"><CauseChain run={run} chain={chain} /><HeatDay run={run} /></div> : <Wait />}
      </Section>

      <Section id="limit" kicker="03 · Your limit" title={['Know', 'your limit.']} line="How many visitors our demo app survives if OpenAI gets slow that day.">
        {run && limit ? <LimitCurve limit={limit} now={run.launch.visitors} /> : <Wait />}
      </Section>

      <Section id="plans" kicker="04 · The search" title={['1,008 plans.', 'One winner.']} line="We replay the same day with every plan. One square is one plan, and the bright white one wins.">
        {result ? <PlanSplit result={result} /> : <Wait />}
      </Section>

      <Section id="ending" kicker="05 · The fix" title={['Same day.', 'Different ending.']} line="Same people, same slow OpenAI. We only close the database connection before calling it.">
        {result && after ? <TwoEndings before={result.before} after={after} /> : <Wait />}
      </Section>

      <Section id="hood" kicker="06 · Under the hood" title={['No guessing.', 'We play the whole day.']} line="It all runs in your browser. No AI picks the winner, the simulation does.">
        {run && limit && result?.winner ? <HoodMap run={run} limit={limit} result={result} /> : <Wait />}
      </Section>

      <Section id="check" kicker="07 · Results" title={['Checked against', 'a real app.']} line="One run each, with our first three-minute simulator. The full-day engine is newer.">
        <Check />
      </Section>

      <section className="l-final"><div className="l-wrap">
        <h2>Break it before launch day does.</h2>
        <div className="l-ctas"><a className="l-btn" href={APP}>Run your launch day</a><a className="l-btn l-btn--ghost" href={REPO} target="_blank" rel="noreferrer">GitHub</a></div>
      </div></section>
      <footer className="l-foot"><div className="l-wrap">Not connected to the film or to OpenAI.</div></footer>
    </div>
  );
}

/** Expected next to measured, before and after the fix. */
const Check = () => (
  <div className="bc">{CHECK.map((c) => (
    <figure key={c.title} className="bc__panel">
      <figcaption>{c.title}</figcaption>
      {c.rows.map((r) => (
        <div key={r.label} className={`bc__row ${r.fixed ? 'is-fixed' : ''} ${r.real ? 'is-real' : ''}`}>
          <span>{r.label}</span><b>{r.text}</b><div><i style={{ width: `${r.share}%` }} /></div>
        </div>
      ))}
    </figure>
  ))}</div>
);
