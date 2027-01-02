import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App.js';
import { RehearsalRoot } from './RehearsalRoot.js';

const role = new URLSearchParams(location.search).get('role');
const Root = role === 'rehearsal' || role === 'rehearsal-output' ? RehearsalRoot : App;

const rootEl = document.getElementById('root');
if (rootEl) {
  ReactDOM.createRoot(rootEl).render(
    <React.StrictMode>
      <Root />
    </React.StrictMode>
  );
}
