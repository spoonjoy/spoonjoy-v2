// @vitest-environment node
import { loadConfigFromFile, resolveConfig, type Plugin, type PluginOption, type UserConfig } from "vite";
import { describe, expect, it } from "vitest";
import config from "../vite.config";

const resolved = (command: "build" | "serve") =>
  (config as (env: { command: "build" | "serve"; mode: string }) => UserConfig)({ command, mode: "production" });

describe("the Worker's dependency optimizer (spoonjoy-v2#739)", () => {
  it("bundles lucide-react up front in both the build and the dev server, so it can't find it mid-build", () => {
    for (const command of ["build", "serve"] as const) {
      expect(resolved(command).environments?.ssr?.optimizeDeps?.include).toContain("lucide-react");
    }
  });

  // Pre-bundling one dependency was not enough: a merge group's build failed the same way when the optimizer found
  // lucide-react and arctic mid-build (Journeys part 2, job 157983219306). A build whose optimizer discovers nothing never
  // asks for the reload. @cloudflare/vite-plugin's config hook turns the Worker's discovery on (noDiscovery: false), so
  // this reads the setting every plugin leaves, not the config file's own.
  it("discovers no dependency in the dev server React Router's build runs, after Cloudflare's plugin turns discovery on", async () => {
    expect((await workerOptimizer("build")).noDiscovery).toBe(true);
  }, 60_000);

  it("keeps discovering in a dev server started for development", async () => {
    expect((await workerOptimizer("serve")).noDiscovery).toBe(false);
  }, 60_000);
});

async function flatPlugins(options: readonly PluginOption[]): Promise<Plugin[]> {
  const plugins: Plugin[] = [];
  for (const option of options) {
    const value = await option;
    if (Array.isArray(value)) plugins.push(...(await flatPlugins(value)));
    else if (value) plugins.push(value as Plugin);
  }
  return plugins;
}

/**
 * The Worker environment's optimizer as a dev server resolves it with every plugin's hooks, from this config loaded for
 * `command`. React Router's build loads the config file again with command "build" and runs it as a child dev server,
 * without React Router's own plugins (@react-router/dev vite/plugin.ts, childCompilerConfigFile); they are left out
 * here the same way.
 */
async function workerOptimizer(command: "build" | "serve") {
  const loaded = await loadConfigFromFile({ command, mode: "production" }, "vite.config.ts", undefined, "silent");
  if (!loaded) throw new Error("vite.config.ts did not load");
  const plugins = (await flatPlugins(loaded.config.plugins ?? [])).filter((plugin) => !plugin.name.startsWith("react-router"));
  const resolvedConfig = await resolveConfig({ ...loaded.config, configFile: false, envFile: false, logLevel: "silent", plugins }, "serve");
  const worker = resolvedConfig.environments.ssr;
  if (!worker) throw new Error("vite.config.ts has no Worker environment named ssr");
  return worker.optimizeDeps;
}
