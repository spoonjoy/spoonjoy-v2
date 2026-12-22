// @vitest-environment node
import type { UserConfig } from "vite";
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
  // lucide-react and arctic mid-build (Journeys part 2, job 157983219306). A build that discovers nothing never asks for
  // the reload; the dev server still discovers as it always has.
  it("discovers no dependency mid-build, as the client's optimizer doesn't, and keeps discovering in the dev server", () => {
    expect(resolved("build").environments?.ssr?.optimizeDeps?.noDiscovery).toBe(true);
    expect(resolved("serve").environments?.ssr?.optimizeDeps?.noDiscovery).toBeFalsy();
  });
});
