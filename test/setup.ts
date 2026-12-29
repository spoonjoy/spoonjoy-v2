// Register tsconfig-paths to resolve TypeScript path aliases in require() calls
import { register } from "tsconfig-paths";
import { fileURLToPath } from "url";
import path from "path";
import Module from "module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const baseUrl = path.resolve(__dirname, "..");

// Use tsconfig-paths' matchPath to resolve aliases
import { createMatchPath } from "tsconfig-paths";

// Without `false`, tsconfig-paths also looks up a package's bare name in the repository root, where
// "wrangler" is wrangler.json rather than the package.
const matchPath = createMatchPath(baseUrl, {
  "~/*": ["app/*"],
  "@/*": ["app/components/*"],
}, undefined, false);

import fs from "fs";

// Patch Module._resolveFilename to handle aliases
const originalResolveFilename = (Module as any)._resolveFilename;
const extensions = [".ts", ".tsx", ".js", ".jsx", ".json"];

(Module as any)._resolveFilename = function (request: string, parent: any, isMain: boolean, options: any) {
  // Try to match the path using tsconfig-paths
  const matched = matchPath(request, undefined, undefined, extensions);
  if (matched) {
    // matchPath returns path without extension, try to find the actual file
    for (const ext of extensions) {
      const fullPath = matched + ext;
      if (fs.existsSync(fullPath)) {
        return fullPath;
      }
    }
    // If file exists without extension (e.g., index)
    if (fs.existsSync(matched)) {
      return matched;
    }
  }
  return originalResolveFilename.call(this, request, parent, isMain, options);
};

import "@testing-library/jest-dom";
import { configure } from "@testing-library/react";

// The recipe page holds its printed copy, hidden on screen by print CSS that jsdom doesn't apply. Text queries skip it,
// as a person reading the screen does; tests that read the printed copy say so.
configure({ defaultIgnore: "script, style, [data-testid='recipe-print-page'] *" });
import "./warning-policy";
import { vi, afterAll, beforeAll, expect } from "vitest";
import { refuseLongLikePatterns } from "./helpers/d1-like";
import React from "react";

afterAll(async () => {
  if (typeof document === "undefined") return;
  const { letGoOfAll } = await vi.importActual<typeof import("~/lib/pressed-controls")>("~/lib/pressed-controls");
  letGoOfAll();
});

// A page that keeps a new link or token asks the server whose account the tab is (app/lib/one-time-value.ts). A page
// test has no server, so by default that gets no answer; a test about the account stubs `fetch` itself.
if (typeof document !== "undefined") {
  const send = globalThis.fetch;
  globalThis.fetch = (input, init) => (input === "/api/v1/me" ? Promise.resolve(new Response(null, { status: 503 })) : send(input, init));
}

// happy-dom does not compile the app's Tailwind stylesheet. Supply its installed base
// token here; CI's Ouro browser projects load the actual stylesheet and check the theme.
beforeAll(() => {
  if (typeof document !== "undefined") document.documentElement.style.setProperty("--ouro-layer", "50");
});

// Ouro's Tooltip loads its popup the first time a trigger is hovered. Left to a test, that load can
// finish after the test's act() scopes (React's "A suspended resource finished loading" warning,
// which fails the warning gate), so each file loads it here, inside act().
beforeAll(async () => {
  if (typeof document === 'undefined') return;
  const [{ act, fireEvent, render }, { Tooltip }] = await Promise.all([import('@testing-library/react'), import('~/components/ouro/tooltip/tooltip')]);
  const { getByRole, unmount } = render(React.createElement(Tooltip, { content: 'Load' }, React.createElement('button', null, 'Load')));
  await act(async () => {
    fireEvent.pointerEnter(getByRole('button'));
    await import('~/components/ouro/tooltip/tooltip-lazy');
  });
  unmount();
});

// Mock Motion's Reorder components to render children directly in tests
// This is needed because Reorder.Group and Reorder.Item have complex animation
// logic that doesn't work well with happy-dom
//
// LazyMotion gets its features synchronously: the app loads them from a separate chunk after the
// first render, and in a test that load would land after the render's act() scope and fail the
// warning gate. test/components/motion/lazy-motion.test.tsx uses the real module to test the
// lazy load itself.
vi.mock('motion/react', async () => {
  const actual = await vi.importActual<typeof import('motion/react')>('motion/react');
  return {
    ...actual,
    LazyMotion: ({ features, ...props }: React.ComponentProps<typeof actual.LazyMotion>) =>
      React.createElement(actual.LazyMotion, { ...props, features: typeof features === 'function' ? actual.domMax : features }),
    Reorder: {
      Group: ({ children, className }: { children: React.ReactNode; className?: string }) =>
        React.createElement('div', { className }, children),
      Item: ({ children }: { children: React.ReactNode }) =>
        React.createElement('div', null, children),
    },
  };
});

// Prisma talks to the test database through better-sqlite3, the same SQLite library the D1 test
// binding (test/helpers/sqlite-d1.ts) uses, instead of through its own engine's SQLite. SQLite's
// POSIX locks are per process and per library: two libraries with one file open in one process
// do not see each other's locks, and one could delete a journal the other still needed
// ("disk I/O error", SQLITE_IOERR_DELETE_NOENT). One library keeps every connection in the
// process on one lock table. Timestamps keep the engine's integer-millisecond storage.
vi.mock('@prisma/client', async () => {
  const actual = await vi.importActual<typeof import('@prisma/client')>('@prisma/client');
  const { PrismaBetterSQLite3 } = await import('@prisma/adapter-better-sqlite3');
  type Options = NonNullable<ConstructorParameters<typeof actual.PrismaClient>[0]>;
  class TestPrismaClient extends actual.PrismaClient {
    constructor(options: Options = {}) {
      super(options.adapter ? options : { ...options, adapter: testDatabaseAdapter(PrismaBetterSQLite3) });
    }
  }
  return { ...actual, PrismaClient: TestPrismaClient };
});

function testDatabaseAdapter(Adapter: typeof import('@prisma/adapter-better-sqlite3').PrismaBetterSQLite3) {
  const url = process.env.DATABASE_URL ?? '';
  if (!url.startsWith('file:')) throw new Error(`The test database URL is not a file URL: ${url}`);
  const path = url.slice('file:'.length).split('?')[0];
  // The engine waited up to 60 s for a lock (socket_timeout=60 in workerDatabaseUrl).
  return takingDatabaseTurns(new Adapter({ url: path, timeout: 60_000 }, { timestampFormat: 'unixepoch-ms' }));
}

type TestAdapterFactory = InstanceType<typeof import('@prisma/adapter-better-sqlite3').PrismaBetterSQLite3>;
type TestAdapter = Awaited<ReturnType<TestAdapterFactory['connect']>>;
type TestTransaction = Awaited<ReturnType<TestAdapter['startTransaction']>>;

// better-sqlite3 waits for a lock synchronously, which stops the event loop. When one client has
// written inside a transaction and is awaiting anything (a timer, a test's race hook), another
// client's write in the same process would block the thread until the busy timeout, and the first
// could never commit. So every client waits its turn here, asynchronously: a statement outside a
// transaction takes the turn while it runs, a transaction holds it from BEGIN to commit or rollback,
// and a client already holding the turn runs its own statements as before.
const databaseTurn = (() => {
  let holder: object | null = null;
  let depth = 0;
  const waiting: Array<() => void> = [];
  function tryAcquire(owner: object) {
    if (holder !== null && holder !== owner) return false;
    holder = owner;
    depth += 1;
    return true;
  }
  async function acquire(owner: object) {
    while (!tryAcquire(owner)) await new Promise<void>((resolve) => waiting.push(resolve));
  }
  function release(owner: object) {
    if (holder !== owner) return;
    depth -= 1;
    if (depth === 0) {
      holder = null;
      for (const resolve of waiting.splice(0)) resolve();
    }
  }
  // A statement whose turn is free starts at once, without a single extra await, so a test with one
  // client keeps exactly the statement order it had before turns existed (login-session-version
  // fires an update mid-login and relies on it reaching the database first).
  function run<T>(owner: object, task: () => Promise<T>): Promise<T> {
    const start = () => {
      let pending: Promise<T>;
      try {
        pending = task();
      } catch (error) {
        release(owner);
        return Promise.reject(error);
      }
      return pending.finally(() => release(owner));
    };
    return tryAcquire(owner) ? start() : acquire(owner).then(start);
  }
  return { tryAcquire, acquire, release, run };
})();

function takingDatabaseTurns(factory: TestAdapterFactory): TestAdapterFactory {
  const turns = (adapter: TestAdapter): TestAdapter => {
    const owner = {};
    return Object.assign(Object.create(adapter) as TestAdapter, {
      queryRaw: (query: Parameters<TestAdapter['queryRaw']>[0]) => databaseTurn.run(owner, () => adapter.queryRaw(query)),
      executeRaw: (query: Parameters<TestAdapter['executeRaw']>[0]) => databaseTurn.run(owner, () => adapter.executeRaw(query)),
      executeScript: (script: string) => databaseTurn.run(owner, () => adapter.executeScript(script)),
      async startTransaction(isolationLevel?: Parameters<TestAdapter['startTransaction']>[0]): Promise<TestTransaction> {
        if (!databaseTurn.tryAcquire(owner)) await databaseTurn.acquire(owner);
        let transaction: TestTransaction;
        try {
          transaction = await adapter.startTransaction(isolationLevel);
        } catch (error) {
          databaseTurn.release(owner);
          throw error;
        }
        let ended = false;
        const end = () => {
          if (!ended) {
            ended = true;
            databaseTurn.release(owner);
          }
        };
        return Object.assign(Object.create(transaction) as TestTransaction, {
          commit: () => transaction.commit().finally(end),
          rollback: () => transaction.rollback().finally(end),
        });
      },
    });
  };
  // Each connection's LIKE refuses a pattern over D1's 50 bytes, as D1 does (test/helpers/d1-like.ts).
  const withD1Like = (adapter: TestAdapter): TestAdapter => {
    refuseLongLikePatterns((adapter as unknown as { client: import('better-sqlite3').Database }).client);
    return adapter;
  };
  return Object.assign(Object.create(factory) as TestAdapterFactory, {
    connect: async () => turns(withD1Like(await factory.connect())),
    connectToShadowDb: async () => turns(await factory.connectToShadowDb()),
  });
}

// Extend toBeDisabled to also check aria-disabled for better accessibility testing
// This allows buttons with aria-disabled="true" (but no native disabled) to pass toBeDisabled()
// which is important for buttons that should remain in tab order while appearing disabled
expect.extend({
  toBeDisabled(element: HTMLElement) {
    // First check native disabled
    const hasNativeDisabled = element.hasAttribute('disabled');
    // Also check aria-disabled="true"
    const hasAriaDisabled = element.getAttribute('aria-disabled') === 'true';
    const isInDisabledFieldset = element.closest('fieldset[disabled]') !== null;

    const isDisabled = hasNativeDisabled || hasAriaDisabled || isInDisabledFieldset;

    return {
      pass: isDisabled,
      message: () => {
        const is = isDisabled ? 'is' : 'is not';
        return `expected element to ${this.isNot ? 'not ' : ''}be disabled, but it ${is} disabled`;
      },
    };
  },
});
import { mockAnimationsApi } from "jsdom-testing-mocks";
import { getLocalDb } from "~/lib/db.server";
import { prepareWorkerDb, workerDatabaseUrl } from "./support/worker-db";

// Mock animations API for HeadlessUI components when a DOM is available.
if (typeof window !== "undefined") {
  mockAnimationsApi();
}

// Mock ResizeObserver for HeadlessUI virtual components
class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
global.ResizeObserver = MockResizeObserver;

// happy-dom has no document.fonts (FontFaceSet), which HX's Pagination reads to measure again when a
// font finishes loading; here every font has already loaded and none ever starts.
if (typeof document !== "undefined" && !("fonts" in document)) {
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { ready: Promise.resolve(), addEventListener() {}, removeEventListener() {} },
  });
}

// happy-dom has no Element.checkVisibility or Document.getAnimations, which HX's Inspector (X-ray)
// reads to skip hidden components and wait for the page to settle; here every element is visible
// and nothing is moving.
if (typeof Element !== "undefined" && typeof Element.prototype.checkVisibility !== "function") {
  Object.defineProperty(Element.prototype, "checkVisibility", { configurable: true, value: () => true });
}
if (typeof document !== "undefined" && typeof document.getAnimations !== "function") {
  Object.defineProperty(document, "getAnimations", { configurable: true, value: () => [] });
}
// happy-dom leaves window.visualViewport undefined, where a browser without one reports null; HX
// TabBar reads null as "no visual viewport" and watches focus alone for the keyboard.
if (typeof window !== "undefined" && window.visualViewport === undefined) {
  Object.defineProperty(window, "visualViewport", { configurable: true, value: null });
}

// Mock window.confirm for browser confirm dialogs in tests
// Returns true by default to allow forms to submit
global.confirm = vi.fn(() => true);

// Mock environment variables
// Anchored to this checkout's prisma/test.db, the file test/helpers/sqlite-d1.ts also opens
// (through workerDbPath). A relative "file:./test.db" resolves against the generated client's
// schema path, so worktrees sharing one node_modules would otherwise share one database and
// delete each other's rows. In a parallel run, each worker process gets its own copy of a
// snapshot of that file instead (test/support/worker-db.ts): per checkout, then per process.
process.env.DATABASE_URL = workerDatabaseUrl(prepareWorkerDb());
process.env.SESSION_SECRET = "test-secret";

// Mock Cloudflare context
global.cloudflare = {
  env: {},
  cf: {},
  ctx: {
    waitUntil: vi.fn(),
    passThroughOnException: vi.fn(),
  },
} as any;

// Clean database before all tests
beforeAll(async () => {
  const db = await getLocalDb();

  // Delete all data in the correct order to respect foreign key constraints.
  // Tables must exist before tests run — ensured by `prisma db push` in CI
  // and by running `pnpm prisma:push` locally (see README / DEPLOY.md).
  await db.notificationPreference.deleteMany({});
  await db.recipeView.deleteMany({});
  await db.savedRecipe.deleteMany({});
  await db.notificationEvent.deleteMany({});
  await db.nativePushDevice.deleteMany({});
  await db.pushSubscription.deleteMany({});
  await db.shoppingListItem.deleteMany({});
  await db.shoppingList.deleteMany({});
  await db.stepOutputUse.deleteMany({});
  await db.ingredient.deleteMany({});
  await db.recipeStep.deleteMany({});
  await db.recipeInCookbook.deleteMany({});
  await db.cookbook.deleteMany({});
  await db.recipe.updateMany({ data: { activeCoverId: null, sourceRecipeId: null } });
  await db.recipeCover.deleteMany({});
  await db.recipeSpoon.deleteMany({});
  await db.recipe.deleteMany({});
  await db.ingredientRef.deleteMany({});
  await db.unit.deleteMany({});
  await db.agentConnectionRequest.deleteMany({});
  await db.nativeSyncTombstone.deleteMany({});
  await db.apiMutationTombstone.deleteMany({});
  await db.apiIdempotencyKey.deleteMany({});
  await db.oAuthRefreshLineage.deleteMany({});
  await db.oAuthTokenIssuance.deleteMany({});
  await db.oAuthGrant.deleteMany({});
  await db.apiCredential.deleteMany({});
  await db.imageGenLedger.deleteMany({});
  await db.imageGenDailyBudget.deleteMany({});
  await db.oAuthAuthCode.deleteMany({});
  await db.oAuthRefreshToken.deleteMany({});
  await db.oAuthClient.deleteMany({});
  await db.userCredential.deleteMany({});
  await db.oAuth.deleteMany({});
  await db.user.deleteMany({});
});


// Random test text never spells a word the objectionable-content filter rejects.
import "./support/random-test-text";
