// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => {
  class MockApiAuthError extends Error {
    status: number;

    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  }

  return {
    ApiAuthError: MockApiAuthError,
    authenticateApiRequest: vi.fn(),
    db: { marker: "db" },
    getDb: vi.fn(),
  };
});

const requestHandler = vi.fn(async () => new Response("handled"));
const mcpPostRoute = vi.fn(async () => Response.json({ ok: true }));
const captureException = vi.fn(async () => undefined);
const resolvePostHogServerConfig = vi.fn(() => ({ enabled: false }));
const serverBuildMarker = { marker: "server-build", routes: { recipe: { path: "recipes/:slug" } } };
let configuredServerBuild: unknown;
let configuredMode: unknown;

vi.mock("virtual:react-router/server-build", () => serverBuildMarker);

vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router")>();
  return {
    ...actual,
    createRequestHandler: vi.fn((build: unknown, mode: unknown) => {
      configuredServerBuild = build;
      configuredMode = mode;
      return requestHandler;
    }),
  };
});

vi.mock("../../app/lib/mcp/http-mcp-route.server", () => ({
  handleMcpRouteRequest: mcpPostRoute,
}));

vi.mock("../../app/lib/analytics-server", () => ({
  captureException,
  resolvePostHogServerConfig,
}));

vi.mock("../../app/lib/api-auth.server", () => ({
  ApiAuthError: apiMocks.ApiAuthError,
  authenticateApiRequest: apiMocks.authenticateApiRequest,
}));

vi.mock("../../app/lib/db.server", () => ({
  getDb: apiMocks.getDb,
}));

const cookProtocolHandler = vi.hoisted(() => vi.fn(async () => Response.json({ state: null })));
vi.mock("../../workers/cook-session-api", () => ({
  handleCookSessionProtocolRequest: cookProtocolHandler,
}));

const runScheduledPhotoSweep = vi.hoisted(() => vi.fn(async () => null));
vi.mock("../../app/lib/photo-lifecycle.server", async (importOriginal) => ({
  isServablePhotoKey: (await importOriginal<typeof import("../../app/lib/photo-lifecycle.server")>()).isServablePhotoKey,
  runScheduledPhotoSweep,
}));

const consumeJobBatch = vi.hoisted(() => vi.fn(async () => undefined));
const expireDoneJobKeys = vi.hoisted(() => vi.fn(async (): Promise<number> => 0));
const deleteExpiredIdempotencyKeys = vi.hoisted(() => vi.fn(async (): Promise<number> => 0));
vi.mock("../../app/lib/api-idempotency.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../app/lib/api-idempotency.server")>()),
  deleteExpiredIdempotencyKeys,
}));
const deleteUnusedAppAttestKeys = vi.hoisted(() => vi.fn(async (): Promise<number> => 0));
vi.mock("../../app/lib/app-attest.server", () => ({ deleteUnusedAppAttestKeys }));
const tellAndroidList = vi.hoisted(() => vi.fn(async (): Promise<void> => undefined));
vi.mock("../../app/lib/android-launch.server", () => ({ tellAndroidList }));
const replayJobMessages = vi.hoisted(() => vi.fn(async (): Promise<number> => 0));
vi.mock("../../app/domains/platform/index.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../app/domains/platform/index.server")>()),
  consumeJobBatch,
  expireDoneJobKeys,
  replayJobMessages,
}));

const worker = (await import("../../workers/app")).default;
const { SPOONJOY_APP } = await import("../../app/lib/app-store");
const { resetIsolateForTests } = await import("../../app/lib/slow-call.server");
const WORKER_VERSION_ID = "22222222-2222-4222-8222-222222222222";
const ACCOUNT_DELETE_INTENT_RESOURCE = "urn:spoonjoy:account-delete-intent:v1";

function versionedEnvironment(overrides: Partial<CloudflareEnvironment> = {}): CloudflareEnvironment {
  return {
    AUTH_IP_RATE_LIMITER: {
      limit: vi.fn(async () => ({ success: true })),
    },
    CF_VERSION_METADATA: {
      id: WORKER_VERSION_ID,
      tag: "release",
      timestamp: "2026-07-15T00:00:00Z",
    },
    SPOONJOY_BASE_URL: "https://spoonjoy.app",
    ...overrides,
  } as CloudflareEnvironment;
}

function context() {
  return { waitUntil: vi.fn() } as unknown as ExecutionContext;
}

function principal(
  source: "session" | "bearer" = "session",
  scopes: string[] = ["kitchen:read", "kitchen:write"],
  metadata: { credentialId?: string; oauthResource?: string | null } = {},
) {
  return {
    id: "user-1",
    email: "cook@example.com",
    username: "cook",
    source,
    scopes,
    ...metadata,
  };
}

function cookSessionNamespace(response = Response.json({
  ok: true,
  storage: "sqlite",
  residue: 0,
}, {
  status: 202,
  statusText: "Accepted",
  headers: {
    "Content-Length": "999",
    "X-Probe-Result": "ready",
  },
})) {
  const fetch = vi.fn(async () => response);
  const get = vi.fn(() => ({ fetch }));
  const idFromName = vi.fn(() => ({ toString: () => "bootstrap-object-id" }));

  return {
    namespace: { get, idFromName } as unknown as DurableObjectNamespace,
    fetch,
    get,
    idFromName,
  };
}

describe("Cloudflare worker app", () => {
  beforeEach(() => {
    apiMocks.authenticateApiRequest.mockReset();
    apiMocks.authenticateApiRequest.mockResolvedValue(principal());
    apiMocks.getDb.mockReset();
    apiMocks.getDb.mockResolvedValue(apiMocks.db);
  });

  it("runs the photo sweep from the cron trigger, outliving the scheduled event", async () => {
    const env = versionedEnvironment({ PHOTO_SWEEP_MODE: "dry-run" });
    const ctx = context();
    await worker.scheduled!({ cron: "23 */6 * * *", scheduledTime: 0, noRetry: () => undefined } as ScheduledController, env, ctx);
    expect(runScheduledPhotoSweep).toHaveBeenCalledWith(env);
    expect(ctx.waitUntil).toHaveBeenCalledWith(runScheduledPhotoSweep.mock.results[0].value);
  });

  it("forgets old done job keys from the cron trigger where there is a database, and reports a sweep that fails", async () => {
    const cron = { cron: "23 */6 * * *", scheduledTime: 0, noRetry: () => undefined } as ScheduledController;
    expireDoneJobKeys.mockClear();
    await worker.scheduled!(cron, versionedEnvironment(), context());
    expect(expireDoneJobKeys).not.toHaveBeenCalled();

    captureException.mockClear();
    const error = new Error("D1 is down");
    expireDoneJobKeys.mockRejectedValueOnce(error);
    deleteExpiredIdempotencyKeys.mockRejectedValueOnce(error);
    deleteUnusedAppAttestKeys.mockRejectedValueOnce(error);
    tellAndroidList.mockRejectedValueOnce(error);
    const ctx = context();
    const rawDatabase = { prepare: vi.fn(), batch: vi.fn() } as unknown as D1Database & { prepare: ReturnType<typeof vi.fn> };
    await worker.scheduled!(cron, versionedEnvironment({ DB: rawDatabase }), ctx);
    expect(expireDoneJobKeys).toHaveBeenCalledTimes(1);
    // Each sweep gets its own retry-wrapped database, so one sweep's stalled reads never use up another's re-sends.
    const [jobKeys] = expireDoneJobKeys.mock.calls[0] as unknown as [D1Database];
    const photoSweepEnv = runScheduledPhotoSweep.mock.calls.at(-1)?.[0] as unknown as { DB: D1Database };
    expect(jobKeys).not.toBe(rawDatabase);
    expect(jobKeys).not.toBe(photoSweepEnv.DB);
    jobKeys.prepare("SELECT 1");
    expect(rawDatabase.prepare).toHaveBeenCalledWith("SELECT 1");
    await Promise.all(vi.mocked(ctx.waitUntil).mock.calls.map(([promise]) => promise));
    expect(captureException).toHaveBeenCalledWith(expect.anything(), { error, distinctId: "platform-jobs", route: "scheduled", extras: { sweep: "job-keys" } });
    expect(deleteExpiredIdempotencyKeys).toHaveBeenCalledWith(jobKeys);
    expect(captureException).toHaveBeenCalledWith(expect.anything(), { error, distinctId: "platform-jobs", route: "scheduled", extras: { sweep: "idempotency-keys" } });
    expect(deleteUnusedAppAttestKeys).toHaveBeenCalledWith(apiMocks.db);
    expect(captureException).toHaveBeenCalledWith(expect.anything(), { error, distinctId: "platform-jobs", route: "scheduled", extras: { sweep: "app-attest-keys" } });
    expect(tellAndroidList).toHaveBeenCalledWith(jobKeys, apiMocks.db, expect.objectContaining({ DB: jobKeys }), SPOONJOY_APP);
    expect(captureException).toHaveBeenCalledWith(expect.anything(), { error, distinctId: "platform-jobs", route: "scheduled", extras: { sweep: "android-list" } });
  });

  it("sends again a self-hosted server's waiting jobs when it starts, and runs no sweep then", async () => {
    const boot = { cron: "self-host:boot", scheduledTime: 0, noRetry: () => undefined } as ScheduledController;
    runScheduledPhotoSweep.mockClear();
    replayJobMessages.mockClear();
    const rawDatabase = { prepare: vi.fn(), batch: vi.fn() } as unknown as D1Database & { prepare: ReturnType<typeof vi.fn> };
    const queue = { send: vi.fn() } as unknown as Queue<unknown>;
    await worker.scheduled!(boot, versionedEnvironment({ DB: rawDatabase, JOBS: queue } as Partial<CloudflareEnvironment>), context());
    expect(replayJobMessages).toHaveBeenCalledTimes(1);
    const [db, jobs] = replayJobMessages.mock.calls[0] as unknown as [D1Database, Queue<unknown>];
    expect(jobs).toBe(queue);
    db.prepare("SELECT 1");
    expect(rawDatabase.prepare).toHaveBeenCalledWith("SELECT 1");
    expect(runScheduledPhotoSweep).not.toHaveBeenCalled();
    // Without a database or a queue there is nothing to send.
    await worker.scheduled!(boot, versionedEnvironment({ JOBS: queue } as Partial<CloudflareEnvironment>), context());
    await worker.scheduled!(boot, versionedEnvironment({ DB: rawDatabase }), context());
    expect(replayJobMessages).toHaveBeenCalledTimes(1);
  });

  it("names the boot event the same in the Worker and in the self-hosted server that sends it", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("workers/app.ts", "utf8")).toContain('const SELF_HOST_BOOT_EVENT = "self-host:boot";');
    expect(readFileSync("self-host/server.mjs", "utf8")).toContain('await worker.scheduled({ cron: "self-host:boot" })');
  });

  it("needs the DB binding to run a batch of platform jobs", async () => {
    const batch = { queue: "spoonjoy-jobs", messages: [] } as unknown as MessageBatch<unknown>;
    await expect(worker.queue!(batch, versionedEnvironment(), context())).rejects.toThrow("Platform jobs need the DB binding for their keys.");
    expect(consumeJobBatch).not.toHaveBeenCalled();
  });

  it("runs a batch of platform jobs against the DB's job keys, and reports a job out of attempts to PostHog", async () => {
    consumeJobBatch.mockClear();
    captureException.mockClear();
    const batch = { queue: "spoonjoy-jobs", messages: [] } as unknown as MessageBatch<unknown>;
    const env = versionedEnvironment({ DB: { prepare: vi.fn() } as unknown as D1Database });
    await worker.queue!(batch, env, context());
    expect(consumeJobBatch).toHaveBeenCalledTimes(1);
    const [sentBatch, , , options] = consumeJobBatch.mock.calls[0] as unknown as [MessageBatch<unknown>, unknown, unknown, { onFailed(message: { type: string }, error: unknown): unknown }];
    expect(sentBatch).toBe(batch);
    const error = new Error("out of attempts");
    await options.onFailed({ type: "demo.kind" }, error);
    expect(captureException).toHaveBeenCalledWith(expect.anything(), { error, distinctId: "platform-jobs", route: "queue", extras: { type: "demo.kind" } });
  });

  it("registers the move-in jobs only when the Worker has both the database and photo storage", async () => {
    const batch = { queue: "spoonjoy-jobs-qa", messages: [] } as unknown as MessageBatch<unknown>;
    const handlersWith = async (bindings: Partial<CloudflareEnvironment>) => {
      consumeJobBatch.mockClear();
      await worker.queue!(batch, versionedEnvironment({ DB: { prepare: vi.fn() } as unknown as D1Database, JOBS: { send: vi.fn(), sendBatch: vi.fn() } as never, ...bindings }), context());
      const [, registry] = consumeJobBatch.mock.calls[0] as unknown as [unknown, { handlerFor(type: string): unknown }];
      return registry;
    };
    const withPhotos = await handlersWith({ PHOTOS: {} as never });
    expect(withPhotos.handlerFor("move-in.run")).toBeDefined();
    expect(withPhotos.handlerFor("move-in.watch")).toBeDefined();
    expect(withPhotos.handlerFor("move-in.mail")).toBeDefined();
    // Without photo storage no kind is registered, so their messages go back on the queue to be retried.
    const withoutPhotos = await handlersWith({});
    expect(withoutPhotos.handlerFor("move-in.run")).toBeUndefined();
    expect(withoutPhotos.handlerFor("move-in.watch")).toBeUndefined();
    expect(withoutPhotos.handlerFor("move-in.mail")).toBeUndefined();
  });

  it("configures React Router with the statically imported server build, evaluated at Worker startup", () => {
    expect(configuredServerBuild).toMatchObject(serverBuildMarker);
    expect(configuredMode).toBe(import.meta.env.MODE);
  });

  it("answers OAuth CORS preflights before React Router handles methods", async () => {
    requestHandler.mockClear();

    const response = await worker.fetch(
      new Request("https://spoonjoy.app/oauth/token", {
        method: "OPTIONS",
        headers: {
          Origin: "https://client.example",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "Content-Type",
        },
      }),
      versionedEnvironment(),
      context(),
    );

    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(response.headers.get("Access-Control-Allow-Methods")).toBe("POST, OPTIONS");
    expect(response.headers.get("Access-Control-Allow-Headers")).toBe("Content-Type");
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(response.headers.get("X-Spoonjoy-Worker-Version")).toBe(WORKER_VERSION_ID);
    expect(requestHandler).not.toHaveBeenCalled();
  });

  it("does not redirect OAuth preflights from the canonical www host", async () => {
    requestHandler.mockClear();

    const response = await worker.fetch(
      new Request("https://www.spoonjoy.app/oauth/register", {
        method: "OPTIONS",
        headers: { Origin: "https://client.example" },
      }),
      {} as CloudflareEnvironment,
      context(),
    );

    expect(response.status).toBe(204);
    expect(response.headers.get("Location")).toBeNull();
    expect(requestHandler).not.toHaveBeenCalled();
  });

  it("still routes non-preflight requests through React Router", async () => {
    requestHandler.mockClear();
    mcpPostRoute.mockClear();

    const response = await worker.fetch(
      new Request("https://spoonjoy.app/oauth/token", { method: "POST" }),
      {} as CloudflareEnvironment,
      context(),
    );

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe("handled");
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(requestHandler).toHaveBeenCalledTimes(1);
    expect(mcpPostRoute).not.toHaveBeenCalled();
  });

  it("renews a browser's choice to send no usage reports on pages and page data, and on nothing a shared cache keeps", async () => {
    const answer = async (headers: Record<string, string>, cookie: string | null, url = "https://spoonjoy.app/recipes") => {
      // A text body would bring a Content-Type of its own.
      requestHandler.mockResolvedValueOnce(new Response(new TextEncoder().encode("page"), { headers }));
      const response = await worker.fetch(
        new Request(url, { headers: cookie ? { Cookie: cookie } : {} }) as never,
        versionedEnvironment(),
        { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as never,
      );
      return response.headers.get("Set-Cookie");
    };
    const off = "a=1; sj_usage_counts=off";
    const renewed = "sj_usage_counts=off; Path=/; Max-Age=34560000; SameSite=Lax";

    expect(await answer({ "Content-Type": "text/html; charset=utf-8" }, off)).toBe(`${renewed}; Secure`);
    expect(await answer({ "Content-Type": "text/x-script" }, off)).toBe(`${renewed}; Secure`);
    expect(await answer({ "Content-Type": "text/html" }, off, "http://localhost:5173/recipes")).toBe(renewed);
    expect(await answer({ "Content-Type": "text/html" }, null)).toBeNull();
    expect(await answer({ "Content-Type": "application/json" }, off)).toBeNull();
    expect(await answer({}, off)).toBeNull();
    expect(await answer({ "Content-Type": "text/html", "Cache-Control": "public, max-age=60" }, off)).toBeNull();
  });

  it("tells the routes which time zone the request's network is in", async () => {
    requestHandler.mockClear();
    const request = Object.assign(new Request("https://spoonjoy.app/plan"), { cf: { timezone: "America/Los_Angeles" } });
    await worker.fetch(request, {} as CloudflareEnvironment, context());
    expect(requestHandler).toHaveBeenCalledWith(request, expect.objectContaining({ cloudflare: expect.objectContaining({ timeZone: "America/Los_Angeles" }) }));
  });

  it("serves photos straight from R2 without React Router, and leaves other photo requests to it", async () => {
    requestHandler.mockClear();
    const get = vi.fn(async (key: string) =>
      key === "variants/w256/covers/a.jpg.webp"
        ? { body: new Response("webp").body, size: 4, httpEtag: '"v"', httpMetadata: {} }
        : null,
    );
    const env = { PHOTOS: { get } } as unknown as CloudflareEnvironment;
    const waitUntil = vi.fn();
    const cachePut = vi.fn(async () => undefined);
    vi.stubGlobal("caches", { default: { match: vi.fn(async () => undefined), put: cachePut } });

    const response = await worker.fetch(new Request("https://spoonjoy.app/photos/covers/a.jpg?w=200"), env, {
      ...context(),
      waitUntil,
    } as unknown as ExecutionContext);

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe("webp");
    expect(response.headers.get("Content-Type")).toBe("image/webp");
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(get).toHaveBeenCalledWith("variants/w256/covers/a.jpg.webp");
    expect(requestHandler).not.toHaveBeenCalled();
    // The edge copy is written after the response, through the Worker's waitUntil.
    expect(waitUntil).toHaveBeenCalledTimes(1);
    expect(cachePut).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();

    const head = await worker.fetch(new Request("https://spoonjoy.app/photos/covers/a.jpg?w=200", { method: "HEAD" }), env, context());
    expect(head.status).toBe(200);
    expect(requestHandler).not.toHaveBeenCalled();

    for (const request of [
      new Request("https://spoonjoy.app/photos/covers/a.jpg", { method: "POST" }),
      new Request("https://spoonjoy.app/photos/"),
    ]) {
      await worker.fetch(request, env, context());
    }
    await worker.fetch(new Request("https://spoonjoy.app/photos/covers/a.jpg"), {} as CloudflareEnvironment, context());
    expect(requestHandler).toHaveBeenCalledTimes(3);
  });

  it("never serves a quarantined photo, from the fast path or React Router", async () => {
    requestHandler.mockClear();
    const get = vi.fn(async () => ({ body: new Response("old").body, size: 3, httpEtag: '"q"', httpMetadata: {} }));
    const env = { PHOTOS: { get } } as unknown as CloudflareEnvironment;

    const response = await worker.fetch(new Request("https://spoonjoy.app/photos/quarantine/covers/a.jpg"), env, context());

    expect(response.status).toBe(404);
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(get).not.toHaveBeenCalled();
    expect(requestHandler).not.toHaveBeenCalled();
  });

  it("adds security and Worker-version headers to canonical redirects", async () => {
    requestHandler.mockClear();

    const response = await worker.fetch(
      new Request("https://www.spoonjoy.app/recipes"),
      versionedEnvironment(),
      context(),
    );

    expect(response.status).toBe(308);
    expect(response.headers.get("Location")).toBe("https://spoonjoy.app/recipes");
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(response.headers.get("X-Spoonjoy-Worker-Version")).toBe(WORKER_VERSION_ID);
    expect(requestHandler).not.toHaveBeenCalled();
  });

  it("serves an earlier release's hashed asset from the archive before the 404 page", async () => {
    requestHandler.mockClear();
    const get = vi.fn(async (key: string) => (
      key === "release-assets/route-Ab12.js" ? { body: "export{}" } : null
    ));
    const env = versionedEnvironment({ PHOTOS: { get } as unknown as R2Bucket });

    const archived = await worker.fetch(new Request("https://spoonjoy.app/assets/route-Ab12.js"), env, context());
    expect(archived.status).toBe(200);
    expect(await archived.text()).toBe("export{}");
    expect(archived.headers.get("Content-Type")).toBe("text/javascript; charset=utf-8");
    expect(archived.headers.get("X-Spoonjoy-Worker-Version")).toBe(WORKER_VERSION_ID);
    expect(requestHandler).not.toHaveBeenCalled();

    // An asset no release ever had still reaches the app's 404 handling.
    await worker.fetch(new Request("https://spoonjoy.app/assets/missing-Zz99.js"), env, context());
    expect(requestHandler).toHaveBeenCalledTimes(1);
  });

  it("exposes the executing Worker version for release-canary verification", async () => {
    requestHandler.mockClear();
    const env = versionedEnvironment();

    const response = await worker.fetch(new Request("https://spoonjoy.app/health"), env, context());

    expect(response.headers.get("X-Spoonjoy-Worker-Version")).toBe(WORKER_VERSION_ID);
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
  });

  it("logs which isolate served each request, and once where it runs, on a per-run QA Worker only", async () => {
    resetIsolateForTests();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("colo=ORD\n"));
    try {
      const arriving = () => Object.assign(new Request("https://spoonjoy.app/health"), { cf: { colo: "IAD" } });
      await worker.fetch(arriving(), versionedEnvironment(), context());
      expect(log).not.toHaveBeenCalled();

      const qa = { ...versionedEnvironment(), SPOONJOY_QA_ERROR_LOGS: "1" } as CloudflareEnvironment;
      const firstContext = context();
      await worker.fetch(arriving(), qa, firstContext);
      const secondContext = context();
      await worker.fetch(arriving(), qa, secondContext);
      await Promise.all(vi.mocked(firstContext.waitUntil).mock.calls.map(([promise]) => promise));

      const lines = log.mock.calls.map(([line]) => JSON.parse(line as string));
      const isolate = lines[0].isolate;
      expect(lines).toEqual([
        { event: "isolate_request", isolate, request: 1, arrivedAt: "IAD" },
        { event: "isolate_request", isolate, request: 2, arrivedAt: "IAD" },
        { event: "isolate_colo", isolate, runsIn: "ORD" },
      ]);
      expect(secondContext.waitUntil).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      log.mockRestore();
      fetchMock.mockRestore();
      resetIsolateForTests();
    }
  });

  it("threads runtime PostHog host configuration into Worker CSP headers", async () => {
    requestHandler.mockClear();

    const response = await worker.fetch(
      new Request("https://spoonjoy.app/health"),
      versionedEnvironment({
        SPOONJOY_CSP_MODE: "enforce",
        VITE_POSTHOG_HOST: "https://eu.i.posthog.com/project/123",
      } as Partial<CloudflareEnvironment>),
      context(),
    );

    const csp = response.headers.get("Content-Security-Policy");
    expect(csp).toContain("https://eu.i.posthog.com");
    expect(csp).toContain("https://eu-assets.i.posthog.com");
    expect(csp).not.toContain("https://us.i.posthog.com");
    expect(csp).not.toContain("https://us-assets.i.posthog.com");
    expect(response.headers.get("Content-Security-Policy-Report-Only")).toBeNull();
    expect(response.headers.get("X-Spoonjoy-Worker-Version")).toBe(WORKER_VERSION_ID);
  });

  it("omits the release-version header outside the versioned Workers runtime", async () => {
    const response = await worker.fetch(
      new Request("https://spoonjoy.app/health"),
      {} as CloudflareEnvironment,
      context(),
    );

    expect(response.headers.get("X-Spoonjoy-Worker-Version")).toBeNull();
  });

  it("refuses an MCP client's GET in short JSON, and leaves the guide page to a browser", async () => {
    requestHandler.mockClear();
    const env = versionedEnvironment({ SPOONJOY_BASE_URL: "https://spoonjoy.app" });
    const get = (accept: string) => worker.fetch(new Request("https://spoonjoy.app/mcp", { headers: { Accept: accept } }), env, context());

    const refused = await get("text/event-stream");
    expect(refused.status).toBe(405);
    expect(refused.headers.get("Allow")).toContain("POST");
    expect(refused.headers.get("Content-Type")).toContain("application/json");
    await expect(refused.json()).resolves.toMatchObject({ error: "method_not_allowed" });
    expect(requestHandler).not.toHaveBeenCalled();

    requestHandler.mockResolvedValueOnce(new Response("guide"));
    await expect((await get("text/html")).text()).resolves.toBe("guide");
  });

  it("answers MCP POST requests as raw JSON before React Router renders the landing page", async () => {
    requestHandler.mockClear();
    mcpPostRoute.mockClear();
    const env = versionedEnvironment({ SPOONJOY_BASE_URL: "https://spoonjoy.app" });
    const ctx = context();
    const request = new Request("https://spoonjoy.app/mcp", {
      method: "POST",
      headers: {
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });

    const response = await worker.fetch(request, env, ctx);

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("application/json");
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(response.headers.get("X-Spoonjoy-Worker-Version")).toBe(WORKER_VERSION_ID);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(requestHandler).not.toHaveBeenCalled();
    expect(mcpPostRoute).toHaveBeenCalledWith(request, { cloudflare: { env, ctx } });
  });

  it("rethrows handler failures without analytics when server analytics is disabled", async () => {
    const error = new Error("render failed");
    requestHandler.mockRejectedValueOnce(error);
    captureException.mockClear();
    resolvePostHogServerConfig.mockReturnValueOnce({ enabled: false });

    await expect(worker.fetch(
      new Request("https://spoonjoy.app/failing"),
      {} as CloudflareEnvironment,
      context(),
    )).rejects.toBe(error);

    expect(resolvePostHogServerConfig).toHaveBeenCalledWith({});
    expect(captureException).not.toHaveBeenCalled();
  });

  it("queues analytics capture before rethrowing handler failures when enabled", async () => {
    const error = new Error("render failed with analytics");
    const env = { POSTHOG_KEY: "test-key" } as CloudflareEnvironment;
    const ctx = context();
    requestHandler.mockRejectedValueOnce(error);
    captureException.mockClear();
    resolvePostHogServerConfig.mockReturnValueOnce({ enabled: true });

    await expect(worker.fetch(
      new Request("https://spoonjoy.app/failing", { method: "PATCH" }),
      env,
      ctx,
    )).rejects.toBe(error);

    expect(captureException).toHaveBeenCalledWith(
      { enabled: true },
      {
        error,
        distinctId: "server",
        route: "/failing",
        method: "PATCH",
      },
    );
    expect(ctx.waitUntil).toHaveBeenCalledWith(expect.any(Promise));
  });

  it.each([
    ["GET", "/api/cook-sessions"],
    ["GET", "/api/cook-sessions/recipe-1"],
    ["GET", "/api/cook-sessions/recipe-1/socket"],
    ["PATCH", "/api/cook-sessions/recipe-1"],
    ["DELETE", "/api/cook-sessions/recipe-1"],
    ["POST", "/api/cook-sessions/recipe-1/start"],
  ])("returns the inert protocol response for %s %s", async (method, path) => {
    const request = new Request(`https://spoonjoy.app${path}`, {
      method,
      headers: { Origin: "https://spoonjoy.app" },
    });
    const env = versionedEnvironment({ DB: { marker: "binding" } as unknown as D1Database });

    const response = await worker.fetch(request, env, context());

    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Retry-After")).toBe("1");
    expect(response.headers.get("X-Spoonjoy-Worker-Version")).toBe(WORKER_VERSION_ID);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "cook_session_protocol_unavailable",
        message: "Cook session protocol is temporarily unavailable.",
        retryable: true,
      },
    });
    // Authentication gets a lazy Prisma client: only a bearer token builds one.
    expect(apiMocks.getDb).not.toHaveBeenCalled();
    const [prisma, calledRequest, calledEnv, options] = apiMocks.authenticateApiRequest.mock.calls.at(-1)!;
    expect(calledRequest).toBe(request);
    expect(calledEnv).toBe(env);
    // `{ marker: "binding" }` is not a D1 binding, so the session read has none.
    expect(options).toEqual({ d1: null });
    await expect((prisma as () => Promise<unknown>)()).resolves.toBe(apiMocks.db);
    expect(apiMocks.getDb).toHaveBeenCalledWith({ DB: env.DB });
  });

  it("passes the D1 binding for the browser session check, without building a Prisma client", async () => {
    const binding = { prepare: vi.fn(), batch: vi.fn() };
    const request = new Request("https://spoonjoy.app/api/cook-sessions/recipe-1", {
      headers: { Origin: "https://spoonjoy.app" },
    });
    const env = versionedEnvironment({ DB: binding as unknown as D1Database });

    await worker.fetch(request, env, context());

    // The request sees the binding wrapped for transient-error retries (d1-transient-retry.server.ts):
    // a copy of the environment whose DB forwards to the real binding.
    const [, calledRequest, calledEnv, options] = apiMocks.authenticateApiRequest.mock.calls.at(-1)!;
    expect(calledRequest).toBe(request);
    expect(calledEnv).not.toBe(env);
    expect(calledEnv).toEqual({ ...env, DB: expect.anything() });
    expect(options).toEqual({ d1: calledEnv.DB });
    calledEnv.DB.prepare("SELECT 1");
    expect(binding.prepare).toHaveBeenCalledWith("SELECT 1");
    expect(apiMocks.getDb).not.toHaveBeenCalled();
  });

  it.each([
    ["GET", "/api/cook-sessions/recipe-1", "detail"],
    ["PATCH", "/api/cook-sessions/recipe-1", "patch"],
    ["POST", "/api/cook-sessions/recipe-1/start", "start"],
  ])("serves protocol v1 %s %s when the environment enables it", async (method, path, operation) => {
    cookProtocolHandler.mockClear();
    const request = new Request(`https://spoonjoy.app${path}`, {
      method,
      headers: { Origin: "https://spoonjoy.app" },
    });
    const env = versionedEnvironment({ COOK_SESSION_PROTOCOL: "v1" });

    const response = await worker.fetch(request, env, context());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ state: null });
    expect(response.headers.get("X-Spoonjoy-Worker-Version")).toBe(WORKER_VERSION_ID);
    expect(cookProtocolHandler).toHaveBeenCalledWith(request, env, "user-1", operation, { requireExpectedUser: true });
  });

  it("lets bearer callers leave out the expected-user header", async () => {
    cookProtocolHandler.mockClear();
    apiMocks.authenticateApiRequest.mockResolvedValueOnce(principal("bearer"));
    const request = new Request("https://spoonjoy.app/api/cook-sessions/recipe-1");
    const env = versionedEnvironment({ COOK_SESSION_PROTOCOL: "v1" });

    await worker.fetch(request, env, context());

    expect(cookProtocolHandler).toHaveBeenCalledWith(request, env, "user-1", "detail", { requireExpectedUser: false });
  });

  it.each([
    ["GET", "/api/cook-sessions"],
    ["GET", "/api/cook-sessions/recipe-1/socket"],
    ["DELETE", "/api/cook-sessions/recipe-1"],
    ["POST", "/api/cook-sessions/recipe-1/complete"],
    ["POST", "/api/cook-sessions/recipe-1/abandon"],
    ["POST", "/api/cook-sessions/recipe-1/restart"],
  ])("keeps unimplemented %s %s inert even when protocol v1 is enabled", async (method, path) => {
    cookProtocolHandler.mockClear();
    const response = await worker.fetch(
      new Request(`https://spoonjoy.app${path}`, { method, headers: { Origin: "https://spoonjoy.app" } }),
      versionedEnvironment({ COOK_SESSION_PROTOCOL: "v1" }),
      context(),
    );

    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("1");
    expect(cookProtocolHandler).not.toHaveBeenCalled();
  });

  it.each([
    ["PUT", "/api/cook-sessions/recipe-1"],
    ["GET", "/api/cook-sessions/recipe-1?mode=bad"],
    ["DELETE", "/api/cook-sessions/"],
    ["GET", "/api/cook-sessions/recipe-1/extra"],
    ["POST", "/api/cook-sessions/recipe-1/pause"],
    ["GET", "/api/cook-sessions-bad"],
  ])("returns 404 before authentication for malformed cook route %s %s", async (method, path) => {
    const response = await worker.fetch(
      new Request(`https://spoonjoy.app${path}`, { method }),
      versionedEnvironment(),
      context(),
    );

    expect(response.status).toBe(404);
    expect(apiMocks.getDb).not.toHaveBeenCalled();
    expect(apiMocks.authenticateApiRequest).not.toHaveBeenCalled();
  });

  it.each(["?confirm=1", "?"])("rejects owner DELETE query component %s before authentication", async (suffix) => {
    const namespace = cookSessionNamespace();
    const response = await worker.fetch(
      new Request(`https://spoonjoy.app/api/cook-sessions${suffix}`, { method: "DELETE" }),
      versionedEnvironment({ COOK_SESSIONS: namespace.namespace }),
      context(),
    );

    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "invalid_request",
        message: "Cook session request is invalid.",
        retryable: false,
      },
    });
    expect(apiMocks.getDb).not.toHaveBeenCalled();
    expect(apiMocks.authenticateApiRequest).not.toHaveBeenCalled();
    expect(namespace.idFromName).not.toHaveBeenCalled();
    expect(namespace.get).not.toHaveBeenCalled();
    expect(namespace.fetch).not.toHaveBeenCalled();
  });

  it("rejects a body on owner DELETE after the complete deletion intent without DO access", async () => {
    apiMocks.authenticateApiRequest.mockResolvedValueOnce(principal(
      "bearer",
      ["account:write"],
      {
        credentialId: "account-delete-credential",
        oauthResource: ACCOUNT_DELETE_INTENT_RESOURCE,
      },
    ));
    const namespace = cookSessionNamespace();
    const cancelBody = vi.fn();
    const request = new Request("https://spoonjoy.app/api/cook-sessions", {
      method: "DELETE",
      headers: { Origin: "https://spoonjoy.app" },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("{"));
          controller.enqueue(new TextEncoder().encode("}"));
        },
        cancel: cancelBody,
      }),
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    const response = await worker.fetch(
      request,
      versionedEnvironment({ DB: {} as D1Database, COOK_SESSIONS: namespace.namespace }),
      context(),
    );

    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "invalid_request",
        message: "Cook session request is invalid.",
        retryable: false,
      },
    });
    expect(apiMocks.authenticateApiRequest).toHaveBeenCalledWith(expect.any(Function), request, expect.anything(), { d1: null });
    expect(namespace.idFromName).not.toHaveBeenCalled();
    expect(namespace.get).not.toHaveBeenCalled();
    expect(namespace.fetch).not.toHaveBeenCalled();
    expect(cancelBody).toHaveBeenCalledTimes(1);
  });

  it("rejects an owner DELETE payload when best-effort stream cancellation fails", async () => {
    apiMocks.authenticateApiRequest.mockResolvedValueOnce(principal(
      "bearer",
      ["account:write"],
      {
        credentialId: "account-delete-credential",
        oauthResource: ACCOUNT_DELETE_INTENT_RESOURCE,
      },
    ));
    const namespace = cookSessionNamespace();
    const request = new Request("https://spoonjoy.app/api/cook-sessions", {
      method: "DELETE",
      headers: { Origin: "https://spoonjoy.app" },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("payload"));
        },
        cancel() {
          throw new Error("cancel failed");
        },
      }),
      duplex: "half",
    } as RequestInit & { duplex: "half" });

    const response = await worker.fetch(
      request,
      versionedEnvironment({ DB: {} as D1Database, COOK_SESSIONS: namespace.namespace }),
      context(),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: { code: "invalid_request" } });
    expect(namespace.idFromName).not.toHaveBeenCalled();
    expect(namespace.get).not.toHaveBeenCalled();
    expect(namespace.fetch).not.toHaveBeenCalled();
  });

  it("rejects an owner DELETE when reading its body stream fails", async () => {
    apiMocks.authenticateApiRequest.mockResolvedValueOnce(principal(
      "bearer",
      ["account:write"],
      {
        credentialId: "account-delete-credential",
        oauthResource: ACCOUNT_DELETE_INTENT_RESOURCE,
      },
    ));
    const namespace = cookSessionNamespace();
    const streamError = new Error("read failed");
    const request = new Request("https://spoonjoy.app/api/cook-sessions", {
      method: "DELETE",
      headers: { Origin: "https://spoonjoy.app" },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(streamError);
        },
      }),
      duplex: "half",
    } as RequestInit & { duplex: "half" });

    const response = await worker.fetch(
      request,
      versionedEnvironment({ DB: {} as D1Database, COOK_SESSIONS: namespace.namespace }),
      context(),
    );

    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "invalid_request",
        message: "Cook session request is invalid.",
        retryable: false,
      },
    });
    expect(namespace.idFromName).not.toHaveBeenCalled();
    expect(namespace.get).not.toHaveBeenCalled();
    expect(namespace.fetch).not.toHaveBeenCalled();
  });

  it("accepts an edge-normalized zero-byte owner DELETE stream without DO access", async () => {
    apiMocks.authenticateApiRequest.mockResolvedValueOnce(principal(
      "bearer",
      ["account:write"],
      {
        credentialId: "account-delete-credential",
        oauthResource: ACCOUNT_DELETE_INTENT_RESOURCE,
      },
    ));
    const namespace = cookSessionNamespace();
    const request = new Request("https://spoonjoy.app/api/cook-sessions", {
      method: "DELETE",
      headers: { Origin: "https://spoonjoy.app" },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(0));
          controller.close();
        },
      }),
      duplex: "half",
    } as RequestInit & { duplex: "half" });

    expect(request.body).not.toBeNull();
    const response = await worker.fetch(
      request,
      versionedEnvironment({ DB: {} as D1Database, COOK_SESSIONS: namespace.namespace }),
      context(),
    );

    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("1");
    expect(namespace.idFromName).not.toHaveBeenCalled();
    expect(namespace.get).not.toHaveBeenCalled();
    expect(namespace.fetch).not.toHaveBeenCalled();
  });

  it("reserves exact owner DELETE for a complete bearer deletion-intent principal without Durable Object access", async () => {
    apiMocks.authenticateApiRequest.mockResolvedValueOnce(principal(
      "bearer",
      ["account:write"],
      {
        credentialId: "account-delete-credential",
        oauthResource: ACCOUNT_DELETE_INTENT_RESOURCE,
      },
    ));
    const namespace = cookSessionNamespace();
    const request = new Request("https://spoonjoy.app/api/cook-sessions", {
      method: "DELETE",
      headers: { Origin: "https://spoonjoy.app" },
    });
    const env = versionedEnvironment({
      DB: {} as D1Database,
      COOK_SESSIONS: namespace.namespace,
    });

    const response = await worker.fetch(request, env, context());

    expect(namespace.idFromName).not.toHaveBeenCalled();
    expect(namespace.get).not.toHaveBeenCalled();
    expect(namespace.fetch).not.toHaveBeenCalled();
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Retry-After")).toBe("1");
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "cook_session_protocol_unavailable",
        message: "Cook session protocol is temporarily unavailable.",
        retryable: true,
      },
    });
    expect(apiMocks.authenticateApiRequest).toHaveBeenCalledWith(expect.any(Function), request, env, { d1: null });
  });

  it.each([
    ["missing credentials", null, 401, "authentication_required", "Authentication required."],
    [
      "a session principal",
      principal("session", ["account:write"]),
      403,
      "insufficient_scope",
      "This credential does not include the required cook-session scope.",
    ],
    [
      "a bearer principal without a credential id",
      principal("bearer", ["account:write"], { oauthResource: ACCOUNT_DELETE_INTENT_RESOURCE }),
      403,
      "insufficient_scope",
      "This credential does not include the required cook-session scope.",
    ],
    [
      "a bearer principal without a resource",
      principal("bearer", ["account:write"], { credentialId: "account-delete-credential" }),
      403,
      "insufficient_scope",
      "This credential does not include the required cook-session scope.",
    ],
    [
      "a bearer principal with the wrong resource",
      principal("bearer", ["account:write"], {
        credentialId: "account-delete-credential",
        oauthResource: `${ACCOUNT_DELETE_INTENT_RESOURCE}:wrong`,
      }),
      403,
      "insufficient_scope",
      "This credential does not include the required cook-session scope.",
    ],
    [
      "a bearer principal without account write scope",
      principal("bearer", ["kitchen:write"], {
        credentialId: "account-delete-credential",
        oauthResource: ACCOUNT_DELETE_INTENT_RESOURCE,
      }),
      403,
      "insufficient_scope",
      "This credential does not include the required cook-session scope.",
    ],
  ])("rejects owner DELETE for %s before checking Origin", async (
    _case,
    authenticated,
    status,
    code,
    message,
  ) => {
    apiMocks.authenticateApiRequest.mockResolvedValueOnce(authenticated);
    const namespace = cookSessionNamespace();

    const response = await worker.fetch(
      new Request("https://spoonjoy.app/api/cook-sessions", {
        method: "DELETE",
        headers: { Origin: "https://attacker.example" },
      }),
      versionedEnvironment({ DB: {} as D1Database, COOK_SESSIONS: namespace.namespace }),
      context(),
    );

    expect(namespace.idFromName).not.toHaveBeenCalled();
    expect(namespace.get).not.toHaveBeenCalled();
    expect(namespace.fetch).not.toHaveBeenCalled();
    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toEqual({
      error: { code, message, retryable: false },
    });
  });

  it("checks owner DELETE Origin only after validating the bearer deletion intent", async () => {
    apiMocks.authenticateApiRequest.mockResolvedValueOnce(principal(
      "bearer",
      ["account:write"],
      {
        credentialId: "account-delete-credential",
        oauthResource: ACCOUNT_DELETE_INTENT_RESOURCE,
      },
    ));

    const response = await worker.fetch(
      new Request("https://spoonjoy.app/api/cook-sessions", {
        method: "DELETE",
        headers: { Origin: "https://attacker.example" },
      }),
      versionedEnvironment({ DB: {} as D1Database }),
      context(),
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "origin_forbidden",
        message: "Request origin is not allowed.",
        retryable: false,
      },
    });
  });

  it("fails owner DELETE closed when the public origin is not configured", async () => {
    apiMocks.authenticateApiRequest.mockResolvedValueOnce(principal(
      "bearer",
      ["account:write"],
      {
        credentialId: "account-delete-credential",
        oauthResource: ACCOUNT_DELETE_INTENT_RESOURCE,
      },
    ));
    const namespace = cookSessionNamespace();

    const response = await worker.fetch(
      new Request("https://spoonjoy.app/api/cook-sessions", {
        method: "DELETE",
        headers: { Origin: "https://spoonjoy.app" },
      }),
      versionedEnvironment({
        COOK_SESSIONS: namespace.namespace,
        SPOONJOY_BASE_URL: undefined,
      }),
      context(),
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ error: { code: "origin_forbidden" } });
    expect(namespace.idFromName).not.toHaveBeenCalled();
    expect(namespace.get).not.toHaveBeenCalled();
    expect(namespace.fetch).not.toHaveBeenCalled();
  });

  it("preserves malformed owner DELETE authentication as invalid_request", async () => {
    apiMocks.authenticateApiRequest.mockRejectedValueOnce(
      new apiMocks.ApiAuthError("Malformed Authorization header", 400),
    );
    const namespace = cookSessionNamespace();

    const response = await worker.fetch(
      new Request("https://spoonjoy.app/api/cook-sessions", {
        method: "DELETE",
        headers: { Authorization: "Basic malformed" },
      }),
      versionedEnvironment({ COOK_SESSIONS: namespace.namespace }),
      context(),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "invalid_request",
        message: "Authentication request is invalid.",
        retryable: false,
      },
    });
    expect(namespace.idFromName).not.toHaveBeenCalled();
    expect(namespace.get).not.toHaveBeenCalled();
    expect(namespace.fetch).not.toHaveBeenCalled();
  });

  it("requires an authenticated cook-session principal", async () => {
    apiMocks.authenticateApiRequest.mockResolvedValueOnce(null);

    const response = await worker.fetch(
      new Request("https://spoonjoy.app/api/cook-sessions"),
      versionedEnvironment({ DB: {} as D1Database }),
      context(),
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "authentication_required",
        message: "Authentication required.",
        retryable: false,
      },
    });
  });

  it.each([
    ["GET", "/api/cook-sessions", ["kitchen:write"]],
    ["PATCH", "/api/cook-sessions/recipe-1", ["kitchen:read"]],
  ])("checks bearer scope before origin for %s %s", async (method, path, scopes) => {
    apiMocks.authenticateApiRequest.mockResolvedValueOnce(principal("bearer", scopes));

    const response = await worker.fetch(
      new Request(`https://spoonjoy.app${path}`, {
        method,
        headers: { Origin: "https://attacker.example" },
      }),
      versionedEnvironment({ DB: {} as D1Database }),
      context(),
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "insufficient_scope",
        message: "This credential does not include the required cook-session scope.",
        retryable: false,
      },
    });
  });

  it("checks mutation origin after bearer scope", async () => {
    apiMocks.authenticateApiRequest.mockResolvedValueOnce(principal("bearer", ["kitchen:write"]));

    const response = await worker.fetch(
      new Request("https://spoonjoy.app/api/cook-sessions/recipe-1", {
        method: "PATCH",
        headers: { Origin: "https://attacker.example" },
      }),
      versionedEnvironment({ DB: {} as D1Database }),
      context(),
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "origin_forbidden",
        message: "Request origin is not allowed.",
        retryable: false,
      },
    });
  });

  it("checks mutations against the configured public origin when the transport URL is internal", async () => {
    const request = new Request("https://spoonjoy-internal.workers.dev/api/cook-sessions/recipe-1", {
      method: "PATCH",
      headers: {
        Origin: "https://spoonjoy.app",
        "X-Forwarded-Host": "spoonjoy.app",
      },
    });
    const env = versionedEnvironment({ DB: {} as D1Database });

    const response = await worker.fetch(request, env, context());

    expect(response.status).toBe(503);
    expect(apiMocks.authenticateApiRequest).toHaveBeenCalledWith(expect.any(Function), request, env, { d1: null });
  });

  it.each([undefined, "not a url", "ftp://spoonjoy.app"])(
    "fails mutation origin closed when SPOONJOY_BASE_URL is %s",
    async (baseUrl) => {
      const response = await worker.fetch(
        new Request("https://spoonjoy.app/api/cook-sessions/recipe-1", {
          method: "PATCH",
          headers: { Origin: "https://spoonjoy.app" },
        }),
        versionedEnvironment({ DB: {} as D1Database, SPOONJOY_BASE_URL: baseUrl }),
        context(),
      );

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({ error: { code: "origin_forbidden" } });
    },
  );

  it.each([
    [400, 400, "invalid_request", "Authentication request is invalid."],
    [403, 401, "authentication_required", "Authentication required."],
  ])("normalizes API auth errors with source status %i", async (
    sourceStatus,
    expectedStatus,
    code,
    message,
  ) => {
    apiMocks.authenticateApiRequest.mockRejectedValueOnce(
      new apiMocks.ApiAuthError("auth failed", sourceStatus),
    );

    const response = await worker.fetch(
      new Request("https://spoonjoy.app/api/cook-sessions"),
      versionedEnvironment({ DB: {} as D1Database }),
      context(),
    );

    expect(response.status).toBe(expectedStatus);
    await expect(response.json()).resolves.toEqual({
      error: { code, message, retryable: false },
    });
  });

  it("rethrows non-authentication cook-session failures through server analytics", async () => {
    const error = new Error("database unavailable");
    const env = versionedEnvironment({ DB: {} as D1Database, POSTHOG_KEY: "test-key" });
    const ctx = context();
    apiMocks.authenticateApiRequest.mockRejectedValueOnce(error);
    captureException.mockClear();
    resolvePostHogServerConfig.mockReturnValueOnce({ enabled: true });

    await expect(worker.fetch(
      new Request("https://spoonjoy.app/api/cook-sessions"),
      env,
      ctx,
    )).rejects.toBe(error);

    expect(captureException).toHaveBeenCalledWith(
      { enabled: true },
      {
        error,
        distinctId: "server",
        route: "/api/cook-sessions",
        method: "GET",
      },
    );
  });

  it.each([
    ["path", "/.well-known/spoonjoy-cook-session-bootstrap/extra", "POST", "1", true, ""],
    ["query", "/.well-known/spoonjoy-cook-session-bootstrap?bad=1", "POST", "1", true, ""],
    ["method", "/.well-known/spoonjoy-cook-session-bootstrap", "GET", "1", true, undefined],
    ["mode", "/.well-known/spoonjoy-cook-session-bootstrap", "POST", "0", true, ""],
    ["version", "/.well-known/spoonjoy-cook-session-bootstrap", "POST", "1", false, ""],
    ["binding", "/.well-known/spoonjoy-cook-session-bootstrap", "POST", "1", true, ""],
    ["body", "/.well-known/spoonjoy-cook-session-bootstrap", "POST", "1", true, "not-empty"],
  ])("keeps invalid bootstrap %s requests inert", async (
    _case,
    path,
    method,
    mode,
    includeVersion,
    body,
  ) => {
    const namespace = cookSessionNamespace();
    const env = {
      COOK_SESSION_BOOTSTRAP_MODE: mode,
      COOK_SESSIONS: _case === "binding" ? undefined : namespace.namespace,
      CF_VERSION_METADATA: includeVersion
        ? versionedEnvironment().CF_VERSION_METADATA
        : undefined,
    } as CloudflareEnvironment;
    const response = await worker.fetch(
      new Request(`https://spoonjoy.app${path}`, { method, body }),
      env,
      context(),
    );

    expect(response.status).toBe(404);
    expect(namespace.idFromName).not.toHaveBeenCalled();
    expect(namespace.get).not.toHaveBeenCalled();
    expect(namespace.fetch).not.toHaveBeenCalled();
  });

  it("forwards the exact bootstrap probe and propagates its response", async () => {
    const namespace = cookSessionNamespace();
    const env = versionedEnvironment({
      COOK_SESSION_BOOTSTRAP_MODE: "1",
      COOK_SESSIONS: namespace.namespace,
    });

    const response = await worker.fetch(
      new Request("https://spoonjoy.app/.well-known/spoonjoy-cook-session-bootstrap", {
        method: "POST",
        headers: { "CF-Connecting-IP": "203.0.113.40" },
      }),
      env,
      context(),
    );

    expect(namespace.idFromName).toHaveBeenCalledWith(`bootstrap:${WORKER_VERSION_ID}`);
    expect(namespace.get).toHaveBeenCalledWith(expect.objectContaining({
      toString: expect.any(Function),
    }));
    expect(namespace.fetch).toHaveBeenCalledTimes(1);
    const forwarded = namespace.fetch.mock.calls[0]?.[0] as Request;
    expect(forwarded.url).toBe("https://cook-session.internal/__bootstrap/probe");
    expect(forwarded.method).toBe("POST");
    expect(forwarded.headers.get("X-Spoonjoy-Internal-Probe")).toBe("1");
    expect(forwarded.headers.get("Content-Type")).toBeNull();
    await expect(forwarded.text()).resolves.toBe('{"version":1}');
    expect(response.status).toBe(202);
    expect(response.statusText).toBe("Accepted");
    expect(response.headers.get("Content-Length")).toBeNull();
    expect(response.headers.get("X-Probe-Result")).toBe("ready");
    expect(response.headers.get("X-Spoonjoy-Worker-Version")).toBe(WORKER_VERSION_ID);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      storage: "sqlite",
      residue: 0,
      workerVersionId: WORKER_VERSION_ID,
    });
  });

  it("accepts Cloudflare's empty incoming POST stream without treating it as a request body", async () => {
    const namespace = cookSessionNamespace();
    const request = new Request(
      "https://spoonjoy.app/.well-known/spoonjoy-cook-session-bootstrap",
      {
        method: "POST",
        headers: {
          "CF-Connecting-IP": "203.0.113.44",
          "Content-Length": "0",
        },
      },
    );
    Object.defineProperty(request, "body", {
      value: new ReadableStream({ start(controller) { controller.close(); } }),
    });

    const response = await worker.fetch(
      request,
      versionedEnvironment({
        COOK_SESSION_BOOTSTRAP_MODE: "1",
        COOK_SESSIONS: namespace.namespace,
      }),
      context(),
    );

    expect(response.status).toBe(202);
    expect(namespace.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["content type", { "Content-Type": "application/octet-stream" }],
    ["transfer encoding", { "Transfer-Encoding": "chunked" }],
    ["nonzero content length", { "Content-Length": "1" }],
  ])("rejects a bootstrap request with a declared %s", async (_case, bodyHeaders) => {
    const namespace = cookSessionNamespace();
    const response = await worker.fetch(
      new Request("https://spoonjoy.app/.well-known/spoonjoy-cook-session-bootstrap", {
        method: "POST",
        headers: {
          "CF-Connecting-IP": "203.0.113.45",
          ...bodyHeaders,
        },
      }),
      versionedEnvironment({
        COOK_SESSION_BOOTSTRAP_MODE: "1",
        COOK_SESSIONS: namespace.namespace,
      }),
      context(),
    );

    expect(response.status).toBe(404);
    expect(namespace.fetch).not.toHaveBeenCalled();
  });

  it("rejects a headerless non-empty bootstrap stream without reading it", async () => {
    const namespace = cookSessionNamespace();
    const limiter = { limit: vi.fn(async () => ({ success: true })) };
    const request = new Request(
      "https://spoonjoy.app/.well-known/spoonjoy-cook-session-bootstrap",
      {
        method: "POST",
        headers: { "CF-Connecting-IP": "203.0.113.46" },
      },
    );
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1]));
        controller.close();
      },
    });
    const getReader = vi.spyOn(body, "getReader");
    Object.defineProperty(request, "body", {
      value: body,
    });

    const response = await worker.fetch(
      request,
      versionedEnvironment({
        AUTH_IP_RATE_LIMITER: limiter,
        COOK_SESSION_BOOTSTRAP_MODE: "1",
        COOK_SESSIONS: namespace.namespace,
      }),
      context(),
    );

    expect(response.status).toBe(404);
    expect(getReader).not.toHaveBeenCalled();
    expect(limiter.limit).not.toHaveBeenCalled();
    expect(namespace.idFromName).not.toHaveBeenCalled();
    expect(namespace.fetch).not.toHaveBeenCalled();
  });

  it("rate-limits the public bootstrap probe before Durable Object work", async () => {
    const namespace = cookSessionNamespace();
    const limiter = { limit: vi.fn(async () => ({ success: false })) };
    const response = await worker.fetch(
      new Request("https://spoonjoy.app/.well-known/spoonjoy-cook-session-bootstrap", {
        method: "POST",
        headers: { "CF-Connecting-IP": "203.0.113.41" },
      }),
      versionedEnvironment({
        AUTH_IP_RATE_LIMITER: limiter,
        COOK_SESSION_BOOTSTRAP_MODE: "1",
        COOK_SESSIONS: namespace.namespace,
      }),
      context(),
    );

    expect(response.status).toBe(404);
    expect(limiter.limit).toHaveBeenCalledWith({ key: "cook-session-bootstrap:203.0.113.41" });
    expect(namespace.fetch).not.toHaveBeenCalled();
  });

  it.each(["client IP", "rate limiter"])("fails the public bootstrap probe closed without its %s", async (missing) => {
    const namespace = cookSessionNamespace();
    const response = await worker.fetch(
      new Request("https://spoonjoy.app/.well-known/spoonjoy-cook-session-bootstrap", {
        method: "POST",
        headers: missing === "client IP" ? undefined : { "CF-Connecting-IP": "203.0.113.43" },
      }),
      versionedEnvironment({
        AUTH_IP_RATE_LIMITER: missing === "rate limiter" ? undefined : {
          limit: vi.fn(async () => ({ success: true })),
        },
        COOK_SESSION_BOOTSTRAP_MODE: "1",
        COOK_SESSIONS: namespace.namespace,
      }),
      context(),
    );

    expect(response.status).toBe(404);
    expect(namespace.fetch).not.toHaveBeenCalled();
  });

  it("rejects a declared public bootstrap request body without reading its stream", async () => {
    const namespace = cookSessionNamespace();
    const request = new Request("https://spoonjoy.app/.well-known/spoonjoy-cook-session-bootstrap", {
      method: "POST",
      headers: {
        "CF-Connecting-IP": "203.0.113.42",
        "Content-Length": "1",
      },
    });
    const readBody = vi.spyOn(request, "text").mockRejectedValue(new Error("body must not be read"));
    Object.defineProperty(request, "body", { value: {} as ReadableStream });

    const response = await worker.fetch(
      request,
      versionedEnvironment({
        COOK_SESSION_BOOTSTRAP_MODE: "1",
        COOK_SESSIONS: namespace.namespace,
      }),
      context(),
    );

    expect(response.status).toBe(404);
    expect(readBody).not.toHaveBeenCalled();
    expect(namespace.fetch).not.toHaveBeenCalled();
  });
});
