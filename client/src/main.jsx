import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { ThemeProvider } from './components/ThemeToggle.jsx';
import './base.css';
import './nivaas.css';
import './design-system.css';

createRoot(document.getElementById('root')).render(
  <ThemeProvider>
    <React.Suspense
      fallback={
        <div className="boot" role="status">
          Loading Nivaas…
        </div>
      }
    >
      <App />
    </React.Suspense>
  </ThemeProvider>,
);

// Production only: Vite development modules must never be controlled by a worker.
if (import.meta.env.PROD && !__DEMO__ && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch((error) => {
      console.warn('Nivaas app installation is unavailable:', error.message);
    });
  });
}
