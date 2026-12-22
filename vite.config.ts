import { cloudflare } from "@cloudflare/vite-plugin";
import { reactRouter } from "@react-router/dev/vite";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { defineConfig, type Plugin } from "vite";
import { shouldLogRollupBuildMessage } from "./scripts/build-output-hygiene";

const appDirectory = new URL("./app", import.meta.url).pathname;
const componentsDirectory = new URL("./app/components", import.meta.url).pathname;
const prismaWasmClient = new URL("./node_modules/.prisma/client/wasm.js", import.meta.url).pathname;
const serverPostHogReactShim = new URL("./app/lib/posthog-react.server-shim.ts", import.meta.url).pathname;

type RequestInitWithDuplex = RequestInit & { duplex: "half" };

const TURBO_STREAM_NULL = -5;
const TURBO_STREAM_UNDEFINED = -7;
const TURBO_STREAM_HOLE = -1;
const devWranglerVars = wranglerVars();

function stringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

function wranglerVars(): Record<string, string> {
  try {
    const config = JSON.parse(readFileSync(new URL("./wrangler.json", import.meta.url), "utf8")) as { vars?: unknown };
    return stringRecord(config.vars);
  } catch {
    return {};
  }
}

function firstHeader(value: string | string[] | undefined, fallback: string): string {
  if (Array.isArray(value)) return value[0] ?? fallback;
  return value ?? fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function decodeTurboStreamJson(text: string): unknown {
  const firstLine = text.split("\n").find((line) => line.trim().length > 0);
  if (!firstLine) throw new SyntaxError("Missing single-fetch body.");
  const values = JSON.parse(firstLine) as unknown[];
  if (!Array.isArray(values)) throw new SyntaxError("Invalid single-fetch body.");
  const hydrated = new Map<number, unknown>();

  function hydrate(index: number): unknown {
    if (index === TURBO_STREAM_NULL) return null;
    if (index === TURBO_STREAM_UNDEFINED) return undefined;
    if (hydrated.has(index)) return hydrated.get(index);

    const value = values[index];
    if (!value || typeof value !== "object") {
      hydrated.set(index, value);
      return value;
    }

    if (Array.isArray(value)) {
      if (typeof value[0] === "string") {
        throw new SyntaxError("Unsupported single-fetch value type.");
      }
      const array: unknown[] = [];
      hydrated.set(index, array);
      value.forEach((item, itemIndex) => {
        if (typeof item === "number" && item !== TURBO_STREAM_HOLE) {
          array[itemIndex] = hydrate(item);
        }
      });
      return array;
    }

    const object: Record<string, unknown> = {};
    hydrated.set(index, object);
    for (const [keyIndex, valueIndex] of Object.entries(value)) {
      const key = String(hydrate(Number(keyIndex.slice(1))));
      object[key] = hydrate(valueIndex as number);
    }
    return object;
  }

  return hydrate(0);
}

function mcpResourceMetadataUrl(url: URL): string {
  const origin = new URL(process.env.SPOONJOY_BASE_URL ?? devWranglerVars.SPOONJOY_BASE_URL ?? url.origin).origin;
  return `${origin}/.well-known/oauth-protected-resource/mcp`;
}

function webRequestFromNode(req: IncomingMessage, url: URL): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
    } else if (value !== undefined) {
      headers.set(name, value);
    }
  }

  const init: RequestInitWithDuplex = {
    method: req.method ?? "GET",
    headers,
    body: Readable.toWeb(req) as ReadableStream<Uint8Array>,
    duplex: "half",
  };
  return new Request(url, init);
}

async function writeWebResponse(res: ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status;
  res.statusMessage = response.statusText;
  response.headers.forEach((value, key) => res.setHeader(key, value));

  if (!response.body) {
    res.end();
    return;
  }

  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
    res.end();
  } catch (error) {
    res.destroy(error instanceof Error ? error : new Error(String(error)));
  }
}

async function normalizeMcpDataResponse(response: Response, url: URL): Promise<Response> {
  if (!response.headers.get("Content-Type")?.includes("text/x-script")) {
    return response;
  }

  const decoded = decodeTurboStreamJson(await response.text());
  const payload = isRecord(decoded) && "data" in decoded ? decoded.data : decoded;
  const headers = new Headers(response.headers);
  headers.set("Content-Type", "application/json");
  headers.delete("Content-Length");
  headers.delete("X-Remix-Response");
  if (response.status === 401 && !headers.has("WWW-Authenticate")) {
    headers.set("WWW-Authenticate", `Bearer resource_metadata="${mcpResourceMetadataUrl(url)}"`);
  }

  return new Response(JSON.stringify(payload), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

// The Worker (the "ssr" environment) gets a stand-in for `@posthog/react`: components only
// use the PostHog client in effects and event handlers, which run in the browser, and the
// real package would bring all of `posthog-js` into every cold start. The browser build
// keeps the real package.
export function serverPostHogReactShimPlugin(): Plugin {
  return {
    name: "spoonjoy-server-posthog-react-shim",
    enforce: "pre",
    applyToEnvironment: (environment) => environment.name === "ssr",
    resolveId(id) {
      return id === "@posthog/react" ? serverPostHogReactShim : null;
    },
  };
}

function mcpPostDevMiddleware(): Plugin {
  return {
    name: "spoonjoy-mcp-post-dev-middleware",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const method = req.method?.toUpperCase();
        if (method !== "POST" || !req.url) {
          next();
          return;
        }

        const host = firstHeader(req.headers.host, "localhost:5173");
        const proto = firstHeader(req.headers["x-forwarded-proto"], "http");
        const url = new URL(req.url, `${proto}://${host}`);
        if (url.pathname !== "/mcp") {
          next();
          return;
        }

        try {
          const dataUrl = new URL("/mcp.data", url);
          const response = await normalizeMcpDataResponse(
            await fetch(webRequestFromNode(req, dataUrl)),
            dataUrl,
          );
          await writeWebResponse(res, response);
        } catch (error) {
          next(error);
        }
      });
    },
  };
}

// Baked into the bundle as `__SPOONJOY_SOURCE_SHA__` so the running Worker can
// report the exact git commit it was built from on `/api/v1/health`. Prefer a
// CI/deploy-provided commit ref, fall back to the local checkout's HEAD, and
// degrade to "unknown" (the server normalizes anything non-40-hex to "unknown").
function resolveSourceSha(): string {
  const fromEnv =
    process.env.SPOONJOY_SOURCE_SHA ??
    process.env.WORKERS_CI_COMMIT_SHA ??
    process.env.CF_PAGES_COMMIT_SHA ??
    process.env.GITHUB_SHA;
  if (fromEnv && /^[0-9a-f]{40}$/i.test(fromEnv.trim())) {
    return fromEnv.trim().toLowerCase();
  }
  try {
    return execSync("git rev-parse HEAD", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .trim()
      .toLowerCase();
  } catch {
    return "unknown";
  }
}

// Outside production, Base UI warns when a `render` prop is a function whose name starts with an
// uppercase letter. Minifying can rename HX NumberField's `unlabelled` stepper render function to
// such a name ("St"), and a build made with NODE_ENV=development, as CI's e2e job makes, then
// fails its console gate. Function names are kept in those builds until HX passes an anonymous
// function (ourostack/ouro-ui#180); a production build, where Base UI never warns, is unchanged.
export function keepsFunctionNames(nodeEnv: string | undefined): boolean {
  return nodeEnv !== undefined && nodeEnv !== "production";
}

// The security policy allows fonts only from the app's own origin (font-src 'self'), and Vite
// would otherwise turn font files under 4 KB into data: URLs that the policy blocks. Every font
// stays a file under /assets/; other assets keep Vite's default.
export function inlinesAsset(filePath: string): false | undefined {
  return /\.woff2?$/.test(filePath) ? false : undefined;
}

/** Dependencies the Worker's optimizer bundles before it starts, so it finds none of them mid-build. */
export const SSR_PREBUNDLED = ["lucide-react"] as const;

/**
 * Turns the Worker optimizer's discovery off in the dev server React Router's build runs to read its routes. That server
 * has no WebSocket, so a dependency found late there asks for a reload @cloudflare/vite-plugin can't send, and the build
 * fails (spoonjoy-v2#739; lucide-react and arctic in job 157983219306). React Router loads this config again with
 * command "build" for that server, and Cloudflare's config hook turns the Worker's discovery on; this hook runs after
 * every config hook, so it has the last word. A dev server started for development keeps discovering.
 */
export function workerDiscoveryOffInBuild(command: "build" | "serve"): Plugin {
  return {
    name: "spoonjoy:worker-discovery-off-in-build",
    configEnvironment(name) {
      return name === "ssr" && command === "build" ? { optimizeDeps: { noDiscovery: true } } : undefined;
    },
  };
}

export default defineConfig(({ command }) => ({
  esbuild: { keepNames: keepsFunctionNames(process.env.NODE_ENV) },
  define: {
    __SPOONJOY_SOURCE_SHA__: JSON.stringify(resolveSourceSha()),
  },
  plugins: [
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    workerDiscoveryOffInBuild(command),
    serverPostHogReactShimPlugin(),
    mcpPostDevMiddleware(),
    reactRouter(),
  ],
  optimizeDeps: command === "build" ? { noDiscovery: true, include: [] } : undefined,
  // React Router's build runs a dev server with no WebSocket. When the Worker's optimizer finds
  // lucide-react late there, it asks for a reload that @cloudflare/vite-plugin can't send, and the
  // build fails (spoonjoy-v2#739). Optimizing it up front leaves it nothing to find, and
  // workerDiscoveryOffInBuild stops it looking for anything else.
  environments: { ssr: { optimizeDeps: { include: [...SSR_PREBUNDLED] } } },
  build: {
    assetsInlineLimit: inlinesAsset,
    rollupOptions: {
      onLog(level, log, defaultHandler) {
        if (shouldLogRollupBuildMessage(level, log)) {
          defaultHandler(level, log);
        }
      },
    },
  },
  resolve: {
    alias: {
      "@": componentsDirectory,
      "~": appDirectory,
      // Prisma edge runtime alias for Cloudflare Workers
      ".prisma/client/default": prismaWasmClient,
    },
  },
}));
