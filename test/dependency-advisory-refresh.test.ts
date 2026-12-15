import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadAdvisoryAllowlist } from "../scripts/advisory-scan";

const projectRoot = process.cwd();
const packageJson = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8"));
const allowlist = JSON.parse(readFileSync(join(projectRoot, "security/advisory-allowlist.json"), "utf8"));

describe("dependency advisory refresh contract", () => {
  it("pins the conservative compatible direct dependency upgrades", () => {
    expect(packageJson.dependencies).toMatchObject({
      "@posthog/react": "1.10.4",
      "@react-router/cloudflare": "7.18.5",
      "@react-router/dev": "7.18.5",
      "@react-router/node": "7.18.5",
      "posthog-js": "1.418.10",
      "react-router": "7.18.5",
    });
    expect(packageJson.devDependencies).toMatchObject({
      "@storybook/addon-a11y": "10.6.2",
      "@storybook/addon-docs": "10.6.2",
      "@storybook/addon-onboarding": "10.6.2",
      "@storybook/addon-themes": "10.6.2",
      "@storybook/addon-vitest": "10.6.2",
      "@storybook/react-vite": "10.6.2",
      "happy-dom": "21.0.4",
      "storybook": "10.6.2",
      "vite": "7.3.7",
      // 4.1.12 patches @vitest/mocker's GHSA-qxg6-89mg-rqv8 and GHSA-xp26-3454-mjgp.
      "vitest": "4.1.12",
      "@vitest/ui": "4.1.12",
      "@vitest/coverage-istanbul": "4.1.12",
      "@vitest/coverage-v8": "4.1.12",
      "@vitest/browser-playwright": "4.1.12",
    });
  });

  it("locks the patched Vitest mocker, and allows only picomatch's unfixed, tooling-only ReDoS", () => {
    const lock = readFileSync(join(projectRoot, "pnpm-lock.yaml"), "utf8");
    const mockers = [...new Set(lock.match(/^  '?@vitest\/mocker@[^:(']+/gm) ?? [])];
    expect(mockers.map((entry) => entry.replace(/^  '?/, ""))).toEqual(["@vitest/mocker@4.1.12"]);
    // GHSA-fc5q-39xc-vjpf has no fixed picomatch yet (spoonjoy-v2#747); drop the entry when one ships.
    expect(allowlist.allowedVulnerabilities.map((entry) => `${entry.id} ${entry.packageName}@${entry.version}`)).toEqual([
      "GHSA-fc5q-39xc-vjpf picomatch@4.0.4",
    ]);
  });

  it("keeps every locked Zod outside GHSA-mrhx-c7xc-m3w5", () => {
    const lock = readFileSync(join(projectRoot, "pnpm-lock.yaml"), "utf8");
    const versions = [...new Set([...lock.matchAll(/^  zod@([^:(\s]+)/gm)].map((match) => match[1]))];
    expect(versions).toEqual(["4.6.6"]);
    expect(packageJson.dependencies.zod).toBe("4.6.6");
    expect(packageJson.pnpm.overrides.zod).toBe("4.6.6");
  });

  it("keeps every locked semver outside GHSA-rfgr-cjwv-66j6", () => {
    const lock = readFileSync(join(projectRoot, "pnpm-lock.yaml"), "utf8");
    const versions = [...new Set([...lock.matchAll(/^  semver@([^:(\s]+)/gm)].map((match) => match[1]))];
    expect(versions).toEqual(["6.3.2", "7.8.6"]);
  });

  it("uses exact defensive transitive overrides and the reviewed React Router patch", () => {
    expect(packageJson.pnpm.overrides).toMatchObject({
      "@cloudflare/vitest-plugin>wrangler": "4.90.0",
      "@babel/core": "7.29.7",
      "brace-expansion@1": "1.1.21",
      "brace-expansion@2": "2.1.7",
      "brace-expansion@5": "5.0.12",
      "defu": "6.1.5",
      "dompurify": "3.5.1",
      "form-data": "4.0.6",
      "joi@17": "17.13.8",
      "js-yaml@3": "3.15.2",
      "lodash": "4.18.1",
      "minimatch@3": "3.1.4",
      "minimatch@9": "9.0.7",
      "minimatch@11": "11.0.10",
      "glob@13": "14.0.7",
      "glob@14": "14.0.7",
      "cross-spawn@7": "7.1.2",
      "nanoid": "3.3.18",
      "picomatch@2": "2.3.2",
      "picomatch@4": "4.0.4",
      "rollup@4": "4.59.0",
      "semver@6": "6.3.2",
      "semver@7": "7.8.6",
      "source-map-js": "1.2.2",
      "undici": "7.30.1",
      "ws@8": "8.23.1",
    });
    expect(packageJson.pnpm.patchedDependencies).toHaveProperty(
      "react-router@7.18.5",
      "patches/react-router@7.18.5.patch",
    );
    expect(packageJson.pnpm.patchedDependencies).toHaveProperty(
      "zod@4.6.6",
      "patches/zod@4.6.6.patch",
    );
    expect(existsSync(join(projectRoot, "patches/zod@4.6.6.patch"))).toBe(true);
    expect(existsSync(join(projectRoot, "patches/react-router@7.18.5.patch"))).toBe(true);
    const reactRouterPatch = readFileSync(join(projectRoot, "patches/react-router@7.18.5.patch"), "utf8");
    expect(reactRouterPatch.match(/\+\s+suppressHydrationWarning: true/g)).toHaveLength(6);
    expect(packageJson.pnpm.patchedDependencies).not.toHaveProperty("react-router@7.18.2");
  });

  it("keeps the allowlist well-formed, unexpired and short-lived", async () => {
    const now = new Date();
    // The scanner's own loader rejects malformed, broad, package-less, version-less and expired entries.
    const validated = await loadAdvisoryAllowlist(join(projectRoot, "security/advisory-allowlist.json"), now);
    expect(validated.allowedVulnerabilities).toHaveLength(allowlist.allowedVulnerabilities.length);
    const horizonMs = 45 * 24 * 60 * 60 * 1000;
    for (const entry of allowlist.allowedVulnerabilities) {
      expect(entry.id).toMatch(/^(GHSA|CVE|OSV)-/);
      expect(entry.version).toMatch(/^\d+\.\d+\.\d+/);
      expect(entry.ecosystem).toBe("npm");
      expect(entry.reason).toMatch(/tooling-only/i);
      const expiresAt = Date.parse(`${entry.expiresOn}T23:59:59Z`);
      expect(expiresAt).toBeGreaterThan(now.getTime());
      expect(expiresAt - now.getTime()).toBeLessThanOrEqual(horizonMs);
    }
  });

  it("the loader rejects an expired entry so a lapsed exception cannot pass silently", async () => {
    const dir = mkdtempSync(join(tmpdir(), "advisory-allowlist-"));
    const file = join(dir, "allowlist.json");
    const entry = {
      id: "GHSA-aaaa-bbbb-cccc",
      packageName: "example",
      version: "1.0.0",
      ecosystem: "npm",
      reason: "Tooling-only residual used by this test",
      expiresOn: "2020-01-01",
    };
    writeFileSync(file, JSON.stringify({ allowedVulnerabilities: [entry] }));
    await expect(loadAdvisoryAllowlist(file, new Date())).rejects.toThrow(/expired/);
    writeFileSync(file, JSON.stringify({ allowedVulnerabilities: [{ ...entry, expiresOn: "2999-01-01" }] }));
    await expect(loadAdvisoryAllowlist(file, new Date())).resolves.toBeDefined();
  });
});
