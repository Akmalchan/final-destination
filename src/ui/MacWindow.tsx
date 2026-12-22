import { useEffect, useRef, useState, type ReactNode } from 'react';
import './live/live.css';

type WinState = 'open' | 'closing' | 'closed' | 'minimizing' | 'minimized' | 'restoring';

/** A macOS-style app window with working red, yellow and green buttons. It fills its parent. */
export function MacWindow({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  const [state, setState] = useState<WinState>('open');
  const [zoomed, setZoomed] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!zoomed) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setZoomed(false); };
    addEventListener('keydown', esc); return () => removeEventListener('keydown', esc);
  }, [zoomed]);

  const go = (mid: WinState, end: WinState, ms: number) => {
    setState(mid); window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setState(end), ms);
  };

  if (state === 'closed' || state === 'minimized') {
    return <div className="lvw-dock"><button type="button" onClick={() => go('restoring', 'open', 420)}>{state === 'closed' ? `Reopen ${title}` : title}</button></div>;
  }
  return (
    <div className={`lvw is-${state} ${zoomed ? 'is-zoomed' : ''}`}>
      <div className="lvw-bar" onDoubleClick={() => setZoomed((z) => !z)}>
        <div className="lvw-lights" onDoubleClick={(e) => e.stopPropagation()}>
          <button type="button" aria-label="Close window" onClick={() => go('closing', 'closed', 320)}><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 2.5l5 5M7.5 2.5l-5 5" /></svg></button>
          <button type="button" aria-label="Minimize window" onClick={() => go('minimizing', 'minimized', 420)}><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 5h6" /></svg></button>
          <button type="button" aria-label={zoomed ? 'Exit full size' : 'Full size'} onClick={() => setZoomed((z) => !z)}><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2.6 6.9V2.6h4.3zM7.4 3.1v4.3H3.1z" /></svg></button>
        </div>
        <div className="lvw-title">{title}{subtitle && <em>{subtitle}</em>}</div>
      </div>
      <div className="lvw-body">{children}</div>
    </div>
  );
}
