import '@testing-library/jest-dom/vitest';
import { act } from 'react';

// These are jsdom-only shims: node-environment suites (server/protocol/room/sync)
// share this setup file and must not touch `window`.
if (typeof window !== 'undefined') {
  // React 19 tells us when it is safe to wrap external updates.
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { __act: (fn: () => void) => void }).__act = (fn) => {
    act(fn);
  };
}
