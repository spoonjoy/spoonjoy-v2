/**
 * Service worker tests.
 *
 * We can't run the SW in a real ServiceWorker scope from Vitest, so we
 * evaluate `public/sw.js` against a hand-rolled stub scope, then synthesize
 * the events it listens for.
 *
 * The SW file is plain JS (no bundler); it's served as-is.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SW_PATH = resolve(__dirname, "..", "..", "public", "sw.js");

interface SwScope {
  registration: {
    showNotification: ReturnType<typeof vi.fn>;
  };
  clients: {
    matchAll: ReturnType<typeof vi.fn>;
    openWindow: ReturnType<typeof vi.fn>;
  };
  addEventListener: (
    name: string,
    handler: (event: unknown) => unknown,
  ) => void;
  __handlers: Map<string, Array<(event: unknown) => unknown>>;
}

function makeScope(): SwScope {
  const handlers = new Map<string, Array<(event: unknown) => unknown>>();
  const scope = {
    registration: { showNotification: vi.fn() },
    clients: {
      matchAll: vi.fn(),
      openWindow: vi.fn(),
    },
    addEventListener(name: string, handler: (event: unknown) => unknown) {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
    },
    __handlers: handlers,
  } as SwScope;
  return scope;
}

function evaluateSw(scope: SwScope) {
  const source = readFileSync(SW_PATH, "utf8");
  // Bind `self` and `clients` inside the SW source to our stub scope.
  // We wrap the file in a function so its references resolve to scope properties.
  const fn = new Function("self", "clients", source);
  fn(scope, scope.clients);
}

describe("public/sw.js", () => {
  describe("push event", () => {
    let scope: SwScope;
    beforeAll(() => {
      scope = makeScope();
      evaluateSw(scope);
    });

    it("calls showNotification with title/body/data when valid JSON arrives", () => {
      const waitUntil = vi.fn();
      const handlers = scope.__handlers.get("push") ?? [];
      expect(handlers.length).toBeGreaterThan(0);
      handlers[0]({
        data: { json: () => ({ title: "T", body: "B", url: "/recipes/r1", icon: "/i.png" }) },
        waitUntil,
      });
      expect(scope.registration.showNotification).toHaveBeenCalledWith(
        "T",
        expect.objectContaining({
          body: "B",
          data: expect.objectContaining({ url: "/recipes/r1" }),
          icon: "/i.png",
        }),
      );
      expect(waitUntil).toHaveBeenCalledTimes(1);
    });

    it("is a no-op when event.data is null", () => {
      const fresh = makeScope();
      evaluateSw(fresh);
      const waitUntil = vi.fn();
      (fresh.__handlers.get("push") ?? [])[0]({ data: null, waitUntil });
      expect(fresh.registration.showNotification).not.toHaveBeenCalled();
      expect(waitUntil).not.toHaveBeenCalled();
    });

    it("does not throw if JSON parsing fails", () => {
      const fresh = makeScope();
      evaluateSw(fresh);
      const waitUntil = vi.fn();
      expect(() =>
        (fresh.__handlers.get("push") ?? [])[0]({
          data: {
            json: () => {
              throw new Error("invalid");
            },
          },
          waitUntil,
        }),
      ).not.toThrow();
      expect(fresh.registration.showNotification).not.toHaveBeenCalled();
    });
  });

  describe("notificationclick event", () => {
    let scope: SwScope;
    beforeAll(() => {
      scope = makeScope();
      evaluateSw(scope);
    });

    it("closes the notification + focuses an existing window matching data.url", async () => {
      const close = vi.fn();
      const focus = vi.fn();
      scope.clients.matchAll.mockResolvedValueOnce([
        { url: "https://app.example/other", focus: vi.fn() },
        { url: "https://app.example/recipes/r1", focus },
      ]);

      let storedTask: Promise<unknown> | undefined;
      const waitUntil = (p: Promise<unknown>) => {
        storedTask = p;
      };
      const handler = (scope.__handlers.get("notificationclick") ?? [])[0];
      handler({
        notification: { close, data: { url: "/recipes/r1" } },
        waitUntil,
      });
      await storedTask;
      expect(close).toHaveBeenCalled();
      expect(focus).toHaveBeenCalled();
      expect(scope.clients.openWindow).not.toHaveBeenCalled();
    });

    it("opens a new window when no existing window matches", async () => {
      const fresh = makeScope();
      evaluateSw(fresh);
      fresh.clients.matchAll.mockResolvedValueOnce([
        { url: "https://app.example/different", focus: vi.fn() },
      ]);
      const close = vi.fn();
      let storedTask: Promise<unknown> | undefined;
      const waitUntil = (p: Promise<unknown>) => {
        storedTask = p;
      };
      (fresh.__handlers.get("notificationclick") ?? [])[0]({
        notification: { close, data: { url: "/recipes/r1" } },
        waitUntil,
      });
      await storedTask;
      expect(fresh.clients.openWindow).toHaveBeenCalledWith("/recipes/r1");
    });

    it("falls back to '/' when there is no data.url", async () => {
      const fresh = makeScope();
      evaluateSw(fresh);
      fresh.clients.matchAll.mockResolvedValueOnce([]);
      let storedTask: Promise<unknown> | undefined;
      (fresh.__handlers.get("notificationclick") ?? [])[0]({
        notification: { close: vi.fn(), data: null },
        waitUntil: (p: Promise<unknown>) => {
          storedTask = p;
        },
      });
      await storedTask;
      expect(fresh.clients.openWindow).toHaveBeenCalledWith("/");
    });
  });

  describe("install event (the offline page)", () => {
    const put = vi.fn(async (_url: string, _page: Response) => undefined);

    afterEach(() => {
      vi.unstubAllGlobals();
      put.mockClear();
    });

    async function install(page: Response) {
      vi.stubGlobal("Request", class { constructor(readonly url: string, readonly init: RequestInit) {} });
      vi.stubGlobal("fetch", vi.fn(async () => page));
      vi.stubGlobal("caches", { open: vi.fn(async () => ({ put })) });
      const scope = Object.assign(makeScope(), { skipWaiting: vi.fn() });
      evaluateSw(scope);
      let installed: Promise<unknown> | undefined;
      (scope.__handlers.get("install") ?? [])[0]({ waitUntil: (work: Promise<unknown>) => (installed = work) });
      await installed;
    }

    // Cloudflare redirects /offline.html to /offline. Chrome and WebKit refuse a redirected answer
    // for a page load, so saving that answer as it came showed the browser's error instead (#1359).
    it("saves a copy that isn't marked as redirected", async () => {
      const page = new Response("<h1>You're offline</h1>", { headers: { "content-type": "text/html" } });
      Object.defineProperty(page, "redirected", { value: true });

      await install(page);

      expect(fetch).toHaveBeenCalledExactlyOnceWith({ url: "/offline.html", init: { cache: "reload" } });
      const [url, saved] = put.mock.calls[0];
      expect(url).toBe("/offline.html");
      expect(saved.redirected).toBe(false);
      expect(saved.headers.get("content-type")).toBe("text/html");
      expect(await saved.text()).toBe("<h1>You're offline</h1>");
    });

    it("fails the install, saving nothing, when the page can't be had", async () => {
      await expect(install(new Response("", { status: 503 }))).rejects.toThrow("503");
      expect(put).not.toHaveBeenCalled();
    });
  });

  // Regression guard for the OAuth-login P0. Spoonjoy's SW controls every client
  // via clients.claim(); a controlled client ABORTS a top-level navigation whose
  // response is a cross-origin redirect (net::ERR_ABORTED) — exactly what OAuth
  // start returns (302 to the provider). The fix relies on this exact contract:
  // the SW resolves GET navigations in-worker (respondWith(fetch(...))) so the
  // provider redirect is followed, and it must NOT intercept non-GET navigations
  // or non-navigation requests. If someone makes the SW intercept POST
  // navigations, or stop intercepting GET navigations, OAuth silently breaks
  // again — one of these fails first.
  describe("fetch event (OAuth cross-origin redirect guard)", () => {
    beforeEach(() => {
      // fetch(event.request) is evaluated when respondWith's argument is built;
      // stub it so the GET-navigation guard test performs no real network call.
      vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({ ok: true })));
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    function fetchHandler() {
      const scope = makeScope();
      evaluateSw(scope);
      const handlers = scope.__handlers.get("fetch") ?? [];
      expect(handlers.length).toBeGreaterThan(0);
      return handlers[0];
    }

    it("intercepts top-level GET navigations (resolves the provider redirect in-worker)", () => {
      const respondWith = vi.fn();
      fetchHandler()({
        request: { mode: "navigate", method: "GET", url: "https://spoonjoy.app/auth/apple" },
        respondWith,
      });
      expect(respondWith).toHaveBeenCalledTimes(1);
    });

    it("does NOT intercept non-GET navigations — an OAuth POST must pass through natively", () => {
      const respondWith = vi.fn();
      fetchHandler()({
        request: { mode: "navigate", method: "POST", url: "https://spoonjoy.app/auth/apple" },
        respondWith,
      });
      expect(respondWith).not.toHaveBeenCalled();
    });

    it("does NOT intercept non-navigation requests (assets / API calls pass through)", () => {
      const respondWith = vi.fn();
      fetchHandler()({
        request: { mode: "cors", method: "GET", url: "https://spoonjoy.app/api/recipes" },
        respondWith,
      });
      expect(respondWith).not.toHaveBeenCalled();
    });
  });
});
