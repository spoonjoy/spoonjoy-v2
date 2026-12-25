import { useEffect } from "react";
import { toast } from "~/lib/ouro/toast";

/** Dispatched on `window` by our React Router patch when a page's code fails to load after a release. Unless it is cancelled, the page reloads. */
export const RELOAD_NEEDED_EVENT = "spoonjoy:reload-needed";

// A form opts out with data-unsaved-guard="off" (for example a search box that posts).
const OPT_OUT_ATTRIBUTE = "data-unsaved-guard";

function guardedForm(target: EventTarget | null): HTMLFormElement | null {
  if (!(target instanceof Element)) return null;
  const form = target instanceof HTMLFormElement ? target : (target as HTMLInputElement).form ?? target.closest("form");
  if (!form || form.method !== "post" || form.getAttribute(OPT_OUT_ATTRIBUTE) === "off") return null;
  return form;
}

// Asks the browser to confirm a full page unload (reload or tab close) while a post form on the page
// holds input that was never submitted. In-app navigation unmounts the form, which clears its state.
// The reload React Router performs when a route chunk fails to load after a release is one nobody
// asked for, so while a form holds input, sent or not, a toast offers it instead.
export function useUnsavedFormGuard(): void {
  useEffect(() => {
    const dirty = new Set<HTMLFormElement>();
    // Every form typed in and not reset. A form that was just sent stays: its answer may never come.
    const typed = new Set<HTMLFormElement>();
    const markDirty = (event: Event) => {
      const form = guardedForm(event.target);
      if (!form) return;
      dirty.add(form);
      typed.add(form);
    };
    // submit and reset always target the form itself.
    const markClean = (event: Event) => {
      dirty.delete(event.target as HTMLFormElement);
      if (event.type === "reset") typed.delete(event.target as HTMLFormElement);
    };
    const offerReload = (event: Event) => {
      if (![...typed].some((form) => form.isConnected)) return;
      event.preventDefault();
      toast("Spoonjoy was updated", {
        id: RELOAD_NEEDED_EVENT,
        description: "Copy anything you've typed, then reload to carry on.",
        action: { label: "Reload", onClick: () => window.location.reload() },
      });
    };
    const confirmUnload = (event: BeforeUnloadEvent) => {
      for (const form of dirty) {
        if (!form.isConnected) dirty.delete(form);
      }
      if (dirty.size === 0) return;
      event.preventDefault();
      // Older browsers need returnValue set to show the prompt.
      event.returnValue = "";
    };
    document.addEventListener("input", markDirty, true);
    document.addEventListener("change", markDirty, true);
    document.addEventListener("submit", markClean, true);
    document.addEventListener("reset", markClean, true);
    window.addEventListener("beforeunload", confirmUnload);
    window.addEventListener(RELOAD_NEEDED_EVENT, offerReload);
    return () => {
      document.removeEventListener("input", markDirty, true);
      document.removeEventListener("change", markDirty, true);
      document.removeEventListener("submit", markClean, true);
      document.removeEventListener("reset", markClean, true);
      window.removeEventListener("beforeunload", confirmUnload);
      window.removeEventListener(RELOAD_NEEDED_EVENT, offerReload);
    };
  }, []);
}
