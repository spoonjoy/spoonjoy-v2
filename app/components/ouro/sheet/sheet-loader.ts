"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

type SheetModule = typeof import("~/components/ouro/sheet/sheet-lazy");

/** Where the sheet's code stands: not asked for, on its way, here, or its last load failed. */
let state: SheetModule | false | undefined;
let loading: Promise<SheetModule> | undefined;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

/**
 * Loads the sheet (and Base UI's drawer under it) once; a failed load is forgotten so the next call tries again.
 *
 * Internal: `Dialog`, `Popover` and apps' own lazy sheets use it. `load` is the import, which a test can stand in for.
 */
export function loadSheet(load: () => Promise<SheetModule> = () => import("~/components/ouro/sheet/sheet-lazy")): Promise<SheetModule> {
  if (loading === undefined) {
    // Stryker disable next-line ConditionalExpression: when nothing failed, clearing it changes no snapshot, so React draws nothing new.
    if (state === false) {
      state = undefined;
      notify();
    }
    loading = load().then(
      (m) => {
        state = m;
        notify();
        return m;
      },
      (error: unknown) => {
        loading = undefined;
        state = false;
        notify();
        throw error;
      },
    );
  }
  return loading;
}

/**
 * The load `loadSheet` started, while it is on its way or once it brought the code; undefined before any load and after a
 * failed one.
 *
 * Internal: a test that waits for a page to settle waits on it too, so a field has its sheet form before a press.
 */
export function sheetLoad(): Promise<SheetModule> | undefined {
  return loading;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  // Stryker disable next-line ArrowFunction: React ignores a store change for an unmounted component, so a listener left behind costs memory and nothing a test can see.
  return () => void listeners.delete(l);
};

/**
 * The sheet's module once it is here, loading it while `wanted`. Until it arrives, and after a failed load, the caller
 * keeps its wide form. `failed` says the last load failed, for a caller that draws something else then. A failed load is
 * tried again each time `isOpen` changes, so an overlay that stays on the page can still get its sheet on a later press.
 *
 * @claim "A failed load is tried again each time `isOpen` changes" registry/ouro/components/ouro/sheet/sheet.load-retry.test.tsx verify:testExists(registry/ouro/components/ouro/sheet/sheet.load-retry.test.tsx::asks for the sheet's code again when a dialog already on the page opens after a failed load)
 */
export function useLoadedSheet(wanted: boolean, isOpen?: boolean): { sheet: SheetModule | undefined; failed: boolean } {
  // Stryker disable next-line ArrowFunction: the server snapshot is read only when rendering on a server, where nothing loads.
  const current = useSyncExternalStore(subscribe, () => state, () => undefined);
  useEffect(() => {
    if (wanted) loadSheet().catch(() => {});
  }, [wanted, isOpen]);
  return { sheet: current || undefined, failed: current === false };
}

/** How long an overlay that opened wanting a sheet waits for the sheet's code before it opens in its wide form instead. */
export const sheetWaitMs = 3000;

/**
 * The form an overlay draws in, and whether it should hold its opening. A phone that opens an overlay before the sheet's
 * code is here waits for it (`waiting`) and opens as the sheet, rather than as a popover it would then have to keep.
 * The wait ends when the code fails to load or `sheetWaitMs` passes; the overlay then opens in its wide form and keeps it
 * until it closes. A caller draws itself closed while `waiting`. In the render the code arrives in after a wait,
 * `entering` is true, and the caller draws its sheet closed: the next render opens it, so the sheet slides in as it does
 * when the code was already here, rather than appearing at rest. With `typedIn`, for a field the person is typing in,
 * nothing waits and nothing is replaced: an overlay that opened before the code came keeps the wide form until it closes.
 *
 * @claim "`entering` is true, and the caller draws" registry/ouro/components/ouro/sheet/sheet.wait-enters.touch.test.tsx verify:testExists(registry/ouro/components/ouro/sheet/sheet.wait-enters.touch.test.tsx::enters for one render once the code arrives after a wait, so the caller opens its sheet in the render after)
 * @claim "so the sheet slides in as it does" registry/ouro/components/ouro/dialog/dialog.wait.touch.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.wait.touch.test.tsx::shows the trigger busy and pressed while a tap waits for the sheet's code, then opens as a sheet that slides in)
 */
export function useLatchedSheet(wanted: boolean, isOpen: boolean, typedIn = false): { sheet: SheetModule | undefined; asSheet: boolean; waiting: boolean; entering: boolean } {
  const { sheet, failed } = useLoadedSheet(wanted, isOpen);
  const [held, setHeld] = useState<boolean | null>(null);
  const heldNow = isOpen ? (held ?? (wanted && sheet === undefined)) : null;
  if (heldNow !== held) setHeld(heldNow);
  const [gaveUp, setGaveUp] = useState(false);
  if (!isOpen && gaveUp) setGaveUp(false);
  if (isOpen && failed && !gaveUp) setGaveUp(true);
  const waiting = isOpen && wanted && sheet === undefined && !failed && !gaveUp;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setGaveUp(true), sheetWaitMs);
    return () => clearTimeout(timer);
  }, [waiting]);
  // Set while waiting, and cleared a frame after the code arrives: a sheet mounted open shows at rest, with no entrance, so
  // in between the caller draws it closed, and Base UI slides it in once it opens.
  const [waited, setWaited] = useState(waiting);
  if (waiting && !waited) setWaited(true);
  const entering = waited && !waiting;
  useEffect(() => {
    // Stryker disable next-line ConditionalExpression: clearing it while nothing enters changes nothing, as a wait sets it again in its render.
    if (entering) requestAnimationFrame(() => setWaited(false));
  }, [entering]);
  if (typedIn) return { sheet, asSheet: wanted && sheet !== undefined && heldNow !== true, waiting: false, entering };
  return { sheet, asSheet: wanted && sheet !== undefined && !gaveUp, waiting, entering };
}
