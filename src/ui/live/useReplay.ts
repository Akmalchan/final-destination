import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Run } from '../../company/types.ts';

/** Replay clock: whole minutes, `secondsPerDay` real seconds for a full 1,440 minutes. Starts paused at `from`; a new run rewinds it. */
export function useReplay(run: Run | null, opts?: { secondsPerDay?: number; from?: number; to?: number }) {
  const from = opts?.from ?? 0; const to = Math.min(1439, opts?.to ?? 1439); const secs = opts?.secondsPerDay ?? 60;
  const [minute, setMinute] = useState(from);
  const [playing, setPlaying] = useState(false);
  const at = useRef(from);
  const show = useCallback((m: number) => { at.current = m; setMinute(Math.floor(m)); }, []);

  useEffect(() => { show(from); setPlaying(false); }, [run, from, to, show]);
  useEffect(() => {
    if (!playing || !run) return;
    let raf = 0; let last = 0;
    const tick = (now: number) => {
      // A hidden tab gets no frames; the cap keeps the clock from jumping when it comes back.
      const dt = last ? Math.min(0.1, (now - last) / 1000) : 0; last = now;
      const next = Math.min(to, at.current + dt * (1440 / secs)); show(next);
      if (next >= to) setPlaying(false); else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, run, secs, to, show]);

  const play = useCallback(() => { if (at.current >= to) show(from); setPlaying(true); }, [from, to, show]);
  const pause = useCallback(() => setPlaying(false), []);
  const seek = useCallback((m: number) => show(Math.max(from, Math.min(to, m))), [from, to, show]);
  return useMemo(() => ({ minute, playing, done: minute >= to, play, pause, seek }), [minute, playing, to, play, pause, seek]);
}
