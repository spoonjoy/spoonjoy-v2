// Deletes and checks QA photos with Cloudflare's API in this process, instead of starting wrangler
// for each request. Wrangler sends the same single request, but takes seconds to start: a Journeys
// part with 132 photos spent over 3 minutes on them while its merge waited (#635).
//
// `withDirectQaR2(runCommand)` answers the cleanup's `wrangler r2 object delete|get … --remote`
// commands itself and passes any other command on. Without a token in the environment (a person
// signed in to wrangler) they still go to wrangler. A failure carries the API's own answer, in the
// words the cleanup already reads: "The specified key does not exist", and wrangler's messages for
// the failures worth trying again (scripts/retry-cloudflare.mjs).

import { QA_R2_BUCKET } from "./script-environment.mjs";

const API = "https://api.cloudflare.com/client/v4";
const REQUEST_TIMEOUT_MS = 30_000;

// Cloudflare allows 1,200 API requests in 5 minutes, which Journeys runs share. One run's photos go
// at full speed; the daily sweep can have thousands, so later requests start at least this far apart,
// which is 600 in 5 minutes.
export const UNPACED_REQUESTS = 400;
export const PACED_GAP_MS = 500;

function qaR2Request(command, args) {
  const [exec, wrangler, r2, object, action, target] = args;
  if (command !== "pnpm" || [exec, wrangler, r2, object].join(" ") !== "exec wrangler r2 object") return null;
  if (!args.includes("--remote") || (action !== "delete" && action !== "get")) return null;
  if (!target.startsWith(`${QA_R2_BUCKET}/`)) return null;
  const segments = target.slice(QA_R2_BUCKET.length + 1).split("/");
  // A URL resolves these to another object's address.
  if (segments.some((segment) => segment === "." || segment === "..")) throw new Error(`Refusing a QA photo key with a relative segment: ${target}`);
  return { method: action === "get" ? "GET" : "DELETE", path: `/r2/buckets/${QA_R2_BUCKET}/objects/${segments.map(encodeURIComponent).join("/")}` };
}

export function withDirectQaR2(runCommand, {
  env = process.env,
  fetchImpl = fetch,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const token = env.CLOUDFLARE_API_TOKEN;
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !accountId) return runCommand;

  let sent = 0;
  let nextStart = 0;
  async function waitForTurn() {
    sent += 1;
    if (sent <= UNPACED_REQUESTS) return;
    const start = Math.max(now(), nextStart);
    nextStart = start + PACED_GAP_MS;
    await sleep(start - now());
  }

  return async (command, args, options) => {
    const request = qaR2Request(command, args);
    if (!request) return await runCommand(command, args, options);
    await waitForTurn();
    const { method, path } = request;
    let response;
    let answer = "";
    try {
      response = await fetchImpl(`${API}/accounts/${accountId}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      // A photo that is still there needs no download to say so.
      if (response.ok) await response.body?.cancel();
      else answer = await response.text();
    } catch (error) {
      throw new Error(`A fetch request failed, likely due to a connectivity issue: ${method} ${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!response.ok) throw new Error(`Failed to fetch ${path} - ${response.status}: ${answer}`);
    return { stdout: "", stderr: "" };
  };
}
