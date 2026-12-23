import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './base.css';
import { App } from './App.js';
import './app.css';
import { printPageError, watchUncaughtErrors } from './page-errors.js';
import { applyStoredLook } from './shared/theme.js';

const root = document.getElementById('root');
if (!root) throw new Error('index.html has no #root element');

watchUncaughtErrors();
applyStoredLook();

// An error React catches, or gives up on, does not reach the window's own error event.
createRoot(root, { onUncaughtError: printPageError, onCaughtError: printPageError }).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
