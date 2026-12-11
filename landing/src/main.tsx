import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import './sodium/styles.css';
import App from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// The browser tries to jump to the URL hash before React has rendered the
// target, so deep links like /#playground land at the top without this.
if (location.hash.length > 1) {
  const id = decodeURIComponent(location.hash.slice(1));
  let tries = 0;
  const jump = () => {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ block: 'start' });
    else if (tries++ < 60) requestAnimationFrame(jump);
  };
  requestAnimationFrame(jump);
}
