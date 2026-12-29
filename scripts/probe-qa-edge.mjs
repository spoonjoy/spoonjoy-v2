#!/usr/bin/env node
import { readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function probePaths(names) {
  const assets = names.filter((name) => /^[^./][^/]*\.[A-Za-z0-9]+$/.test(name)).sort().slice(0, 3);
  return ["/login", "/photos/samples/covers/squash-soup.jpg?w=256", ...assets.map((name) => `/assets/${name}`)];
}

export async function probeEdge({
  baseUrl,
  paths,
  fetchImpl = fetch,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = console.log,
  durationMs = 120_000,
  intervalMs = 5_000,
}) {
  const started = now();
  let samples = 0;
  let missing = 0;
  let errors = 0;
  log(`QA edge probe started ${new Date(started).toISOString()}`);
  do {
    await Promise.all(paths.map(async (path) => {
      try {
        const response = await fetchImpl(`${baseUrl}${path}`, {
          headers: { connection: "close" },
          redirect: "manual",
          signal: AbortSignal.timeout(5_000),
        });
        samples += 1;
        if (response.status === 404) {
          missing += 1;
          const csp = response.headers.has("content-security-policy") || response.headers.has("content-security-policy-report-only");
          log(`QA edge probe ${new Date(now()).toISOString()} ${path} 404 cf-ray ${response.headers.get("cf-ray") || "none"} app-csp ${csp ? "yes" : "no"}`);
        }
        await response.body?.cancel();
      } catch {
        errors += 1;
      }
    }));
    log(`QA edge probe ${new Date(now()).toISOString()}: samples ${samples}, 404s ${missing}, errors ${errors}`);
    const remaining = durationMs - (now() - started);
    if (remaining <= 0) break;
    await sleep(Math.min(intervalMs, remaining));
  } while (now() - started < durationMs);
  log(`QA edge probe finished ${new Date(now()).toISOString()}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  probeEdge({
    baseUrl: process.env.SPOONJOY_JOURNEYS_BASE_URL,
    paths: probePaths(readdirSync("build/client/assets")),
  }).catch((error) => console.log(`QA edge probe stopped: ${error.message}`));
}
