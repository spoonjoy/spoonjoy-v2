import { describe, expect, it } from "vitest";
import { isTestAccountEmail } from "~/domains/platform";

describe("isTestAccountEmail", () => {
  it.each(["codex-e2e-mk-abc@example.com", "codex-smoke-abc@example.com", "CODEX-Smoke-abc@Example.com"])("knows a live test's account, %s", (email) => {
    expect(isTestAccountEmail(email)).toBe(true);
  });

  it.each([
    ["a test of covers", "codex-cover-abc@example.com"],
    ["a person whose name starts the same", "codex-fan@gmail.com"],
    ["another example address", "ari@example.com"],
    ["an address that only holds one", "me+codex-smoke-abc@example.com"],
    ["a longer domain", "codex-smoke-abc@example.com.au"],
    ["a bare prefix", "codex-@example.com"],
  ])("leaves out %s", (_who, email) => {
    expect(isTestAccountEmail(email)).toBe(false);
  });

  it("uses a separate exception for tests of report emails", () => {
    expect(isTestAccountEmail("codex-report-abc@example.com", "report")).toBe(false);
    expect(isTestAccountEmail("CODEX-REPORT-abc@EXAMPLE.COM", "report")).toBe(false);
    expect(isTestAccountEmail("codex-cover-abc@example.com", "report")).toBe(true);
    expect(isTestAccountEmail("codex-report-abc@example.com")).toBe(true);
  });
});
