'use client';

import { useEffect } from 'react';

/**
 * Registers the PWA service worker in production and unregisters it (plus
 * clears caches) in preview/dev environments.
 *
 * This used to be an inline <script> in the root layout, which a strict
 * nonce-based CSP would block unless every page read the request nonce.
 * As a client component it ships in the application's own JS bundle, which
 * the nonce + strict-dynamic policy already trusts.
 */
export default function ServiceWorkerRegistration() {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;

    const register = () => {
      const h = window.location.hostname || '';
      const isPreview =
        h === 'localhost' ||
        h === '127.0.0.1' ||
        h.startsWith('ais-dev-') ||
        h.startsWith('ais-pre-') ||
        process.env.NODE_ENV !== 'production';

      if (isPreview) {
        navigator.serviceWorker
          .getRegistrations()
          .then((regs) => {
            regs.forEach((r) => r.unregister());
          })
          .catch(() => {});
        if ('caches' in window) {
          caches
            .keys()
            .then((keys) => keys.forEach((k) => caches.delete(k)))
            .catch(() => {});
        }
      } else {
        navigator.serviceWorker.register('/sw.js').catch(() => {});
      }
    };

    if (document.readyState === 'complete') {
      register();
    } else {
      window.addEventListener('load', register, { once: true });
      return () => window.removeEventListener('load', register);
    }
  }, []);

  return null;
}
