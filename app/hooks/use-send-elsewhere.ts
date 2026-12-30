import { useCallback, useRef, useState, type FormEvent } from "react";
import type { FetcherWithComponents } from "react-router";
import { sayRequestLost } from "~/lib/lost-request";
import { pressedControls } from "~/lib/pressed-controls";

interface PageCode {
  /** React Router's list of each route's files, on every page (routeDiscovery "initial"). */
  __reactRouterManifest?: { routes: Record<string, { module: string; imports?: string[] } | undefined> };
  /** The routes whose code this page has loaded. */
  __reactRouterRouteModules?: Record<string, unknown>;
}

export interface SendElsewhere {
  send: (routeId: string, request: () => void) => void;
  /** The other page's code is loading, so the button should show that it is busy: nothing is sent yet. */
  loading: boolean;
  /** Drops a request that is still waiting for that code. One already sent goes on. */
  cancel: () => void;
}

/**
 * Sends a request to another page once that page's code is here.
 *
 * React Router loads the code of the route a form posts to before it posts. With the connection off that load fails,
 * the form never settles, and its button stays disabled until the page is reloaded. So this fetches the code first:
 * when no answer comes, it says so, as `keepPageWhenLost` does, and the button can be pressed again. The files are
 * cached for good, so React Router finds them right after. It fetches rather than imports them, because a browser can
 * remember a failed import until the page is reloaded.
 */
export function useSendElsewhere(): SendElsewhere {
  const waiting = useRef<symbol | null>(null);
  const [loading, setLoading] = useState(false);
  const cancel = useCallback(() => {
    waiting.current = null;
    setLoading(false);
  }, []);
  const send = useCallback((routeId: string, request: () => void) => {
    const { __reactRouterManifest: manifest, __reactRouterRouteModules: loaded } = window as PageCode;
    const route = loaded && routeId in loaded ? undefined : manifest?.routes[routeId];
    if (!route) return request();
    if (waiting.current) return;
    const press = Symbol(routeId);
    waiting.current = press;
    const pressed = pressedControls();
    setLoading(true);
    const unlessCancelled = (next: () => void) => () => {
      if (waiting.current !== press) return;
      cancel();
      next();
    };
    Promise.all([route.module, ...(route.imports ?? [])].map((file) => fetch(file)))
      .then(unlessCancelled(request), unlessCancelled(() => sayRequestLost(pressed)));
  }, [cancel]);
  return { send, loading, cancel };
}

/**
 * The onSubmit of a form that posts to another page (`useSendElsewhere`), with that hook's `loading` and `cancel`. The
 * fetcher keeps this page when the request itself gets no answer. Before the page hydrates the form posts as a plain
 * form. `onSend` runs as it is sent, with the form.
 */
export function useFormElsewhere(fetcher: Pick<FetcherWithComponents<unknown>, "submit">, routeId: string, onSend?: (form: HTMLFormElement) => void) {
  const { send, loading, cancel } = useSendElsewhere();
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    send(routeId, () => {
      onSend?.(form);
      void fetcher.submit(form);
    });
  };
  return { onSubmit, loading, cancel };
}
