import { useEffect } from "react";
import { replayEarlyPresses } from "~/domains/platform";

/**
 * Marks the document `<html data-hydrated>` once React has hydrated the page. An effect runs only
 * after hydration commits, so every event handler is attached by then; React Router's own
 * `window.__reactRouterDataRouter` appears when hydration starts, and the app hydrates in a
 * transition that can pause. A press before this mark is held, and given back here
 * (app/domains/platform/adapters/early-presses.ts). The QA journeys wait for the mark before they act
 * on a freshly loaded page (e2e/journeys/support/app-ready.ts).
 */
export function useHydratedMark(): void {
  useEffect(() => {
    document.documentElement.dataset.hydrated = "";
    replayEarlyPresses();
  }, []);
}
