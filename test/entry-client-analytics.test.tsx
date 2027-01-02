import React from "react";
import { contactFragment } from "get-the-app";
import { afterEach, describe, expect, it, vi } from "vitest";

type PostHogInitOptions = {
  api_host?: string;
  capture_pageview?: boolean;
  capture_pageleave?: boolean;
  capture_exceptions?: boolean;
  disable_session_recording?: boolean;
  advanced_disable_flags?: boolean;
  autocapture?: boolean;
};

async function importEntryClientWithEnv(env: Record<string, string>) {
  vi.resetModules();
  vi.unstubAllEnvs();

  // The page's address as analytics first sees it.
  const addressAtInit: string[] = [];
  const posthog = { capture: vi.fn(), init: vi.fn((_key: string, _options: PostHogInitOptions) => { addressAtInit.push(window.location.href); }) };
  const hydrateRoot = vi.fn();

  vi.doMock("posthog-js", () => ({
    default: posthog,
  }));
  vi.doMock("@posthog/react", () => ({
    PostHogProvider: ({ children }: { children: React.ReactNode }) => (
      <React.Fragment>{children}</React.Fragment>
    ),
  }));
  vi.doMock("react-dom/client", () => ({
    hydrateRoot,
  }));
  vi.doMock("react-router/dom", () => ({
    HydratedRouter: () => <div data-testid="hydrated-router" />,
  }));

  for (const [key, value] of Object.entries(env)) {
    vi.stubEnv(key, value);
  }

  await import("~/entry.client");

  return { hydrateRoot, posthog, addressAtInit };
}

afterEach(() => {
  vi.doUnmock("posthog-js");
  vi.doUnmock("@posthog/react");
  vi.doUnmock("react-dom/client");
  vi.doUnmock("react-router/dom");
  vi.resetModules();
  vi.unstubAllEnvs();
  window.history.replaceState(null, "", "/");
  document.cookie = "sj_usage_counts=; Path=/; Max-Age=0";
});

describe("client PostHog bootstrap", () => {
  it("skips PostHog initialization when the build-time key is missing or blank", async () => {
    const missing = await importEntryClientWithEnv({
      VITE_POSTHOG_KEY: "",
      VITE_POSTHOG_DISABLED: "",
    });
    expect(missing.posthog.init).not.toHaveBeenCalled();
    expect(missing.hydrateRoot).toHaveBeenCalledWith(document, expect.anything());

    const whitespace = await importEntryClientWithEnv({
      VITE_POSTHOG_KEY: "   ",
      VITE_POSTHOG_DISABLED: "",
    });
    expect(whitespace.posthog.init).not.toHaveBeenCalled();
    expect(whitespace.hydrateRoot).toHaveBeenCalledWith(document, expect.anything());
  });

  it("skips PostHog initialization when the build-time disabled flag is true-ish", async () => {
    const result = await importEntryClientWithEnv({
      VITE_POSTHOG_KEY: "ph_test_key",
      VITE_POSTHOG_DISABLED: "yes",
    });

    expect(result.posthog.init).not.toHaveBeenCalled();
    expect(result.hydrateRoot).toHaveBeenCalledWith(document, expect.anything());
  });

  it("initializes PostHog with the configured host and privacy-preserving options", async () => {
    const result = await importEntryClientWithEnv({
      VITE_POSTHOG_KEY: " ph_test_key ",
      VITE_POSTHOG_HOST: " https://eu.i.posthog.com ",
      VITE_POSTHOG_DISABLED: "false",
    });

    expect(result.posthog.init).toHaveBeenCalledTimes(1);
    const [key, options] = result.posthog.init.mock.calls[0] as [string, PostHogInitOptions];
    expect(key).toBe("ph_test_key");
    expect(options).toMatchObject({
      api_host: "https://eu.i.posthog.com",
      capture_pageview: false,
      capture_pageleave: true,
      capture_exceptions: true,
      disable_session_recording: true,
      advanced_disable_flags: true,
      autocapture: false,
    });
    expect(result.hydrateRoot).toHaveBeenCalledWith(document, expect.anything());
  });

  it("sends the app's action reports to PostHog, and nowhere when analytics is off", async () => {
    const on = await importEntryClientWithEnv({ VITE_POSTHOG_KEY: "ph_test_key", VITE_POSTHOG_DISABLED: "" });
    (await import("~/lib/ouro/action-reports")).startActionReport("recipe-save", { experiment: "save-words", version: "short" })("failed");
    expect(on.posthog.capture.mock.calls).toEqual([
      ["spoonjoy.action", { action: "recipe-save", outcome: "failed", ms: expect.any(Number), experiment: "save-words", version: "short" }],
    ]);

    const off = await importEntryClientWithEnv({ VITE_POSTHOG_KEY: "ph_test_key", VITE_POSTHOG_DISABLED: "yes" });
    (await import("~/lib/ouro/action-reports")).startActionReport("recipe-save")("worked");
    expect(off.posthog.capture).not.toHaveBeenCalled();
  });

  it("never starts PostHog or reports an action in a browser with usage reports turned off", async () => {
    document.cookie = "sj_usage_counts=off; Path=/";
    const result = await importEntryClientWithEnv({ VITE_POSTHOG_KEY: "ph_test_key", VITE_POSTHOG_DISABLED: "" });
    (await import("~/lib/ouro/action-reports")).startActionReport("recipe-save")("worked");

    expect(result.posthog.init).not.toHaveBeenCalled();
    expect(result.posthog.capture).not.toHaveBeenCalled();
    expect(result.hydrateRoot).toHaveBeenCalledWith(document, expect.anything());
  });

  it("takes an invited person's address out of the link before PostHog starts, and keeps it for the page", async () => {
    window.history.replaceState(null, "", `/android#${contactFragment("friend@example.com")}`);
    const result = await importEntryClientWithEnv({ VITE_POSTHOG_KEY: "ph_test_key", VITE_POSTHOG_DISABLED: "" });

    expect(result.addressAtInit).toEqual([`${window.location.origin}/android`]);
    const { takeLinkContact } = await import("~/domains/platform");
    expect(takeLinkContact()).toBe("friend@example.com");
  });
});
