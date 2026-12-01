import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import Root from './Root';
import './index.css';
import { applyTheme } from './lib/theme';
import { captureHandoffFromLocation } from './lib/handoff';

applyTheme();

// Parse and strip a Moodle handoff hash before the login gate mounts,
// and again if a hash arrives while the app is already open.
captureHandoffFromLocation();
window.addEventListener('hashchange', () => {
  captureHandoffFromLocation();
});
try {
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => applyTheme());
} catch {
  /* ignore */
}

// Old browser-only data (resal_* localStorage keys) is intentionally ignored: it is neither read
// nor deleted. All school data now lives in the protected cloud schema.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
