import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Control } from './ui/Control.tsx';
import { Landing } from './ui/Landing.tsx';
import './ui/style.css';

/** The whole address, so another report link opens a fresh screen. */
const route = () => (location.hash.startsWith('#/app') ? location.hash : 'home');
function Root() {
  const [page, setPage] = useState(route);
  useEffect(() => {
    const on = () => { if (location.hash.startsWith('#/') || !location.hash) { setPage(route()); scrollTo(0, 0); } };
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return page === 'home' ? <Landing /> : <Control key={page} />;
}
createRoot(document.getElementById('root')!).render(<Root />);
