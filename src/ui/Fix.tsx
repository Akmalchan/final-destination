import { useEffect, useRef, useState } from 'react';
import { diffLines, hunks, type Patch } from '../repo/patch.ts';

/** Public repos sometimes contain real keys. Never show them on screen. */
const mask = (s: string) => s.replace(/\b(sk-|sk_|ghp_|gho_|xox[a-z]-|AKIA|AIza|re_|pk_)[\w-]{10,}/g, '$1••••••••');

export function Fix({ patch, name, onClose }: { patch: Patch; name: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => { ref.current?.showModal(); }, []);
  const copy = async () => {
    try { await navigator.clipboard.writeText(patch.diff); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { download(); }
  };
  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([patch.diff], { type: 'text/x-patch' }));
    a.download = 'final-destination.patch'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <dialog ref={ref} className="c-fix" onClose={onClose} onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }} aria-label="The fix">
      <div className="c-fix-in">
        <header>
          <div>
            <h2>The fix for {name}</h2>
            <p>{patch.changes.length} {patch.changes.length === 1 ? 'file' : 'files'}. Save it in your project and run <code>git apply final-destination.patch</code></p>
          </div>
          <div className="c-row">
            <button className="c-btn c-go" onClick={download}>Download patch</button>
            <button className="c-btn" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
            <button className="c-btn" onClick={() => ref.current?.close()}>Close</button>
          </div>
        </header>
        {patch.byHand.length > 0 && <details className="c-byhand"><summary>{patch.byHand.length} {patch.byHand.length === 1 ? 'thing' : 'things'} to do by hand</summary><ul>{patch.byHand.map((b) => <li key={b}>{b}</li>)}</ul></details>}
        <div className="c-files">
          {patch.changes.map((c) => (
            <section key={c.path}>
              <h3>{c.path}{!c.before && <span> new file</span>}</h3>
              <pre>{hunks(diffLines(c.before, c.after)).map((h, i) => (
                <code key={i}>{h.lines.map((l, j) => <span key={j} className={l.op === '+' ? 'add' : l.op === '-' ? 'del' : ''}>{l.op} {mask(l.text)}{'\n'}</span>)}</code>
              ))}</pre>
            </section>
          ))}
          {!patch.changes.length && <p>Nothing in the code to change automatically.</p>}
        </div>
      </div>
    </dialog>
  );
}
