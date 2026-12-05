import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../shared/styles.css';
import { IssuePanelApp } from './App';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <IssuePanelApp />
    </React.StrictMode>,
  );
}
