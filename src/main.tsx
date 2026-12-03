import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
// Order is load-bearing. base sets the canvas, glass supplies the dock's
// fallback layer, and the legacy sheets (components/extras/app) still describe
// the old dark stage. porcelain.css must come LAST of these so the material
// rules win the cascade at equal specificity — it was previously loaded before
// app.css, which silently meant every porcelain override lost to the old rule.
// primitives.css is imported by the primitives module and therefore lands after
// this list, which is where it belongs.
import './styles/tokens.css';
import './styles/base.css';
import './styles/glass.css';
import './styles/components.css';
import './styles/extras.css';
import './styles/app.css';
import './styles/porcelain.css';
// Premium emerald liquid-glass theme overrides load last by design.
import './styles/themes.css';
import { App } from './App';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// The service worker is production-only: in dev it would cache Vite's module
// graph and serve stale code between edits.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* offline support is a progressive enhancement */
    });
  });
}
