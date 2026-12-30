import { useEffect, useLayoutEffect } from "react";
import { useFetchers, useNavigation } from "react-router";
import { keepSent, keepTyping, setRouterBusy } from "~/lib/kept-typing";
import { toast } from "~/lib/ouro/toast";

/** Dispatched on `window` by our React Router patch when a page's code fails to load after a release. Unless it is cancelled, the page reloads. */
export const RELOAD_NEEDED_EVENT = "spoonjoy:reload-needed";

/**
 * Keeps unsent typing across a closed or reloaded page (~/lib/kept-typing). The reload React Router performs when a
 * route's code fails to load after a release is one nobody asked for, so while a form holds what was typed, sent or not,
 * a toast offers it instead: a dialog would close, and a chosen photo can't be kept.
 */
export function KeepTyping({ userId }: { userId: string | null }) {
  const navigation = useNavigation();
  const fetchers = useFetchers();
  const busy = navigation.state !== "idle" || fetchers.some((fetcher) => fetcher.state !== "idle");

  // Its clean-up runs while a crashed page is being replaced, before the page's fields count as thrown away.
  useLayoutEffect(() => keepTyping(userId), [userId]);
  useEffect(() => setRouterBusy(busy), [busy]);

  useEffect(() => {
    const typed = new Set<Element>();
    const noteForm = (event: Event) => {
      const form = event.target instanceof Element ? event.target.closest('form[method="post" i], [data-keep-typing="on"]') : null;
      if (form) typed.add(form);
    };
    const forgetForm = (event: Event) => typed.delete(event.target as Element);
    const offerReload = (event: Event) => {
      if (![...typed].some((form) => form.isConnected)) return;
      event.preventDefault();
      toast("Spoonjoy was updated", {
        id: RELOAD_NEEDED_EVENT,
        description: "Reload to carry on. What you wrote comes back when you open this again. A photo or password won't.",
        action: {
          label: "Reload",
          onClick: () => {
            keepSent();
            window.location.reload();
          },
        },
      });
    };
    document.addEventListener("input", noteForm, true);
    document.addEventListener("change", noteForm, true);
    document.addEventListener("reset", forgetForm, true);
    window.addEventListener(RELOAD_NEEDED_EVENT, offerReload);
    return () => {
      document.removeEventListener("input", noteForm, true);
      document.removeEventListener("change", noteForm, true);
      document.removeEventListener("reset", forgetForm, true);
      window.removeEventListener(RELOAD_NEEDED_EVENT, offerReload);
    };
  }, []);

  return null;
}
