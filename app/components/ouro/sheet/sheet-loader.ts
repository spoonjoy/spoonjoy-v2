"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

type SheetModule = typeof import("~/components/ouro/sheet/sheet");

/** Where the sheet's code stands: not asked for, on its way, here, or its last load failed. */
let loaded: SheetModule | undefined;
let loading: Promise<SheetModule> | undefined;
let failed = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

/**
 * Loads the sheet (and Base UI's drawer under it) once; a failed load is forgotten so the next call tries again.
 *
 * Internal: `Dialog`, `Popover` and apps' own lazy sheets use it. `load` is the import, which a test can stand in for.
 */
export function loadSheet(load: () => Promise<SheetModule> = () => import("~/components/ouro/sheet/sheet")): Promise<SheetModule> {
  if (loading === undefined) {
    // Stryker disable next-line ConditionalExpression: when nothing failed, clearing it changes no snapshot, so React draws nothing new.
    if (failed) {
      failed = false;
      notify();
    }
    loading = load().then(
      (m) => {
        loaded = m;
        notify();
        return m;
      },
      (error: unknown) => {
        loading = undefined;
        failed = true;
        notify();
        throw error;
      },
    );
  }
  return loading;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  // Stryker disable next-line ArrowFunction: React ignores a store change for an unmounted component, so a listener left behind costs memory and nothing a test can see.
  return () => void listeners.delete(l);
};

/**
 * The sheet's module once it is here, loading it while `wanted`. Until it arrives, and after a failed load, the caller
 * keeps its wide form. `failed` says the last load failed, for a caller that draws something else then.
 */
export function useLoadedSheet(wanted: boolean): { sheet: SheetModule | undefined; failed: boolean } {
  const sheet = useSyncExternalStore(subscribe, () => loaded, () => undefined);
  // Stryker disable next-line ArrowFunction,BooleanLiteral: the server snapshot is read only when rendering on a server, where nothing loads.
  const lastFailed = useSyncExternalStore(subscribe, () => failed, () => false);
  useEffect(() => {
    if (wanted) loadSheet().catch(() => {});
  }, [wanted]);
  return { sheet, failed: lastFailed };
}

/**
 * The form an overlay draws in: a sheet once the sheet's code is here. An overlay that opened wanting a sheet before the
 * code came keeps the form it opened with until it closes, so an open dialog stays a dialog when the code arrives;
 * a resize across the sheet's breakpoint still switches an open overlay, as before.
 */
export function useLatchedSheet(wanted: boolean, isOpen: boolean): { sheet: SheetModule | undefined; asSheet: boolean } {
  const { sheet } = useLoadedSheet(wanted);
  // While open, whether it opened held to the wide form; null while closed.
  const [held, setHeld] = useState<boolean | null>(null);
  const heldNow = isOpen ? (held ?? (wanted && sheet === undefined)) : null;
  if (heldNow !== held) setHeld(heldNow);
  return { sheet, asSheet: wanted && sheet !== undefined && heldNow !== true };
}
