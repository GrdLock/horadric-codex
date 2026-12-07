import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';
import { beforeEach } from 'vitest';

// findBy*/waitFor give up after 1 s by default. Role queries over Fluent trees are slow in jsdom, and with every test
// file running in parallel a few of them missed that window now and then; 5 s still fails a real miss quickly
// (the per-test limit is in vite.config.ts).
configure({ asyncUtilTimeout: 5000 });

// jsdom lacks a few browser APIs that Fluent UI and the theme hook use.
if (typeof window.matchMedia !== 'function') {
  window.matchMedia = (query: string): MediaQueryList =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

// The router restores scroll position on navigation; jsdom only logs "not implemented".
window.scrollTo = () => undefined;

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// The one-time theme tip (shell/ThemeHint.tsx) would pop up over every app test; its own test turns it back on.
beforeEach(() => {
  localStorage.setItem('hc.themeHintSeen', '1');
});
