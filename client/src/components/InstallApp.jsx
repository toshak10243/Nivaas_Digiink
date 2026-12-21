import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from './ui.jsx';

// The browser can offer installation while the login screen is still open.
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstall = event;
});
window.addEventListener('appinstalled', () => {
  deferredInstall = null;
});

const installed = () =>
  window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

export default function InstallApp() {
  const [open, setOpen] = useState(false);
  const [isInstalled, setInstalled] = useState(installed);
  const [ready, setReady] = useState(Boolean(deferredInstall));
  const [busy, setBusy] = useState(false);
  const prompt = useRef(deferredInstall);
  const button = useRef(null);
  useEffect(() => {
    const media = window.matchMedia('(display-mode: standalone)');
    const capture = (event) => {
      event.preventDefault();
      prompt.current = event;
      setReady(true);
    };
    const update = () => setInstalled(installed());
    const completed = () => {
      setInstalled(true);
      prompt.current = null;
      setReady(false);
    };
    window.addEventListener('beforeinstallprompt', capture);
    window.addEventListener('appinstalled', completed);
    media.addEventListener('change', update);
    return () => {
      window.removeEventListener('beforeinstallprompt', capture);
      window.removeEventListener('appinstalled', completed);
      media.removeEventListener('change', update);
    };
  }, []);
  const close = useCallback(() => {
    setOpen(false);
    button.current?.focus();
  }, []);
  useEffect(() => {
    if (!open) return;
    const dialog = document.querySelector('.install-app-content')?.closest('[role="dialog"]');
    dialog?.querySelector('button')?.focus();
    const trap = (event) => {
      if (event.key !== 'Tab') return;
      const nodes = dialog?.querySelectorAll('button:not(:disabled), a[href]');
      if (!nodes?.length) return;
      const first = nodes[0],
        last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', trap);
    return () => document.removeEventListener('keydown', trap);
  }, [open]);
  const ua = navigator.userAgent;
  const ios = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const mac = !ios && /Macintosh|Mac OS X/.test(ua);
  const android = /Android/.test(ua);
  const steps = ios
    ? [
        'Open this workspace in Safari.',
        'Tap Share, then Add to Home Screen (under More if needed).',
        'Enable Open as Web App if shown, then tap Add.',
      ]
    : mac
      ? [
          'In Safari, open Share or File and choose Add to Dock.',
          'Confirm the name Nivaas and click Add.',
          'In Chrome or Edge, use Install Nivaas below or the browser’s install menu.',
        ]
      : android
        ? [
            'Open this workspace in Chrome.',
            'Tap Install Nivaas below, or open the browser menu and choose Install app / Add to Home screen.',
            'Confirm Install or Add to place Nivaas on your home screen.',
          ]
        : [
            'Open this workspace in Chrome or Edge.',
            'Click Install Nivaas below, or use the install icon in the address bar / browser menu.',
            'Confirm Install to open Nivaas in its own app window.',
          ];
  const install = async () => {
    const event = prompt.current;
    if (!event || busy) return;
    setBusy(true);
    prompt.current = null;
    deferredInstall = null;
    setReady(false);
    try {
      await event.prompt();
      const choice = await event.userChoice;
      if (choice.outcome === 'accepted') close();
    } catch {
      /* Browser menu instructions remain available after dismissal or rejection. */
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className="install-app-button"
        onClick={() => setOpen(true)}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          aria-hidden="true"
        >
          <path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5" />
        </svg>
        <span>{isInstalled ? 'App installed' : 'Download app'}</span>
      </button>
      {open &&
        createPortal(
          <Modal title={isInstalled ? 'Nivaas is installed' : 'Install Nivaas'} onClose={close}>
            <div className="install-app-content">
              <p>
                {isInstalled
                  ? 'You are using Nivaas as an app. Your workspace is ready.'
                  : 'Add Nivaas to your device for quick access in its own app window.'}
              </p>
              {!isInstalled && (
                <>
                  <ol>
                    {steps.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ol>
                  {ready && (
                    <button type="button" className="btn primary" disabled={busy} onClick={install}>
                      {busy ? 'Opening installer…' : 'Install Nivaas'}
                    </button>
                  )}
                  <p className="muted">
                    Installation options depend on your browser. Use your secure HTTPS workspace
                    address. An internet connection is required for CRM data.
                  </p>
                </>
              )}
            </div>
          </Modal>,
          document.body,
        )}
    </>
  );
}
