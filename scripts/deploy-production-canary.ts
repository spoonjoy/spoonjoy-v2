import { execFile as nodeExecFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolvePostHogBuildHost } from "../app/lib/security-headers.server";
import { validateCspHeaderSet } from "./production-readiness";
import {
  POSTHOG_CLIENT_BUILD_METADATA_PATH,
  bundledPostHogHostMatches,
  bundledPostHogIsSettled,
  createPostHogBuildContract,
  createPostHogBuildMetadata,
  readPostHogClientBundleSources as readDefaultPostHogClientBundleSources,
} from "./posthog-build-metadata";
import { findUnexpectedWarnings } from "./warning-gate";

const RELEASE_SHA_PATTERN = /^[0-9a-f]{40}$/;
const TREE_HASH_PATTERN = /^[0-9a-f]{40}$/;
const WORKER_VERSION_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DEPLOYMENT_ID_PATTERN = WORKER_VERSION_PATTERN;
const WORKER_NAME_PATTERN = /^[A-Za-z0-9_-]+$/;
const MIGRATION_NAME_PATTERN = /^\d{4}_[A-Za-z0-9][A-Za-z0-9_.-]*\.sql$/;
const MIGRATION_FILE_PATTERN = /\b\d{4}_[A-Za-z0-9][A-Za-z0-9_.-]*\.sql\b/g;
const CLOUDFLARE_ACCOUNT_ID_PATTERN = /^[0-9a-f]{32}$/;
const CLOUDFLARE_API_TOKEN_PATTERN = /^[\x21-\x7e]{1,2048}$/;
// A D1 Time Travel bookmark, as `wrangler d1 time-travel info` prints it.
const D1_BOOKMARK_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{32}$/;
// A hung bookmark request fails the release before migrating instead of stalling it.
const D1_RESTORE_POINT_TIMEOUT_MS = 30_000;
const D1_MIGRATIONS_TABLE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RFC3339_UTC_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/;
const NO_PENDING_MIGRATIONS_PATTERN = /no migrations to apply/i;
const RELEASE_ARTIFACT_NAME = "production-release.json";
const CSP_REPORT_ONLY_BREAK_GLASS_ACK = "ACK_REPORT_ONLY_CSP_ROLLBACK";
const DEFAULT_VERIFICATION_ATTEMPTS = 60;
const VERIFICATION_DELAY_MS = 1_000;
const PROTOCOL_V1_BOUNDARY_MARKER = "workers/cook-session-protocol-v1-boundary";
const GENERATED_WORKER_CONFIG_PATH = "build/server/wrangler.json";
const CLIENT_ASSET_DIRECTORY = "build/client/assets";
// Must match app/lib/release-assets.server.ts, which serves these keys for earlier releases.
const RELEASE_ASSET_ARCHIVE_PREFIX = "release-assets/";
const ARCHIVABLE_ASSET_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]*\.(js|css|woff2|svg|png|webp|json|map)$/;
const ARCHIVED_ASSET_CONTENT_TYPES: Record<string, string> = {
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  woff2: "font/woff2",
  svg: "image/svg+xml",
  png: "image/png",
  webp: "image/webp",
  json: "application/json",
  map: "application/json",
};
const ARCHIVE_UPLOAD_CONCURRENCY = 8;
// R2 sometimes answers one put with a 500 "internal error, please try again" (code 10001).
// A put writes the same bytes each time, so each object gets two more tries after these waits.
export const ARCHIVE_UPLOAD_RETRY_DELAYS_MS: readonly number[] = [2_000, 5_000];
const R2_BUCKET_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const CLOUDFLARE_SECRET_ENV_NAMES = [
  "CF_API_KEY",
  "CF_API_TOKEN",
  "CLOUDFLARE_API_KEY",
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_D1_API_TOKEN",
  "CLOUDFLARE_EMAIL",
  "CLOUDFLARE_WORKERS_API_TOKEN",
] as const;

type ReleasePhase =
  | "validate"
  | "provenance"
  | "initial_preflight"
  | "build"
  | "post_build_posthog"
  | "post_build_provenance"
  | "migration_list"
  | "migration_review"
  | "migration_apply"
  | "full_preflight"
  | "current_deployment"
  | "deployment_revalidation"
  | "version_snapshot"
  | "version_upload"
  | "version_lookup"
  | "stage_revalidation"
  | "promotion_revalidation"
  | "rollback_version_lookup"
  | "rollback_current_deployment"
  | "rollback_already_active"
  | "protocol_ancestry"
  | "rollback_protocol_ancestry"
  | "active_version_mapping"
  | "rollback_active_version_mapping"
  | "stage"
  | "canary"
  | "candidate_csp"
  | "promote"
  | "atomic_deploy"
  | "verify_promotion"
  | "verify_rollback"
  | "bootstrap_probe"
  | "artifact"
  | "complete";

type ReleaseMode = "atomic-bootstrap" | "atomic-product-activation" | "protocol-v1-canary";
type DeploymentStrategy = "atomic" | "gradual";

export interface ReleaseCommandResult {
  stdout: string;
  stderr: string;
}

export interface ReleaseCommandOptions {
  env?: NodeJS.ProcessEnv;
}

export type ReleaseCommandRunner = (
  command: string,
  args: readonly string[],
  options?: ReleaseCommandOptions,
) => Promise<ReleaseCommandResult>;

export interface ReleaseArtifact {
  status:
    | "promoted"
    | "rollback_promoted"
    | "failed_before_stage"
    | "rolled_back"
    | "rollback_failed"
    | "forward_repair_required";
  sourceSha: string;
  releaseMode: ReleaseMode;
  deploymentStrategy: DeploymentStrategy;
  protocolV1BoundarySha?: string;
  phase: ReleasePhase;
  treeHash?: string;
  reviewedMigrations: string[];
  migrationApply: "not_started" | "not_needed" | "attempted" | "succeeded" | "failed";
  databaseRollbackSupported: false;
  /**
   * The D1 Time Travel bookmark taken just before the reviewed migrations were applied: the
   * point to restore the database to if a migration damaged data (docs/d1-restore-runbook.md).
   * Restoring is a manual decision; the release never restores the database itself.
   */
  preMigrationBookmark?: string;
  previousVersionId?: string;
  candidateVersionId?: string;
  failure?: string;
  rollbackFailure?: string;
}

interface RunProductionCanaryReleaseDeps {
  artifactDir: string;
  d1Fetch?: typeof fetch;
  /** Reads the D1 Time Travel bookmark before migrating; separate from d1Fetch, which applies them. */
  d1BookmarkFetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  postHogHost: string;
  readBootstrapProbe?: (
    baseUrl: string,
    expectedVersionId: string,
  ) => Promise<BootstrapProbeResult>;
  readCandidateCspHeaders?: (baseUrl: string, candidateVersionId: string) => Promise<Headers>;
  readClientBuildMetadata?: () => Promise<Record<string, unknown>>;
  readClientBundleSources?: () => Promise<readonly string[]>;
  readGeneratedWorkerConfig?: () => Promise<Record<string, unknown>>;
  readPublicWorkerVersion: (baseUrl: string) => Promise<string | null>;
  verifyCandidatePages?: (baseUrl: string, candidateVersionId: string) => Promise<void>;
  listClientAssets?: () => Promise<readonly string[]>;
  releaseSha: string;
  releaseMode: ReleaseMode;
  protocolV1BoundarySha?: string;
  runCommand: ReleaseCommandRunner;
  sleep: (milliseconds: number) => Promise<void>;
  verificationAttempts?: number;
  writeReleaseArtifact: (artifact: ReleaseArtifact) => Promise<void>;
}

interface RunProductionRollbackDeps {
  artifactDir: string;
  env?: NodeJS.ProcessEnv;
  postHogHost: string;
  readCandidateCspHeaders: (baseUrl: string, candidateVersionId: string) => Promise<Headers>;
  readPublicWorkerVersion: (baseUrl: string) => Promise<string | null>;
  releaseSha: string;
  releaseMode: ReleaseMode;
  protocolV1BoundarySha?: string;
  rollbackVersionId: string;
  runCommand: ReleaseCommandRunner;
  sleep: (milliseconds: number) => Promise<void>;
  verificationAttempts?: number;
  writeReleaseArtifact: (artifact: ReleaseArtifact) => Promise<void>;
}

type ProductionVerificationDeps = Pick<
  RunProductionCanaryReleaseDeps,
  "env" | "readPublicWorkerVersion" | "runCommand" | "sleep" | "verificationAttempts"
>;

interface BootstrapProbeResult {
  status: number;
  workerVersionHeader: string | null;
  body: unknown;
}

interface ExecFileError extends Error {
  code?: number | string;
}

export type ExecFileLike = (
  command: string,
  args: readonly string[],
  options: { encoding: "utf8"; env?: NodeJS.ProcessEnv; maxBuffer: number },
  callback: (error: ExecFileError | null, stdout: string, stderr: string) => void,
) => unknown;

interface OutputEmitter {
  on(event: "data", listener: (chunk: unknown) => void): unknown;
  on(event: "end" | "close", listener: () => void): unknown;
}

function requireReleaseSha(value: string): string {
  if (!RELEASE_SHA_PATTERN.test(value)) {
    throw new Error("Production releases require a 40-character lowercase Git SHA.");
  }
  return value;
}

function requireReleaseMode(value: unknown): ReleaseMode {
  if (
    value !== "atomic-bootstrap" &&
    value !== "atomic-product-activation" &&
    value !== "protocol-v1-canary"
  ) {
    throw new Error("Production release mode must be explicitly source-controlled.");
  }
  return value;
}

function requireVerificationAttempts(value: number | undefined): number {
  const attempts = value ?? DEFAULT_VERIFICATION_ATTEMPTS;
  if (!Number.isInteger(attempts) || attempts < 1) {
    throw new Error("Production verification attempts must be a positive integer.");
  }
  return attempts;
}

function requireProtocolBoundary(
  releaseMode: ReleaseMode,
  value: string | undefined,
): string | undefined {
  if (releaseMode === "protocol-v1-canary") {
    if (!value || !RELEASE_SHA_PATTERN.test(value)) {
      throw new Error("Protocol-v1 canary mode requires a valid protocol boundary SHA.");
    }
    return value;
  }
  if (value !== undefined && value !== "") {
    throw new Error("Atomic release modes cannot declare a protocol boundary SHA.");
  }
  return undefined;
}

function protocolFields(
  releaseMode: ReleaseMode,
  protocolV1BoundarySha?: string,
): {
  releaseMode: ReleaseMode;
  deploymentStrategy: DeploymentStrategy;
  protocolV1BoundarySha?: string;
} {
  return {
    releaseMode,
    deploymentStrategy: releaseMode === "protocol-v1-canary" ? "gradual" : "atomic",
    ...(protocolV1BoundarySha ? { protocolV1BoundarySha } : {}),
  };
}

function requireTreeHash(value: string): string {
  if (!TREE_HASH_PATTERN.test(value)) {
    throw new Error("Git did not return a valid lowercase tree hash.");
  }
  return value;
}

function withoutCloudflareSecrets(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const sanitized = { ...env };
  for (const name of CLOUDFLARE_SECRET_ENV_NAMES) delete sanitized[name];
  return sanitized;
}

function cloudflareCommandEnv(
  env: NodeJS.ProcessEnv,
  scope: "d1" | "workers",
): NodeJS.ProcessEnv {
  const unifiedToken = env.CLOUDFLARE_API_TOKEN;
  const scopedToken = scope === "d1"
    ? env.CLOUDFLARE_D1_API_TOKEN
    : env.CLOUDFLARE_WORKERS_API_TOKEN;
  const scoped = withoutCloudflareSecrets(env);
  const token = scopedToken ?? unifiedToken;
  if (token) scoped.CLOUDFLARE_API_TOKEN = token;
  return scoped;
}

export async function readPublicWorkerVersion(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const healthUrl = new URL("/health", baseUrl);
  healthUrl.searchParams.set("release_verification", String(Date.now()));
  const response = await fetchImpl(healthUrl, {
    cache: "no-store",
    headers: { Accept: "application/json" },
    redirect: "error",
  });
  if (!response.ok) {
    throw new Error(`Public release verification failed with HTTP ${response.status}.`);
  }
  const headerName = "X-Spoonjoy-Worker-Version";
  if (!response.headers.has(headerName)) return null;
  return requireWorkerVersionId(response.headers.get(headerName), "Public release verification");
}

async function readBootstrapProbe(
  baseUrl: string,
  _expectedVersionId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<BootstrapProbeResult> {
  const url = new URL("/.well-known/spoonjoy-cook-session-bootstrap", baseUrl);
  const response = await fetchImpl(url, {
    cache: "no-store",
    headers: {
      Accept: "application/json",
      "Content-Length": "0",
    },
    method: "POST",
    redirect: "error",
  });
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error("Cook-session bootstrap probe returned malformed JSON.");
  }
  return {
    status: response.status,
    workerVersionHeader: response.headers.get("X-Spoonjoy-Worker-Version"),
    body,
  };
}

export async function readCandidateCspHeaders(
  baseUrl: string,
  candidateVersionId: string,
  fetchImpl: typeof fetch = fetch,
  // Production is always "spoonjoy-v2"; the QA rehearsal in DEPLOY.md sets SPOONJOY_WORKER_NAME=spoonjoy-v2-qa.
  workerName: string = process.env.SPOONJOY_WORKER_NAME || "spoonjoy-v2",
): Promise<Headers> {
  requireWorkerVersionId(candidateVersionId, "Candidate CSP verification");
  const verificationUrl = new URL("/", baseUrl);
  verificationUrl.searchParams.set("candidate_csp_verification", "1");
  const response = await fetchImpl(verificationUrl, {
    cache: "no-store",
    headers: {
      Accept: "text/html",
      "Cloudflare-Workers-Version-Overrides": buildWorkerVersionOverride(workerName, candidateVersionId),
    },
    redirect: "error",
  });
  if (!response.ok) {
    throw new Error(`Candidate CSP verification failed with HTTP ${response.status}.`);
  }
  return response.headers;
}

// Public pages and endpoints the staged candidate must serve before promotion. They cover the
// document shell, D1-backed lists, the auth surface and OAuth discovery for API clients.
export const CANDIDATE_PAGE_PATHS = [
  "/",
  "/login",
  "/recipes",
  "/search",
  "/privacy",
  "/health",
  "/.well-known/oauth-authorization-server",
] as const;

const HASHED_ASSET_PATTERN = /["'](\/assets\/[A-Za-z0-9._-]+\.(?:js|css))["']/;

// Fetches each candidate page through the exact-version override and requires a 200 from the
// candidate itself. From the first HTML page it also fetches one hashed asset, so a candidate
// whose static assets are missing never reaches 100%.
export async function verifyCandidatePages(
  baseUrl: string,
  candidateVersionId: string,
  fetchImpl: typeof fetch = fetch,
  workerName: string = process.env.SPOONJOY_WORKER_NAME || "spoonjoy-v2",
): Promise<void> {
  requireWorkerVersionId(candidateVersionId, "Candidate page verification");
  const headers = {
    "Cloudflare-Workers-Version-Overrides": buildWorkerVersionOverride(workerName, candidateVersionId),
  };
  const failures: string[] = [];
  let assetPath: string | null = null;
  for (const path of CANDIDATE_PAGE_PATHS) {
    const url = new URL(path, baseUrl);
    url.searchParams.set("candidate_page_verification", "1");
    let response: Response;
    try {
      response = await fetchImpl(url, { cache: "no-store", headers, redirect: "error" });
    } catch (error) {
      failures.push(`${path} request failed (${error instanceof Error ? error.message : String(error)})`);
      continue;
    }
    const servedBy = response.headers.get("X-Spoonjoy-Worker-Version");
    if (response.status !== 200) failures.push(`${path} returned HTTP ${response.status}`);
    else if (servedBy?.toLowerCase() !== candidateVersionId.toLowerCase()) {
      failures.push(`${path} was not served by the candidate`);
    } else if (!assetPath && (response.headers.get("Content-Type") ?? "").includes("text/html")) {
      assetPath = (await response.text()).match(HASHED_ASSET_PATTERN)?.[1] ?? null;
    }
  }
  if (failures.length === 0) {
    if (!assetPath) {
      failures.push("no candidate HTML page referenced a hashed /assets/ file");
    } else {
      const asset = await fetchImpl(new URL(assetPath, baseUrl), { cache: "no-store", headers, redirect: "error" })
        .catch(() => null);
      if (asset?.status !== 200) failures.push(`${assetPath} returned ${asset ? `HTTP ${asset.status}` : "no response"}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`Candidate page verification failed: ${failures.join("; ")}.`);
  }
}

function requireWorkerVersionId(value: unknown, context: string): string {
  if (typeof value !== "string" || !WORKER_VERSION_PATTERN.test(value)) {
    throw new Error(`${context} did not contain a valid Worker version ID.`);
  }
  return value;
}

function parseJsonArray(payload: string, context: string): unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    throw new Error(`${context} was not valid JSON.`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`${context} was not a JSON array.`);
  }
  return parsed;
}

function objectRecord(value: unknown, context: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${context} contained an invalid row.`);
  }
  return value as Record<string, unknown>;
}

function jsonObject(value: unknown, context: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${context} was not a JSON object.`);
  }
  return value as Record<string, unknown>;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

async function readJsonObjectFile(filePath: string, context: string): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(filePath, "utf8"));
  } catch (error) {
    throw new Error(`${context} could not be read as JSON: ${sanitizedFailure(error)}`);
  }
  return jsonObject(parsed, context);
}

async function readDefaultGeneratedWorkerConfig(): Promise<Record<string, unknown>> {
  return readJsonObjectFile(GENERATED_WORKER_CONFIG_PATH, "Generated Worker config");
}

// Hashed client asset names from the build, filtered to what the Worker's archive fallback serves.
export function selectArchivableAssets(names: readonly string[]): string[] {
  return names.filter((name) => ARCHIVABLE_ASSET_NAME.test(name) && !name.includes("..")).sort();
}

function photosBucketName(config: Record<string, unknown>): string {
  const buckets = Array.isArray(config.r2_buckets) ? config.r2_buckets : [];
  const photos = buckets.find((bucket) => (
    bucket && typeof bucket === "object" && (bucket as Record<string, unknown>).binding === "PHOTOS"
  )) as Record<string, unknown> | undefined;
  const name = photos?.bucket_name;
  if (typeof name !== "string" || !R2_BUCKET_NAME_PATTERN.test(name)) {
    throw new Error("Generated Worker config has no valid PHOTOS R2 bucket for the asset archive.");
  }
  return name;
}

export async function listClientAssetNames(directory: string = CLIENT_ASSET_DIRECTORY): Promise<readonly string[]> {
  return readdir(directory);
}

// Copies this build's hashed assets into R2 before the version can serve traffic, so tabs still
// running an earlier build keep loading their chunks after the promotion (asset skew).
// Re-uploading an unchanged name writes identical bytes, so the step is idempotent.
async function archiveReleaseAssets(
  deps: Pick<RunProductionCanaryReleaseDeps, "readGeneratedWorkerConfig" | "runCommand" | "sleep"> & {
    listClientAssets: () => Promise<readonly string[]>;
  },
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const bucket = photosBucketName(
    await (deps.readGeneratedWorkerConfig ?? readDefaultGeneratedWorkerConfig)(),
  );
  const names = selectArchivableAssets(await deps.listClientAssets());
  if (names.length === 0) {
    throw new Error("Production build has no hashed client assets to archive.");
  }
  let next = 0;
  const upload = async () => {
    while (next < names.length) {
      const name = names[next];
      next += 1;
      const extension = name.slice(name.lastIndexOf(".") + 1);
      const put = () => deps.runCommand("pnpm", [
        "exec", "wrangler", "r2", "object", "put", `${bucket}/${RELEASE_ASSET_ARCHIVE_PREFIX}${name}`,
        "--file", `${CLIENT_ASSET_DIRECTORY}/${name}`,
        "--content-type", ARCHIVED_ASSET_CONTENT_TYPES[extension],
        "--cache-control", "public, max-age=31536000, immutable",
        "--remote",
      ], { env });
      for (let attempt = 0; ; attempt += 1) {
        try {
          await put();
          break;
        } catch (error) {
          if (attempt >= ARCHIVE_UPLOAD_RETRY_DELAYS_MS.length) throw error;
          console.warn(`Archiving release asset ${name} failed; trying again (${attempt + 2} of ${ARCHIVE_UPLOAD_RETRY_DELAYS_MS.length + 1}).`);
          await deps.sleep(ARCHIVE_UPLOAD_RETRY_DELAYS_MS[attempt]);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(ARCHIVE_UPLOAD_CONCURRENCY, names.length) }, upload));
}

async function readDefaultClientBuildMetadata(): Promise<Record<string, unknown>> {
  return readJsonObjectFile(POSTHOG_CLIENT_BUILD_METADATA_PATH, "Generated PostHog metadata");
}

async function validateProductionPostHogArtifacts(
  readGeneratedWorkerConfig: () => Promise<Record<string, unknown>>,
  readClientBuildMetadata: () => Promise<Record<string, unknown>>,
  readClientBundleSources: () => Promise<readonly string[]>,
): Promise<void> {
  const generatedWorkerConfig = await readGeneratedWorkerConfig();
  const clientMetadata = await readClientBuildMetadata();
  const clientBundleSources = await readClientBundleSources();
  const contract = createPostHogBuildContract(generatedWorkerConfig);
  const expectedMetadata = createPostHogBuildMetadata(contract);

  if (canonicalJson(clientMetadata) !== canonicalJson(expectedMetadata)) {
    throw new Error(
      `Generated PostHog metadata does not exactly match the production Worker config for ${contract.postHogHost}.`,
    );
  }
  if (!bundledPostHogHostMatches(clientBundleSources, contract.postHogHost)) {
    throw new Error(
      `Generated client bundle does not contain exactly one PostHog host matching ${contract.postHogHost}.`,
    );
  }
  if (!bundledPostHogIsSettled(clientBundleSources)) {
    throw new Error(
      "Generated client bundle has no PostHog project, so no browser report would arrive. Set the production environment variable VITE_POSTHOG_KEY, or VITE_POSTHOG_DISABLED=true to turn browser reports off.",
    );
  }
}

export function parsePendingMigrationNames(payload: string): string[] {
  const trimmed = payload.trim();
  let names: string[];

  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    names = parseJsonArray(trimmed, "Wrangler migration output").map((row) => {
      const record = objectRecord(row, "Wrangler migration output");
      if (typeof record.Name !== "string") {
        throw new Error("Wrangler migration output contained a row without a Name.");
      }
      return record.Name;
    });
  } else {
    const lines = trimmed.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const markerIndexes = lines.flatMap((line, index) => (
      line === "Migrations to be applied:" ? [index] : []
    ));
    const mentionedFiles = trimmed.match(MIGRATION_FILE_PATTERN) ?? [];
    if (NO_PENDING_MIGRATIONS_PATTERN.test(trimmed)) {
      if (markerIndexes.length !== 0 || mentionedFiles.length !== 0) {
        throw new Error("Wrangler migration output combined incompatible migration states.");
      }
      names = [];
    } else {
      if (markerIndexes.length !== 1) {
        throw new Error("Wrangler migration output did not contain one exact migration table.");
      }
      const table = lines.slice(markerIndexes[0] + 1);
      const topBorder = /^┌─+┐$/;
      const middleBorder = /^├─+┤$/;
      const bottomBorder = /^└─+┘$/;
      const headerRow = /^│\s*Name\s*│$/;
      if (
        table.length < 5 ||
        !topBorder.test(table[0]) ||
        !headerRow.test(table[1]) ||
        !middleBorder.test(table[2]) ||
        !bottomBorder.test(table.at(-1)!)
      ) {
        throw new Error("Wrangler migration output contained a malformed migration table.");
      }
      names = [];
      for (let index = 3; index < table.length - 1; index += 2) {
        const row = table[index].match(/^│\s*(\d{4}_[A-Za-z0-9][A-Za-z0-9_.-]*\.sql)\s*│$/);
        if (!row) {
          throw new Error("Wrangler migration output contained a malformed migration row.");
        }
        names.push(row[1]);
        const separator = table[index + 1];
        const isLastSeparator = index + 1 === table.length - 1;
        if (!(isLastSeparator ? bottomBorder : middleBorder).test(separator)) {
          throw new Error("Wrangler migration output contained a malformed migration separator.");
        }
      }
      if (
        mentionedFiles.length !== names.length ||
        mentionedFiles.some((name, index) => name !== names[index])
      ) {
        throw new Error("Wrangler migration output mentioned files outside the validated migration table.");
      }
    }
  }

  const uniqueNames = Array.from(new Set(names));
  for (const name of uniqueNames) {
    if (
      !MIGRATION_NAME_PATTERN.test(name) ||
      name.includes("..")
    ) {
      throw new Error("Wrangler migration output contained an unsafe migration filename.");
    }
  }
  return uniqueNames;
}

interface SanitizedSql {
  sql: string;
  identifiers: Map<string, string>;
}

function sanitizeMigrationSql(sql: string): SanitizedSql {
  let output = "";
  let index = 0;
  let identifierIndex = 0;
  const identifiers = new Map<string, string>();

  while (index < sql.length) {
    const current = sql[index];
    const next = sql[index + 1];

    if (current === "-" && next === "-") {
      index += 2;
      while (index < sql.length && sql[index] !== "\n") index += 1;
      output += "\n";
      continue;
    }
    if (current === "/" && next === "*") {
      const end = sql.indexOf("*/", index + 2);
      if (end === -1) throw new Error("Migration SQL contained an unterminated block comment.");
      output += " ";
      index = end + 2;
      continue;
    }
    if (current === "'") {
      const quote = current;
      index += 1;
      let closed = false;
      while (index < sql.length) {
        if (sql[index] === quote) {
          if (sql[index + 1] === quote) {
            index += 2;
            continue;
          }
          index += 1;
          closed = true;
          break;
        }
        index += 1;
      }
      if (!closed) throw new Error("Migration SQL contained an unterminated quoted value.");
      output += " __literal__ ";
      continue;
    }
    if (current === '"' || current === "`" || current === "[") {
      const quote = current;
      const close = current === "[" ? "]" : current;
      let value = "";
      let closed = false;
      index += 1;
      while (index < sql.length) {
        if (sql[index] === close) {
          if (sql[index + 1] === close) {
            value += close;
            index += 2;
            continue;
          }
          index += 1;
          closed = true;
          break;
        }
        value += sql[index];
        index += 1;
      }
      if (!closed) {
        const kind = quote === "[" ? "quoted identifier" : "quoted identifier";
        throw new Error(`Migration SQL contained an unterminated ${kind}.`);
      }
      const token = `__identifier_${identifierIndex}__`;
      identifierIndex += 1;
      identifiers.set(token, value.toLowerCase());
      output += ` ${token} `;
      continue;
    }

    output += current;
    index += 1;
  }

  return { sql: output, identifiers };
}

/**
 * Splits sanitized migration SQL into statements on ";", keeping a CREATE TRIGGER's BEGIN ... END body whole (CASE ...
 * END inside it nests). A trigger whose body never ends stays one unfinished statement, which no rule accepts.
 */
function splitMigrationStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let depth = 0;
  for (const token of sql.split(/(;|\b(?:BEGIN|CASE|END)\b)/i)) {
    const word = token.toUpperCase();
    const inTrigger = /^\s*CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i.test(current);
    if (token === ";" && depth === 0) {
      statements.push(current);
      current = "";
      continue;
    }
    if (inTrigger && (word === "BEGIN" || (word === "CASE" && depth > 0))) depth += 1;
    else if (inTrigger && word === "END" && depth > 0) depth -= 1;
    current += token;
  }
  statements.push(current);
  return statements.map((statement) => statement.trim()).filter(Boolean);
}

export function assertAdditiveMigrationSql(filename: string, sql: string): void {
  const sanitized = sanitizeMigrationSql(sql);
  const executableSql = sanitized.sql;
  const statements = splitMigrationStatements(executableSql);
  if (statements.length === 0) {
    throw new Error(`Pending migration ${filename} is not additive and cannot be released automatically.`);
  }

  const identifier = "(?:__identifier_\\d+__|[A-Za-z_][A-Za-z0-9_$]*)";
  const createTable = new RegExp(
    `^CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${identifier})\\s*\\([\\s\\S]+\\)\\s*(?:(?:WITHOUT\\s+ROWID|STRICT)(?:\\s*,\\s*(?:WITHOUT\\s+ROWID|STRICT))?)?$`,
    "i",
  );
  const createVirtualTable = new RegExp(
    `^CREATE\\s+VIRTUAL\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${identifier})\\s+USING\\s+${identifier}\\s*\\([\\s\\S]+\\)$`,
    "i",
  );
  const createIndex = new RegExp(
    `^CREATE\\s+(UNIQUE\\s+)?INDEX\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${identifier}\\s+ON\\s+(${identifier})\\s*\\([\\s\\S]+\\)(?:\\s+WHERE\\s+[\\s\\S]+)?$`,
    "i",
  );
  const alterAddColumn = new RegExp(
    `^ALTER\\s+TABLE\\s+${identifier}\\s+ADD\\s+(?:COLUMN\\s+)?${identifier}` +
      `(?:\\s+(?:TEXT|INTEGER|REAL|BLOB|NUMERIC|BOOLEAN|DATETIME|BIGINT))?` +
      `(?:\\s+(?:NOT\\s+NULL\\s+)?DEFAULT\\s+(?:__literal__|NULL|TRUE|FALSE|CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME|[-+]?\\d+(?:\\.\\d+)?))?$`,
    "i",
  );
  // A trigger on a table this migration creates: the previous Worker never writes that table, so it never fires.
  const createTrigger = new RegExp(
    `^CREATE\\s+TRIGGER\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${identifier}\\s+(?:BEFORE\\s+|AFTER\\s+|INSTEAD\\s+OF\\s+)?` +
      `(?:DELETE|INSERT|UPDATE(?:\\s+OF\\s+${identifier}(?:\\s*,\\s*${identifier})*)?)\\s+ON\\s+(${identifier})` +
      `(?:\\s+FOR\\s+EACH\\s+ROW)?(?:\\s+WHEN\\s+[\\s\\S]+?)?\\s+BEGIN\\s+([\\s\\S]+;)\\s*END$`,
    "i",
  );
  // What a trigger body may do: read, or write a table this migration creates.
  const triggerStep = new RegExp(
    `^(?:SELECT\\b[\\s\\S]*|UPDATE\\s+(${identifier})\\s+SET\\b[\\s\\S]*|DELETE\\s+FROM\\s+(${identifier})(?:\\s+WHERE\\b[\\s\\S]*)?` +
      `|INSERT\\s+INTO\\s+(${identifier})\\b[\\s\\S]*)$`,
    "i",
  );
  const canonicalIdentifier = (value: string): string => sanitized.identifiers.get(value) ?? value.toLowerCase();
  const additiveTrigger = (statement: string): boolean => {
    const match = statement.match(createTrigger);
    if (!match || !createdTables.has(canonicalIdentifier(match[1]))) return false;
    return match[2].split(";").map((step) => step.trim()).filter(Boolean).every((step) => {
      const write = step.match(triggerStep);
      if (!write) return false;
      const target = write[1] ?? write[2] ?? write[3];
      return target === undefined || createdTables.has(canonicalIdentifier(target));
    });
  };
  const createdTables = new Set<string>();

  for (const statement of statements) {
    const tableMatch = statement.match(createTable) ?? statement.match(createVirtualTable);
    if (tableMatch) createdTables.add(canonicalIdentifier(tableMatch[1]));
  }

  for (const statement of statements) {
    if (createTable.test(statement) || createVirtualTable.test(statement) || alterAddColumn.test(statement)) continue;
    if (additiveTrigger(statement)) continue;
    const indexMatch = statement.match(createIndex);
    if (indexMatch) {
      const unique = Boolean(indexMatch[1]);
      const table = canonicalIdentifier(indexMatch[2]);
      if (!unique || createdTables.has(table)) continue;
    }
    throw new Error(`Pending migration ${filename} is not additive and cannot be released automatically.`);
  }
}

interface ProductionTrafficVersion {
  versionId: string;
  percentage: number;
}

interface ProductionDeployment {
  id: string;
  createdAt: number;
  versions: ProductionTrafficVersion[];
}

function requireRfc3339UtcTimestamp(value: unknown, context: string): number {
  if (typeof value !== "string") {
    throw new Error(`${context} contained an invalid creation time.`);
  }
  const match = value.match(RFC3339_UTC_PATTERN);
  if (!match) {
    throw new Error(`${context} contained an invalid creation time.`);
  }
  const [, year, month, day, hour, minute, second, fractional = ""] = match;
  const milliseconds = Number((fractional + "000").slice(0, 3));
  const timestamp = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
    milliseconds,
  );
  const parsed = new Date(timestamp);
  if (
    !Number.isFinite(timestamp) ||
    parsed.getUTCFullYear() !== Number(year) ||
    parsed.getUTCMonth() !== Number(month) - 1 ||
    parsed.getUTCDate() !== Number(day) ||
    parsed.getUTCHours() !== Number(hour) ||
    parsed.getUTCMinutes() !== Number(minute) ||
    parsed.getUTCSeconds() !== Number(second)
  ) {
    throw new Error(`${context} contained an invalid creation time.`);
  }
  return timestamp;
}

function requireDeploymentId(value: unknown, context: string): string {
  if (typeof value !== "string" || !DEPLOYMENT_ID_PATTERN.test(value)) {
    throw new Error(`${context} did not contain a valid deployment ID.`);
  }
  return value;
}

function parseCurrentProductionDeployment(payload: string): ProductionDeployment {
  const deployments = parseJsonArray(payload, "Wrangler deployment output");
  if (deployments.length === 0) {
    throw new Error("Wrangler deployment output did not contain an active deployment.");
  }

  const parsed = deployments.map((row) => {
    const record = objectRecord(row, "Wrangler deployment output");
    const id = requireDeploymentId(record.id, "Wrangler deployment output");
    const createdAt = requireRfc3339UtcTimestamp(record.created_on, "Wrangler deployment output");
    if (!Array.isArray(record.versions)) {
      throw new Error("Wrangler deployment output contained an invalid versions list.");
    }
    return { id, createdAt, versions: record.versions };
  });

  if (new Set(parsed.map(({ id }) => id)).size !== parsed.length) {
    throw new Error("Wrangler deployment output contained duplicate deployment IDs.");
  }

  parsed.sort((left, right) => right.createdAt - left.createdAt);
  if (
    parsed.length > 1 &&
    parsed[0].createdAt === parsed[1].createdAt
  ) {
    throw new Error("Newest production deployments have an ambiguous timestamp tie.");
  }
  const current = parsed[0];
  const versions = current.versions.map((row) => {
    const version = objectRecord(row, "Wrangler deployment output");
    if (
      typeof version.percentage !== "number" ||
      version.percentage < 0 ||
      version.percentage > 100
    ) {
      throw new Error("Wrangler deployment output contained an invalid traffic percentage.");
    }
    return {
      versionId: requireWorkerVersionId(version.version_id, "The active production deployment"),
      percentage: version.percentage,
    };
  });
  if (versions.length === 0 || new Set(versions.map(({ versionId }) => versionId)).size !== versions.length) {
    throw new Error("Wrangler deployment output contained an invalid active topology.");
  }
  if (versions.reduce((total, version) => total + version.percentage, 0) !== 100) {
    throw new Error("Wrangler deployment output traffic does not total 100 percent.");
  }
  return { id: current.id, createdAt: current.createdAt, versions };
}

function requireOwnedProductionDeployment(
  payload: string,
  expected: Pick<ProductionDeployment, "id" | "versions">,
  failure: string,
): ProductionDeployment {
  const actual = parseCurrentProductionDeployment(payload);
  if (
    actual.id !== expected.id ||
    !productionTopologyMatches(actual.versions, expected.versions)
  ) {
    throw new Error(failure);
  }
  return actual;
}

interface DeploymentMutationOutcome {
  disposition: "created" | "unchanged";
  deployment: ProductionDeployment;
}

async function observeDeploymentMutation(
  deps: ProductionVerificationDeps,
  predecessor: ProductionDeployment,
  expectedVersions: readonly ProductionTrafficVersion[],
  workersEnv: NodeJS.ProcessEnv,
  failure: string,
  forbiddenDeploymentIds: readonly string[] = [],
): Promise<DeploymentMutationOutcome> {
  const attempts = requireVerificationAttempts(deps.verificationAttempts);
  for (let attempt = 1; ; attempt += 1) {
    let result: ReleaseCommandResult;
    try {
      result = await deps.runCommand(
        "pnpm",
        ["exec", "wrangler", "deployments", "list", "--json"],
        { env: workersEnv },
      );
    } catch (error) {
      if (attempt >= attempts) throw error;
      await deps.sleep(VERIFICATION_DELAY_MS);
      continue;
    }
    let current: ProductionDeployment;
    try {
      current = parseCurrentProductionDeployment(result.stdout);
    } catch (error) {
      if (
        !(error instanceof Error) ||
        error.message !== "Wrangler deployment output was not valid JSON." ||
        attempt >= attempts
      ) {
        throw error;
      }
      await deps.sleep(VERIFICATION_DELAY_MS);
      continue;
    }
    if (
      current.id === predecessor.id &&
      productionTopologyMatches(current.versions, predecessor.versions)
    ) {
      if (attempt < attempts) {
        await deps.sleep(VERIFICATION_DELAY_MS);
        continue;
      }
      return { disposition: "unchanged", deployment: current };
    }
    if (
      current.id === predecessor.id ||
      forbiddenDeploymentIds.includes(current.id) ||
      !productionTopologyMatches(current.versions, expectedVersions)
    ) {
      throw new Error(failure);
    }
    return { disposition: "created", deployment: current };
  }
}

function productionTopologyMatches(
  actual: readonly ProductionTrafficVersion[],
  expected: readonly ProductionTrafficVersion[],
): boolean {
  return actual.length === expected.length &&
    expected.every((expectedVersion) => actual.some((actualVersion) => (
      actualVersion.versionId === expectedVersion.versionId &&
      actualVersion.percentage === expectedVersion.percentage
    )));
}

function restorationDisposition(
  payload: string,
  previousDeployment: ProductionDeployment,
  candidateVersionId: string,
  ownedDeploymentId: string | undefined,
  allowStagedTopology: boolean,
  refusal: string,
): "already_restored" | "restore_required" {
  const actual = parseCurrentProductionDeployment(payload);
  if (
    actual.id === previousDeployment.id &&
    productionTopologyMatches(actual.versions, previousDeployment.versions)
  ) {
    return "already_restored";
  }
  if (
    actual.id === ownedDeploymentId &&
    (
      productionTopologyMatches(actual.versions, [{ versionId: candidateVersionId, percentage: 100 }]) ||
      (allowStagedTopology && productionTopologyMatches(actual.versions, [
      { versionId: candidateVersionId, percentage: 0 },
      { versionId: previousDeployment.versions[0].versionId, percentage: 100 },
      ]))
    )
  ) {
    return "restore_required";
  }
  throw new Error(refusal);
}

export function selectCurrentProductionVersion(payload: string): string {
  const versions = parseCurrentProductionDeployment(payload).versions;
  if (versions.length !== 1) {
    throw new Error("The active production deployment is not a single-version deployment.");
  }
  return versions[0].versionId;
}

interface WorkerVersionRow {
  id: string;
  tag: string | null | undefined;
}

interface WorkerVersionDetail extends WorkerVersionRow {
  createdAt: number;
  source: string;
}

function parseWorkerVersions(payload: string): WorkerVersionRow[] {
  const versions = parseJsonArray(payload, "Wrangler version output");
  const parsed = versions.map((row) => {
    const record = objectRecord(row, "Wrangler version output");
    const id = requireWorkerVersionId(record.id, "Wrangler version output");
    const annotations = objectRecord(record.annotations, "Wrangler version output annotations");
    const tag = annotations["workers/tag"];
    if (tag !== null && tag !== undefined && typeof tag !== "string") {
      throw new Error("Wrangler version output contained an invalid tag.");
    }
    const metadata = objectRecord(record.metadata, "Wrangler version output metadata");
    requireRfc3339UtcTimestamp(metadata.created_on, "Wrangler version output");
    if (record.number !== undefined && (typeof record.number !== "number" || !Number.isFinite(record.number))) {
      throw new Error("Wrangler version output contained an invalid version number.");
    }
    return { id, tag };
  });
  if (new Set(parsed.map((version) => version.id)).size !== parsed.length) {
    throw new Error("Wrangler version output contained duplicate version IDs.");
  }
  return parsed;
}

function parseWorkerVersionDetail(payload: string, expectedVersionId: string): WorkerVersionDetail {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    throw new Error("Wrangler version output was not valid JSON.");
  }
  const record = objectRecord(parsed, "Wrangler version output");
  const id = requireWorkerVersionId(record.id, "Wrangler version output");
  if (id !== expectedVersionId) {
    throw new Error("Wrangler version output did not match the requested Worker version ID.");
  }
  if (typeof record.number !== "number" || !Number.isFinite(record.number)) {
    throw new Error("Wrangler version output contained an invalid version number.");
  }
  const annotations = objectRecord(record.annotations, "Wrangler version output annotations");
  const tag = annotations["workers/tag"];
  if (tag !== null && tag !== undefined && typeof tag !== "string") {
    throw new Error("Wrangler version output contained an invalid tag.");
  }
  const metadata = objectRecord(record.metadata, "Wrangler version output metadata");
  const createdAt = requireRfc3339UtcTimestamp(metadata.created_on, "Wrangler version output");
  if (typeof metadata.source !== "string" || metadata.source.trim() === "") {
    throw new Error("Wrangler version output contained an invalid source.");
  }
  return { id, tag, createdAt, source: metadata.source };
}

export function selectExactVersionSourceSha(payload: string, versionId: string): string {
  try {
    const candidate = JSON.parse(payload) as unknown;
    if (
      candidate &&
      typeof candidate === "object" &&
      !Array.isArray(candidate) &&
      !("id" in candidate)
    ) {
      throw new Error("Active Worker version is missing from Worker version inventory.");
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes("missing from Worker version inventory")) {
      throw error;
    }
  }
  const version = parseWorkerVersionDetail(payload, versionId);
  if (version.tag === null || version.tag === undefined || version.tag === "") {
    throw new Error("Active Worker version is not source-tagged.");
  }
  if (!RELEASE_SHA_PATTERN.test(version.tag)) {
    throw new Error("Active Worker version has a malformed source tag.");
  }
  return version.tag;
}

function requireExactTaggedVersion(
  payload: string,
  versionId: string,
  releaseSha: string,
): string {
  try {
    const candidate = JSON.parse(payload) as unknown;
    if (
      candidate &&
      typeof candidate === "object" &&
      !Array.isArray(candidate) &&
      !("id" in candidate)
    ) {
      throw new Error("Rollback target is not the exact source-tagged Worker version.");
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes("Rollback target")) throw error;
  }
  const version = parseWorkerVersionDetail(payload, versionId);
  if (version.tag !== releaseSha) {
    throw new Error("Rollback target is not the exact source-tagged Worker version.");
  }
  return version.id;
}

async function readProtocolBoundaryMarkerCommit(
  deps: Pick<RunProductionCanaryReleaseDeps, "runCommand">,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const result = await deps.runCommand("git", [
    "log",
    "--diff-filter=A",
    "--format=%H",
    "--reverse",
    "--",
    PROTOCOL_V1_BOUNDARY_MARKER,
  ], { env });
  const lines = result.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length !== 1 || !RELEASE_SHA_PATTERN.test(lines[0])) {
    throw new Error("Git did not return one exact protocol-v1 boundary marker commit.");
  }
  return lines[0];
}

async function requireProtocolBoundaryMarker(
  deps: Pick<RunProductionCanaryReleaseDeps, "runCommand">,
  configuredBoundarySha: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  if (await readProtocolBoundaryMarkerCommit(deps, env) !== configuredBoundarySha) {
    throw new Error("Configured protocol-v1 boundary marker commit does not match Git history.");
  }
}

async function requireAncestor(
  deps: Pick<RunProductionCanaryReleaseDeps, "runCommand">,
  boundarySha: string,
  sourceSha: string,
  env: NodeJS.ProcessEnv,
  failure: string,
): Promise<void> {
  try {
    await deps.runCommand(
      "git",
      ["merge-base", "--is-ancestor", boundarySha, sourceSha],
      { env },
    );
  } catch {
    throw new Error(failure);
  }
}

interface ReviewedMigration {
  name: string;
  sha256: string;
  sql: string;
}

interface ProductionD1Config {
  databaseId: string;
  migrationsTable: string;
}

function migrationContentHash(sql: string): string {
  return createHash("sha256").update(sql, "utf8").digest("hex");
}

async function readImmutableMigration(
  deps: Pick<RunProductionCanaryReleaseDeps, "runCommand">,
  name: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  return (await deps.runCommand("git", ["show", `HEAD:migrations/${name}`], { env })).stdout;
}

function requireProductionD1Config(payload: string): ProductionD1Config {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload) as unknown;
  } catch {
    throw new Error("Immutable Wrangler configuration was not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Immutable Wrangler configuration was not an object.");
  }
  const databases = (parsed as Record<string, unknown>).d1_databases;
  if (!Array.isArray(databases)) {
    throw new Error("Immutable Wrangler configuration did not declare production D1 bindings.");
  }
  const productionBindings = databases.filter((entry) => (
    entry &&
    typeof entry === "object" &&
    !Array.isArray(entry) &&
    (entry as Record<string, unknown>).binding === "DB"
  ));
  if (productionBindings.length !== 1) {
    throw new Error("Immutable Wrangler configuration must declare exactly one production DB binding.");
  }
  const binding = productionBindings[0] as Record<string, unknown>;
  const databaseId = binding.database_id;
  if (typeof databaseId !== "string" || !WORKER_VERSION_PATTERN.test(databaseId)) {
    throw new Error("Immutable Wrangler configuration contained an invalid production D1 database UUID.");
  }
  const migrationsTable = binding.migrations_table ?? "d1_migrations";
  if (typeof migrationsTable !== "string" || !D1_MIGRATIONS_TABLE_PATTERN.test(migrationsTable)) {
    throw new Error("Immutable Wrangler configuration contained an invalid D1 migrations table.");
  }
  return { databaseId, migrationsTable };
}

async function readImmutableProductionD1Config(
  deps: Pick<RunProductionCanaryReleaseDeps, "runCommand">,
  env: NodeJS.ProcessEnv,
): Promise<ProductionD1Config> {
  const result = await deps.runCommand("git", ["show", "HEAD:wrangler.json"], { env });
  return requireProductionD1Config(result.stdout);
}

function requireProductionD1Credentials(env: NodeJS.ProcessEnv): {
  accountId: string;
  token: string;
} {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  const token = env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !CLOUDFLARE_ACCOUNT_ID_PATTERN.test(accountId)) {
    throw new Error("Production D1 mutation requires a valid Cloudflare account ID.");
  }
  if (!token || !CLOUDFLARE_API_TOKEN_PATTERN.test(token)) {
    throw new Error("Production D1 mutation requires a valid scoped Cloudflare API token.");
  }
  return { accountId, token };
}

function migrationBatchQuery(
  migrations: readonly ReviewedMigration[],
  migrationsTable: string,
): string {
  return migrations.map((migration) => {
    const encodedName = migration.name.replaceAll("'", "''");
    return `${migration.sql}
								INSERT INTO ${migrationsTable} (name)
								values ('${encodedName}');
						`;
  }).join("\n");
}

async function applyReviewedMigrations(
  migrations: readonly ReviewedMigration[],
  config: ProductionD1Config,
  credentials: { accountId: string; token: string },
  fetchImpl: typeof fetch,
): Promise<void> {
  const url = `https://api.cloudflare.com/client/v4/accounts/${credentials.accountId}/d1/database/${config.databaseId}/query`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${credentials.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ sql: migrationBatchQuery(migrations, config.migrationsTable) }),
    });
  } catch {
    throw new Error("Cloudflare D1 migration query request failed.");
  }
  if (!response.ok) {
    throw new Error(`Cloudflare D1 migration query failed with HTTP ${response.status}.`);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error("Cloudflare D1 migration query returned malformed JSON.");
  }
  if (
    !payload ||
    typeof payload !== "object" ||
    Array.isArray(payload) ||
    (payload as Record<string, unknown>).success !== true ||
    !Array.isArray((payload as Record<string, unknown>).errors) ||
    ((payload as Record<string, unknown>).errors as unknown[]).length !== 0 ||
    !Array.isArray((payload as Record<string, unknown>).result) ||
    ((payload as Record<string, unknown>).result as unknown[]).length === 0 ||
    ((payload as Record<string, unknown>).result as unknown[]).some((result) => (
      !result ||
      typeof result !== "object" ||
      Array.isArray(result) ||
      (result as Record<string, unknown>).success !== true
    ))
  ) {
    throw new Error("Cloudflare D1 migration query did not report complete success.");
  }
}

/**
 * Reads the production database's current Time Travel bookmark, the restore point for the
 * migrations about to run. The release stops before migrating when it cannot get one.
 */
async function readD1RestorePoint(
  config: ProductionD1Config,
  credentials: { accountId: string; token: string },
  fetchImpl: typeof fetch,
): Promise<string> {
  const url = `https://api.cloudflare.com/client/v4/accounts/${credentials.accountId}/d1/database/${config.databaseId}/time_travel/bookmark`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${credentials.token}` },
      signal: AbortSignal.timeout(D1_RESTORE_POINT_TIMEOUT_MS),
    });
  } catch {
    throw new Error("Cloudflare D1 restore point request failed; no migration was applied.");
  }
  if (!response.ok) {
    throw new Error(`Cloudflare D1 restore point request failed with HTTP ${response.status}; no migration was applied.`);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error("Cloudflare D1 restore point request returned malformed JSON; no migration was applied.");
  }
  const bookmark = (payload as { success?: unknown; result?: { bookmark?: unknown } } | null)?.success === true
    ? (payload as { result?: { bookmark?: unknown } }).result?.bookmark
    : undefined;
  if (typeof bookmark !== "string" || !D1_BOOKMARK_PATTERN.test(bookmark)) {
    throw new Error("Cloudflare D1 restore point response had no valid bookmark; no migration was applied.");
  }
  return bookmark;
}

function migrationNamesMatch(
  actual: readonly string[],
  expected: readonly ReviewedMigration[],
): boolean {
  return actual.length === expected.length &&
    actual.every((name, index) => name === expected[index].name);
}

async function requireReviewedMigrationState(
  deps: Pick<RunProductionCanaryReleaseDeps, "runCommand">,
  reviewed: readonly ReviewedMigration[],
  expectedTreeHash: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const currentTreeHash = requireTreeHash(
    (await deps.runCommand("git", ["rev-parse", "HEAD^{tree}"], { env })).stdout.trim(),
  );
  if (currentTreeHash !== expectedTreeHash) {
    throw new Error("Tracked release tree changed during D1 migration apply.");
  }
  const status = await deps.runCommand(
    "git",
    ["status", "--porcelain", "--untracked-files=no"],
    { env },
  );
  if (status.stdout.trim()) {
    throw new Error("Tracked release files changed during D1 migration apply.");
  }
  for (const migration of reviewed) {
    const currentSql = await readImmutableMigration(deps, migration.name, env);
    if (migrationContentHash(currentSql) !== migration.sha256) {
      throw new Error("Reviewed migration bytes changed during D1 migration apply.");
    }
  }
}

function assertBootstrapProbe(
  result: BootstrapProbeResult,
  expectedVersionId: string,
): void {
  const body = result.body;
  const validBody = Boolean(
    body &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    Object.keys(body).sort().join(",") === "ok,residue,storage,workerVersionId" &&
    (body as Record<string, unknown>).ok === true &&
    (body as Record<string, unknown>).storage === "sqlite" &&
    (body as Record<string, unknown>).residue === 0 &&
    (body as Record<string, unknown>).workerVersionId === expectedVersionId
  );
  if (
    result.status !== 200 ||
    result.workerVersionHeader !== expectedVersionId ||
    !validBody
  ) {
    throw new Error("Cook-session bootstrap probe did not match the deployed Worker version.");
  }
}

async function waitForBootstrapProbe(
  deps: Pick<
    RunProductionCanaryReleaseDeps,
    "readBootstrapProbe" | "sleep" | "verificationAttempts"
  >,
  baseUrl: string,
  expectedVersionId: string,
): Promise<void> {
  const attempts = requireVerificationAttempts(deps.verificationAttempts);
  const probe = deps.readBootstrapProbe ?? readBootstrapProbe;

  for (let observation = 0; observation < 2; observation += 1) {
    let observationVerified = false;
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        assertBootstrapProbe(await probe(baseUrl, expectedVersionId), expectedVersionId);
        observationVerified = true;
        break;
      } catch (error) {
        lastError = error;
      }
      if (attempt < attempts) await deps.sleep(VERIFICATION_DELAY_MS);
    }
    if (!observationVerified) throw lastError;
  }
}

function uploadedVersionCandidates(beforePayload: string, afterPayload: string, releaseSha: string) {
  requireReleaseSha(releaseSha);
  const beforeIds = new Set(parseWorkerVersions(beforePayload).map((version) => version.id));
  return parseWorkerVersions(afterPayload).filter((version) => (
    !beforeIds.has(version.id) && version.tag === releaseSha
  ));
}

/**
 * The version list can lag just behind an upload (production deploy for 98300c25 listed every
 * version but the one it had uploaded a moment earlier), so while the tagged version is missing
 * the list is read again. Two or more new tagged versions still fail at once.
 */
async function lookUpUploadedVersion(
  deps: Pick<RunProductionCanaryReleaseDeps, "runCommand" | "sleep" | "verificationAttempts">,
  beforePayload: string,
  releaseSha: string,
  workersEnv: NodeJS.ProcessEnv,
): Promise<string> {
  const attempts = requireVerificationAttempts(deps.verificationAttempts);
  for (let attempt = 1; ; attempt += 1) {
    const versions = await deps.runCommand(
      "pnpm",
      ["exec", "wrangler", "versions", "list", "--json"],
      { env: workersEnv },
    );
    if (attempt >= attempts || uploadedVersionCandidates(beforePayload, versions.stdout, releaseSha).length > 0) {
      return selectUploadedVersion(beforePayload, versions.stdout, releaseSha);
    }
    await deps.sleep(VERIFICATION_DELAY_MS);
  }
}

export function selectUploadedVersion(
  beforePayload: string,
  afterPayload: string,
  releaseSha: string,
): string {
  const candidates = uploadedVersionCandidates(beforePayload, afterPayload, releaseSha);
  if (candidates.length !== 1) {
    throw new Error(`Expected exactly one new Worker version tagged ${releaseSha}.`);
  }
  return candidates[0].id;
}

export function buildWorkerVersionOverride(workerName: string, versionId: string): string {
  if (!WORKER_NAME_PATTERN.test(workerName)) {
    throw new Error("Worker name is not valid for a version override.");
  }
  requireWorkerVersionId(versionId, "Worker version override");
  return `${workerName}="${versionId}"`;
}

function cloudflareCredentialValues(env: NodeJS.ProcessEnv): string[] {
  return [...new Set(CLOUDFLARE_SECRET_ENV_NAMES
    .map((name) => env[name])
    .filter((value): value is string => typeof value === "string" && value.length > 0))]
    .sort((left, right) => right.length - left.length);
}

function redactSensitiveText(
  value: string,
  credentialValues: readonly string[] = [],
): string {
  let message = value;
  for (const credential of credentialValues) {
    message = message.split(credential).join("[REDACTED]");
  }
  return message
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/\b(authorization)\s*[=:]\s*[^\r\n]+/gi, "$1=[REDACTED]")
    .replace(/\b(token|secret|password|api[_-]?key)\s*[=:]\s*\S+/gi, "$1=[REDACTED]")
    .replace(/\b[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g, "[REDACTED]");
}

function sanitizedFailure(error: unknown, credentialValues: readonly string[] = []): string {
  const message = error instanceof Error ? error.message : String(error);
  return redactSensitiveText(message, credentialValues)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
}

function isOutputEmitter(value: unknown): value is OutputEmitter {
  return Boolean(
    value &&
    typeof value === "object" &&
    typeof (value as { on?: unknown }).on === "function",
  );
}

function streamCommandOutput(
  stream: unknown,
  write: (chunk: string) => boolean,
): () => void {
  if (!isOutputEmitter(stream)) return () => undefined;
  let pending = "";

  const flush = () => {
    if (pending === "") return;
    write(redactSensitiveText(pending));
    pending = "";
  };

  stream.on("data", (chunk) => {
    pending += String(chunk);
    const finalNewline = pending.lastIndexOf("\n");
    if (finalNewline === -1) return;

    let complete = pending.slice(0, finalNewline + 1);
    pending = pending.slice(finalNewline + 1);
    const danglingCredentialPrefix = complete.match(
      /\b(?:Bearer\s+|(?:token|secret|password|authorization|api[_-]?key)\s*[=:]\s*)$/i,
    );
    if (danglingCredentialPrefix?.index !== undefined) {
      pending = complete.slice(danglingCredentialPrefix.index) + pending;
      complete = complete.slice(0, danglingCredentialPrefix.index);
    }
    if (complete !== "") write(redactSensitiveText(complete));
  });
  stream.on("end", flush);
  stream.on("close", flush);
  return flush;
}

async function writeFailureArtifact(
  writeReleaseArtifact: (artifact: ReleaseArtifact) => Promise<void>,
  artifact: ReleaseArtifact,
  originalError: unknown,
  sanitize: (error: unknown) => string,
): Promise<never> {
  try {
    await writeReleaseArtifact(artifact);
  } catch (artifactError) {
    throw new Error(
      `${sanitize(originalError)} Release artifact write also failed: ${sanitize(artifactError)}`,
    );
  }
  throw new Error(sanitize(originalError));
}

function isDeploymentOwnershipObservationFailure(error: unknown): boolean {
  return error instanceof Error && (
    error.message === "Production deployment identity changed during verification." ||
    error.message.startsWith("Wrangler deployment output") ||
    error.message.startsWith("The active production deployment") ||
    error.message.startsWith("Newest production deployments")
  );
}

async function waitForProductionDeployment(
  deps: ProductionVerificationDeps,
  expectedDeployment: Pick<ProductionDeployment, "id" | "versions">,
  workersEnv: NodeJS.ProcessEnv,
  options: {
    requiredConsecutiveMatches?: number;
  } = {},
): Promise<void> {
  const expectedVersionId = expectedDeployment.versions[0]?.versionId;
  requireWorkerVersionId(expectedVersionId, "Production verification");
  const attempts = requireVerificationAttempts(deps.verificationAttempts);
  const baseUrl = deps.env?.SPOONJOY_MCP_CANARY_BASE_URL ?? "https://spoonjoy.app";
  const requiredMatches = options.requiredConsecutiveMatches ?? 1;
  let consecutiveMatches = 0;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let deploymentVersion: string | null = null;
    let publicVersion: string | null = null;
    let publicProbeSucceeded = false;
    let deployments: ReleaseCommandResult | undefined;
    try {
      deployments = await deps.runCommand(
        "pnpm",
        ["exec", "wrangler", "deployments", "list", "--json"],
        { env: workersEnv },
      );
    } catch {
      deployments = undefined;
    }
    if (deployments) {
      try {
        const deployment = parseCurrentProductionDeployment(deployments.stdout);
        if (deployment.id !== expectedDeployment.id) {
          throw new Error("Production deployment identity changed during verification.");
        }
        if (productionTopologyMatches(deployment.versions, expectedDeployment.versions)) {
          deploymentVersion = expectedVersionId;
        }
      } catch (error) {
        if (
          !(error instanceof Error) ||
          error.message !== "Wrangler deployment output was not valid JSON."
        ) {
          throw error;
        }
      }
    }
    try {
      publicVersion = await deps.readPublicWorkerVersion(baseUrl);
      publicProbeSucceeded = true;
    } catch {
      publicVersion = null;
    }
    if (
      deploymentVersion === expectedVersionId &&
      publicProbeSucceeded &&
      publicVersion === expectedVersionId
    ) {
      consecutiveMatches += 1;
      if (consecutiveMatches >= requiredMatches) return;
    } else {
      consecutiveMatches = 0;
    }
    if (attempt < attempts) await deps.sleep(VERIFICATION_DELAY_MS);
  }

  throw new Error(`Production version did not converge to ${expectedVersionId}.`);
}

async function restoreOwnedProductionDeployment(
  deps: ProductionVerificationDeps,
  previousDeployment: ProductionDeployment,
  ownedDeployment: ProductionDeployment,
  workersEnv: NodeJS.ProcessEnv,
  message: string,
): Promise<void> {
  const previousVersionId = previousDeployment.versions[0]?.versionId;
  requireWorkerVersionId(previousVersionId, "Restoration target");
  let commandError: unknown;
  try {
    await deps.runCommand("pnpm", [
      "exec", "wrangler", "versions", "deploy", `${previousVersionId}@100%`, "-y",
      "--message", message,
    ], { env: workersEnv });
  } catch (error) {
    commandError = error;
  }

  const outcome = await observeDeploymentMutation(
    deps,
    ownedDeployment,
    previousDeployment.versions,
    workersEnv,
    "Restoration did not create the expected production deployment.",
    [previousDeployment.id],
  );
  if (outcome.disposition === "unchanged") {
    if (commandError) throw commandError;
    throw new Error("Restoration did not create the expected production deployment.");
  }
  await waitForProductionDeployment(deps, outcome.deployment, workersEnv, {
    requiredConsecutiveMatches: 2,
  });
}

async function waitForCandidateCspHeaders(
  deps: RunProductionRollbackDeps,
  baseUrl: string,
  candidateVersionId: string,
): Promise<Headers> {
  const attempts = requireVerificationAttempts(deps.verificationAttempts);

  let lastError: unknown = new Error(
    "Rollback candidate identity could not be verified from the exact-version probe.",
  );
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const headers = await deps.readCandidateCspHeaders(baseUrl, candidateVersionId);
      const observedVersion = headers.get("X-Spoonjoy-Worker-Version");
      if (observedVersion?.toLowerCase() === candidateVersionId.toLowerCase()) return headers;
      lastError = new Error(
        "Rollback candidate identity could not be verified from the exact-version probe.",
      );
    } catch (error) {
      lastError = error;
    }
    if (attempt < attempts) await deps.sleep(VERIFICATION_DELAY_MS);
  }

  throw lastError;
}

export async function runProductionRollback(
  deps: RunProductionRollbackDeps,
): Promise<ReleaseArtifact> {
  const releaseMode = requireReleaseMode(deps.releaseMode);
  // Rollback works in every release mode. Canary mode declares its protocol boundary; product
  // activation reads it from Git (below), so no mode can roll back to the inert bootstrap Worker.
  const protocolV1BoundarySha = requireProtocolBoundary(
    releaseMode,
    deps.protocolV1BoundarySha,
  );
  const sourceSha = requireReleaseSha(deps.releaseSha);
  const rollbackVersionId = requireWorkerVersionId(deps.rollbackVersionId, "Rollback version");
  const metadata = protocolFields(releaseMode, protocolV1BoundarySha);
  let phase: ReleasePhase = "validate";
  let treeHash: string | undefined;
  let previousVersionId: string | undefined;
  let candidateVersionId: string | undefined;
  let previousDeployment: ProductionDeployment | undefined;
  let stagedDeployment: ProductionDeployment | undefined;
  let rollbackDeployment: ProductionDeployment | undefined;
  let staged = false;
  let rollbackMutationOwnershipLost = false;
  const baseEnv = { ...(deps.env ?? process.env) };
  const sanitize = (error: unknown) => sanitizedFailure(error, cloudflareCredentialValues(baseEnv));
  const cleanEnv = withoutCloudflareSecrets(baseEnv);
  delete cleanEnv.CLOUDFLARE_ACCOUNT_ID;
  const workersEnv = cloudflareCommandEnv(baseEnv, "workers");

  try {
    requireVerificationAttempts(deps.verificationAttempts);

    phase = "provenance";
    const toolingHead = requireReleaseSha(
      (await deps.runCommand("git", ["rev-parse", "HEAD"], { env: cleanEnv })).stdout.trim(),
    );
    const mainHead = requireReleaseSha(
      (await deps.runCommand("git", ["rev-parse", "origin/main"], { env: cleanEnv })).stdout.trim(),
    );
    if (toolingHead !== mainHead) {
      throw new Error("Rollback tooling is not checked out at current origin/main.");
    }
    const status = await deps.runCommand(
      "git",
      ["status", "--porcelain", "--untracked-files=no"],
      { env: cleanEnv },
    );
    if (status.stdout.trim()) {
      throw new Error("Rollback tooling checkout has tracked changes.");
    }
    const provenanceTreeHash = requireTreeHash(
      (await deps.runCommand("git", ["rev-parse", "HEAD^{tree}"], { env: cleanEnv })).stdout.trim(),
    );
    let rollbackBoundarySha = protocolV1BoundarySha;
    if (protocolV1BoundarySha) {
      await requireProtocolBoundaryMarker(deps, protocolV1BoundarySha, cleanEnv);
    } else if (releaseMode === "atomic-product-activation") {
      rollbackBoundarySha = await readProtocolBoundaryMarkerCommit(deps, cleanEnv);
    }
    treeHash = provenanceTreeHash;

    phase = "rollback_version_lookup";
    const candidateVersion = await deps.runCommand(
      "pnpm",
      ["exec", "wrangler", "versions", "view", rollbackVersionId, "--json"],
      { env: workersEnv },
    );
    candidateVersionId = requireExactTaggedVersion(
      candidateVersion.stdout,
      rollbackVersionId,
      sourceSha,
    );

    phase = "rollback_current_deployment";
    const deployments = await deps.runCommand(
      "pnpm",
      ["exec", "wrangler", "deployments", "list", "--json"],
      { env: workersEnv },
    );
    previousDeployment = parseCurrentProductionDeployment(deployments.stdout);
    previousVersionId = selectCurrentProductionVersion(deployments.stdout);
    if (candidateVersionId === previousVersionId) {
      phase = "rollback_already_active";
      throw new Error("The requested rollback version is already active in production.");
    }

    phase = "rollback_active_version_mapping";
    const previousVersion = await deps.runCommand(
      "pnpm",
      ["exec", "wrangler", "versions", "view", previousVersionId, "--json"],
      { env: workersEnv },
    );
    const previousSourceSha = selectExactVersionSourceSha(previousVersion.stdout, previousVersionId);
    if (rollbackBoundarySha) {
      phase = "rollback_protocol_ancestry";
      await requireAncestor(
        deps,
        rollbackBoundarySha,
        sourceSha,
        cleanEnv,
        "Rollback target source is below the protocol-v1 boundary.",
      );
      await requireAncestor(
        deps,
        rollbackBoundarySha,
        previousSourceSha,
        cleanEnv,
        "Current Worker source is below the protocol-v1 boundary.",
      );
    }

    phase = "rollback_current_deployment";
    const currentDeployments = await deps.runCommand(
      "pnpm",
      ["exec", "wrangler", "deployments", "list", "--json"],
      { env: workersEnv },
    );
    requireOwnedProductionDeployment(
      currentDeployments.stdout,
      previousDeployment,
      "Active production version changed during rollback.",
    );

    phase = "stage";
    staged = true;
    await deps.runCommand("pnpm", [
      "exec", "wrangler", "versions", "deploy",
      `${candidateVersionId}@0%`, `${previousVersionId}@100%`, "-y",
      "--message", `Stage rollback ${sourceSha} for inspection`,
    ], { env: workersEnv });
    let stageOutcome: DeploymentMutationOutcome;
    try {
      stageOutcome = await observeDeploymentMutation(
        deps,
        previousDeployment,
        [
          { versionId: candidateVersionId, percentage: 0 },
          { versionId: previousVersionId, percentage: 100 },
        ],
        workersEnv,
        "Rollback inspection stage did not create the expected production deployment.",
      );
    } catch (error) {
      rollbackMutationOwnershipLost = true;
      throw error;
    }
    if (stageOutcome.disposition === "unchanged") {
      throw new Error("Rollback inspection stage did not create the expected production deployment.");
    }
    stagedDeployment = stageOutcome.deployment;

    phase = "candidate_csp";
    const baseUrl = deps.env?.SPOONJOY_MCP_CANARY_BASE_URL ?? "https://spoonjoy.app";
    const candidateCspHeaders = await waitForCandidateCspHeaders(
      deps,
      baseUrl,
      candidateVersionId,
    );
    const cspFailures = validateCspHeaderSet(candidateCspHeaders, {
      expectedWorkerVersionId: candidateVersionId,
      postHogHost: deps.postHogHost,
      requireNonce: true,
    });
    if (
      cspFailures.length > 0 &&
      baseEnv.SPOONJOY_CSP_REPORT_ONLY_BREAK_GLASS !== CSP_REPORT_ONLY_BREAK_GLASS_ACK
    ) {
      throw new Error(
        `Rollback candidate CSP validation failed: ${cspFailures.join(", ")}. ` +
        `Set SPOONJOY_CSP_REPORT_ONLY_BREAK_GLASS=${CSP_REPORT_ONLY_BREAK_GLASS_ACK} only for an intentional insecure-CSP rollback.`,
      );
    }

    phase = "promotion_revalidation";
    const prePromotionDeployments = await deps.runCommand(
      "pnpm",
      ["exec", "wrangler", "deployments", "list", "--json"],
      { env: workersEnv },
    );
    requireOwnedProductionDeployment(
      prePromotionDeployments.stdout,
      stagedDeployment,
      "Rollback inspection topology changed before promotion.",
    );

    phase = "promote";
    await deps.runCommand("pnpm", [
      "exec", "wrangler", "versions", "deploy", `${candidateVersionId}@100%`, "-y",
      "--message", `Roll back to ${sourceSha}`,
    ], { env: workersEnv });
    let rollbackOutcome: DeploymentMutationOutcome;
    try {
      rollbackOutcome = await observeDeploymentMutation(
        deps,
        stagedDeployment,
        [{ versionId: candidateVersionId, percentage: 100 }],
        workersEnv,
        "Rollback did not create the expected production deployment.",
      );
    } catch (error) {
      rollbackMutationOwnershipLost = true;
      throw error;
    }
    if (rollbackOutcome.disposition === "unchanged") {
      throw new Error("Rollback did not create the expected production deployment.");
    }
    rollbackDeployment = rollbackOutcome.deployment;
    phase = "verify_promotion";
    await waitForProductionDeployment(deps, rollbackDeployment, workersEnv);

    const result: ReleaseArtifact = {
      status: "rollback_promoted",
      sourceSha,
      ...metadata,
      phase: "complete",
      treeHash,
      reviewedMigrations: [],
      migrationApply: "not_needed",
      databaseRollbackSupported: false,
      previousVersionId,
      candidateVersionId,
    };
    phase = "artifact";
    await deps.writeReleaseArtifact(result);
    return result;
  } catch (error) {
    if (phase === "verify_promotion" && isDeploymentOwnershipObservationFailure(error)) {
      rollbackMutationOwnershipLost = true;
    }
    const failurePhase = phase;
    const failure = sanitize(error);
    const artifactBase = {
      sourceSha,
      ...metadata,
      phase: failurePhase,
      treeHash,
      reviewedMigrations: [],
      migrationApply: "not_needed" as const,
      databaseRollbackSupported: false as const,
      ...(previousVersionId ? { previousVersionId } : {}),
      ...(candidateVersionId ? { candidateVersionId } : {}),
      failure,
    };

    if (staged && previousVersionId && candidateVersionId && previousDeployment) {
      const restorationRefusal =
        "Automatic restoration refused because production no longer matched the rollback deployment.";
      let disposition: "already_restored" | "restore_required";
      try {
        if (rollbackMutationOwnershipLost) throw new Error(restorationRefusal);
        if (!stagedDeployment) {
          const stageOutcome = await observeDeploymentMutation(
            deps,
            previousDeployment,
            [
              { versionId: candidateVersionId, percentage: 0 },
              { versionId: previousVersionId, percentage: 100 },
            ],
            workersEnv,
            restorationRefusal,
          );
          if (stageOutcome.disposition === "unchanged") {
            staged = false;
          } else {
            stagedDeployment = stageOutcome.deployment;
          }
        }
        if (staged && stagedDeployment && !rollbackDeployment && phase === "promote") {
          const promotionOutcome = await observeDeploymentMutation(
            deps,
            stagedDeployment,
            [{ versionId: candidateVersionId, percentage: 100 }],
            workersEnv,
            restorationRefusal,
          );
          if (promotionOutcome.disposition === "created") {
            rollbackDeployment = promotionOutcome.deployment;
          }
        }
        if (staged) {
          const currentDeployments = await deps.runCommand(
            "pnpm",
            ["exec", "wrangler", "deployments", "list", "--json"],
            { env: workersEnv },
          );
          disposition = restorationDisposition(
            currentDeployments.stdout,
            previousDeployment,
            candidateVersionId,
            (rollbackDeployment ?? stagedDeployment)!.id,
            true,
            restorationRefusal,
          );
          if (disposition === "already_restored") staged = false;
        } else {
          disposition = "already_restored";
        }
      } catch {
        const artifact: ReleaseArtifact = {
          status: "rollback_failed",
          ...artifactBase,
          rollbackFailure: restorationRefusal,
        };
        try {
          await deps.writeReleaseArtifact(artifact);
        } catch (artifactError) {
          throw new Error(
            `${failure} Rollback failed: ${restorationRefusal}. Release artifact write also failed: ${sanitize(artifactError)}`,
          );
        }
        throw new Error(`${failure} Rollback failed: ${restorationRefusal}.`);
      }

      try {
        if (staged && disposition === "restore_required") {
          await restoreOwnedProductionDeployment(
            deps,
            previousDeployment,
            (rollbackDeployment ?? stagedDeployment)!,
            workersEnv,
            `Restore after failed rollback ${sourceSha}`,
          );
        } else {
          await waitForProductionDeployment(deps, previousDeployment, workersEnv, {
            requiredConsecutiveMatches: 2,
          });
        }
        phase = "verify_rollback";
      } catch (rollbackError) {
        const artifact: ReleaseArtifact = {
          status: "rollback_failed",
          ...artifactBase,
          rollbackFailure: sanitize(rollbackError),
        };
        try {
          await deps.writeReleaseArtifact(artifact);
        } catch (artifactError) {
          throw new Error(
            `${failure} Rollback failed: ${artifact.rollbackFailure}. Release artifact write also failed: ${sanitize(artifactError)}`,
          );
        }
        throw new Error(`${failure} Rollback failed: ${artifact.rollbackFailure}.`);
      }

      return writeFailureArtifact(deps.writeReleaseArtifact, {
        status: "rolled_back",
        ...artifactBase,
      }, error, sanitize);
    }

    return writeFailureArtifact(deps.writeReleaseArtifact, {
      status: "failed_before_stage",
      ...artifactBase,
    }, error, sanitize);
  }
}

export async function runProductionCanaryRelease(
  deps: RunProductionCanaryReleaseDeps,
): Promise<ReleaseArtifact> {
  const releaseMode = requireReleaseMode(deps.releaseMode);
  const protocolV1BoundarySha = requireProtocolBoundary(
    releaseMode,
    deps.protocolV1BoundarySha,
  );
  const sourceSha = requireReleaseSha(deps.releaseSha);
  const metadata = protocolFields(releaseMode, protocolV1BoundarySha);
  let phase: ReleasePhase = "validate";
  let treeHash: string | undefined;
  let reviewedMigrations: string[] = [];
  let reviewedMigrationState: ReviewedMigration[] = [];
  let migrationApply: ReleaseArtifact["migrationApply"] = "not_started";
  let preMigrationBookmark: string | undefined;
  const restorePoint = (): Pick<ReleaseArtifact, "preMigrationBookmark"> => (
    preMigrationBookmark ? { preMigrationBookmark } : {}
  );
  let previousVersionId: string | undefined;
  let candidateVersionId: string | undefined;
  let previousDeployment: ProductionDeployment | undefined;
  let stagedDeployment: ProductionDeployment | undefined;
  let promotedDeployment: ProductionDeployment | undefined;
  let staged = false;
  let rollbackRefusal: string | undefined;
  let atomicMutationAttempted = false;
  const baseEnv = { ...(deps.env ?? process.env) };
  const sanitize = (error: unknown) => sanitizedFailure(error, cloudflareCredentialValues(baseEnv));
  const cleanEnv = withoutCloudflareSecrets(baseEnv);
  delete cleanEnv.CLOUDFLARE_ACCOUNT_ID;
  const d1Env = cloudflareCommandEnv(baseEnv, "d1");
  const workersEnv = cloudflareCommandEnv(baseEnv, "workers");

  try {
    requireVerificationAttempts(deps.verificationAttempts);
    const initialEnv = { ...cleanEnv, SPOONJOY_PREFLIGHT_SKIP_REMOTE: "1" };

    phase = "provenance";
    const checkedOutHead = (await deps.runCommand("git", ["rev-parse", "HEAD"], { env: cleanEnv })).stdout.trim();
    if (checkedOutHead !== sourceSha) {
      throw new Error("Checked-out HEAD does not match release SHA.");
    }
    const initialStatus = await deps.runCommand(
      "git",
      ["status", "--porcelain", "--untracked-files=no"],
      { env: cleanEnv },
    );
    if (initialStatus.stdout.trim()) {
      throw new Error("Release checkout has tracked changes.");
    }
    const provenanceTreeHash = requireTreeHash(
      (await deps.runCommand("git", ["rev-parse", "HEAD^{tree}"], { env: cleanEnv })).stdout.trim(),
    );
    if (releaseMode === "protocol-v1-canary") {
      await requireProtocolBoundaryMarker(deps, protocolV1BoundarySha!, cleanEnv);
    }
    treeHash = provenanceTreeHash;

    phase = "initial_preflight";
    await deps.runCommand("pnpm", ["run", "deploy:preflight"], { env: initialEnv });
    phase = "build";
    // The commit the build bakes in for /api/v1/health. Without it vite.config.ts takes GITHUB_SHA, which here is main's
    // commit when the run was triggered, not the one it releases.
    await deps.runCommand("pnpm", ["run", "build"], { env: { ...cleanEnv, SPOONJOY_SOURCE_SHA: sourceSha } });
    phase = "post_build_posthog";
    await validateProductionPostHogArtifacts(
      deps.readGeneratedWorkerConfig ?? readDefaultGeneratedWorkerConfig,
      deps.readClientBuildMetadata ?? readDefaultClientBuildMetadata,
      deps.readClientBundleSources ?? readDefaultPostHogClientBundleSources,
    );
    phase = "post_build_provenance";
    const postBuildStatus = await deps.runCommand(
      "git",
      ["status", "--porcelain", "--untracked-files=no"],
      { env: cleanEnv },
    );
    if (postBuildStatus.stdout.trim()) {
      throw new Error("Production build changed tracked files.");
    }

    phase = "migration_list";
    const migrationList = await deps.runCommand("pnpm", [
      "exec", "wrangler", "d1", "migrations", "list", "DB", "--remote",
    ], { env: d1Env });
    reviewedMigrations = parsePendingMigrationNames(migrationList.stdout);
    phase = "migration_review";
    for (const migration of reviewedMigrations) {
      const sql = await readImmutableMigration(deps, migration, cleanEnv);
      assertAdditiveMigrationSql(migration, sql);
      reviewedMigrationState.push({ name: migration, sha256: migrationContentHash(sql), sql });
    }

    phase = "current_deployment";
    const deployments = await deps.runCommand(
      "pnpm",
      ["exec", "wrangler", "deployments", "list", "--json"],
      { env: workersEnv },
    );
    previousDeployment = parseCurrentProductionDeployment(deployments.stdout);
    previousVersionId = selectCurrentProductionVersion(deployments.stdout);

    phase = "version_snapshot";
    const versionsBefore = await deps.runCommand(
      "pnpm",
      ["exec", "wrangler", "versions", "list", "--json"],
      { env: workersEnv },
    );

    if (releaseMode !== "atomic-bootstrap") {
      // Production only moves forward: the release must contain the commit production runs now.
      // Bootstrap is exempt because the Worker it replaces may predate source tagging.
      // Atomic modes record these failures as version_snapshot so the artifact lifecycle stays unchanged.
      const isCanaryRelease = releaseMode === "protocol-v1-canary";
      if (isCanaryRelease) phase = "active_version_mapping";
      const previousVersion = await deps.runCommand(
        "pnpm",
        ["exec", "wrangler", "versions", "view", previousVersionId, "--json"],
        { env: workersEnv },
      );
      const previousSourceSha = selectExactVersionSourceSha(previousVersion.stdout, previousVersionId);
      if (isCanaryRelease) {
        phase = "protocol_ancestry";
        await requireAncestor(
          deps,
          protocolV1BoundarySha!,
          sourceSha,
          cleanEnv,
          "Release source is below the protocol-v1 boundary.",
        );
        await requireAncestor(
          deps,
          protocolV1BoundarySha!,
          previousSourceSha,
          cleanEnv,
          "Active Worker source is below the protocol-v1 boundary.",
        );
      }
      await requireAncestor(
        deps,
        previousSourceSha,
        sourceSha,
        cleanEnv,
        "Release source does not contain, or this checkout cannot verify that it contains, the commit production is running; refusing to move production backwards.",
      );
    }

    if (reviewedMigrations.length === 0) {
      migrationApply = "not_needed";
    } else {
      phase = "migration_review";
      const pendingBeforeApply = await deps.runCommand("pnpm", [
        "exec", "wrangler", "d1", "migrations", "list", "DB", "--remote",
      ], { env: d1Env });
      if (!migrationNamesMatch(
        parsePendingMigrationNames(pendingBeforeApply.stdout),
        reviewedMigrationState,
      )) {
        throw new Error("Pending migrations changed before D1 migration apply.");
      }
      const productionD1Config = await readImmutableProductionD1Config(deps, cleanEnv);
      await requireReviewedMigrationState(
        deps,
        reviewedMigrationState,
        treeHash,
        cleanEnv,
      );
      const preMigrationDeployments = await deps.runCommand(
        "pnpm",
        ["exec", "wrangler", "deployments", "list", "--json"],
        { env: workersEnv },
      );
      requireOwnedProductionDeployment(
        preMigrationDeployments.stdout,
        previousDeployment,
        "Active production version changed before D1 migration apply.",
      );
      const productionD1Credentials = requireProductionD1Credentials(d1Env);
      preMigrationBookmark = await readD1RestorePoint(
        productionD1Config,
        productionD1Credentials,
        deps.d1BookmarkFetch ?? fetch,
      );
      console.log(`D1 restore point before migrations: ${preMigrationBookmark}`);

      phase = "migration_apply";
      migrationApply = "attempted";
      try {
        await applyReviewedMigrations(
          reviewedMigrationState,
          productionD1Config,
          productionD1Credentials,
          deps.d1Fetch ?? fetch,
        );
        migrationApply = "succeeded";
        phase = "full_preflight";
      } catch (error) {
        migrationApply = "failed";
        throw error;
      }
      const pendingAfterApply = await deps.runCommand("pnpm", [
        "exec", "wrangler", "d1", "migrations", "list", "DB", "--remote",
      ], { env: d1Env });
      if (parsePendingMigrationNames(pendingAfterApply.stdout).length !== 0) {
        throw new Error("D1 migration apply did not clear the reviewed pending migrations.");
      }
      await requireReviewedMigrationState(
        deps,
        reviewedMigrationState,
        treeHash,
        cleanEnv,
      );
      const postMigrationDeployments = await deps.runCommand(
        "pnpm",
        ["exec", "wrangler", "deployments", "list", "--json"],
        { env: workersEnv },
      );
      requireOwnedProductionDeployment(
        postMigrationDeployments.stdout,
        previousDeployment,
        "Active production version changed during D1 migration apply.",
      );
    }
    phase = "full_preflight";
    await deps.runCommand("pnpm", ["run", "deploy:preflight"], { env: d1Env });

    phase = "deployment_revalidation";
    const currentDeployments = await deps.runCommand(
      "pnpm",
      ["exec", "wrangler", "deployments", "list", "--json"],
      { env: workersEnv },
    );
    requireOwnedProductionDeployment(
      currentDeployments.stdout,
      previousDeployment,
      "Active production version changed during release.",
    );

    if (releaseMode === "protocol-v1-canary") {
      phase = "version_upload";
      // The CLI always supplies the lister; a direct caller without one has no build to archive.
      if (!deps.listClientAssets) throw new Error("Release has no client asset lister for the asset archive.");
      await archiveReleaseAssets({ ...deps, listClientAssets: deps.listClientAssets }, workersEnv);
      await deps.runCommand("pnpm", [
        "exec", "wrangler", "versions", "upload", "--tag", sourceSha,
        "--message", `Spoonjoy source ${sourceSha}`,
      ], { env: workersEnv });
      phase = "version_lookup";
      candidateVersionId = await lookUpUploadedVersion(deps, versionsBefore.stdout, sourceSha, workersEnv);

      phase = "stage_revalidation";
      const preStageDeployments = await deps.runCommand(
        "pnpm",
        ["exec", "wrangler", "deployments", "list", "--json"],
        { env: workersEnv },
      );
      requireOwnedProductionDeployment(
        preStageDeployments.stdout,
        previousDeployment,
        "Active production topology changed before canary staging.",
      );

      phase = "stage";
      staged = true;
      await deps.runCommand("pnpm", [
        "exec", "wrangler", "versions", "deploy", `${candidateVersionId}@0%`, `${previousVersionId}@100%`, "-y",
        "--message", `Stage ${sourceSha} for canary`,
      ], { env: workersEnv });

      phase = "promotion_revalidation";
      let stageOutcome: DeploymentMutationOutcome;
      try {
        stageOutcome = await observeDeploymentMutation(
          deps,
          previousDeployment,
          [
            { versionId: candidateVersionId, percentage: 0 },
            { versionId: previousVersionId, percentage: 100 },
          ],
          workersEnv,
          "Staged production topology changed before canary smoke.",
        );
      } catch (error) {
        rollbackRefusal = "Automatic restoration refused because production no longer matched the staged deployment.";
        throw error;
      }
      if (stageOutcome.disposition === "unchanged") {
        throw new Error("Staged production topology changed before canary smoke.");
      }
      stagedDeployment = stageOutcome.deployment;

      phase = "canary";
      const baseUrl = deps.env?.SPOONJOY_MCP_CANARY_BASE_URL ?? "https://spoonjoy.app";
      await deps.runCommand("pnpm", [
        "run", "smoke:mcp:oauth", "--", "--out", deps.artifactDir, "--worker-version-id", candidateVersionId,
      ], { env: d1Env });
      // The exact-version override can lag the staging call by a few seconds (seen on QA), so the
      // page probe gets the same bounded retries as the other override probes.
      const pageAttempts = requireVerificationAttempts(deps.verificationAttempts);
      for (let attempt = 1; ; attempt += 1) {
        try {
          await (deps.verifyCandidatePages ?? verifyCandidatePages)(baseUrl, candidateVersionId);
          break;
        } catch (error) {
          if (attempt >= pageAttempts) throw error;
          await deps.sleep(VERIFICATION_DELAY_MS);
        }
      }

      phase = "candidate_csp";
      const candidateCspHeaders = await (
        deps.readCandidateCspHeaders ?? readCandidateCspHeaders
      )(baseUrl, candidateVersionId);
      const cspFailures = validateCspHeaderSet(candidateCspHeaders, {
        expectedWorkerVersionId: candidateVersionId,
        postHogHost: deps.postHogHost,
        requireNonce: true,
      });
      if (cspFailures.length > 0) {
        throw new Error(`Candidate CSP validation failed: ${cspFailures.join(", ")}.`);
      }

      phase = "promotion_revalidation";
      try {
        const prePromotionDeployments = await deps.runCommand(
          "pnpm",
          ["exec", "wrangler", "deployments", "list", "--json"],
          { env: workersEnv },
        );
        requireOwnedProductionDeployment(
          prePromotionDeployments.stdout,
          stagedDeployment!,
          "Staged production topology changed before canary promotion.",
        );
      } catch (error) {
        rollbackRefusal = "Automatic restoration refused because production no longer matched the staged deployment.";
        throw error;
      }

      phase = "promote";
      await deps.runCommand("pnpm", [
        "exec", "wrangler", "versions", "deploy", `${candidateVersionId}@100%`, "-y",
        "--message", `Promote ${sourceSha}`,
      ], { env: workersEnv });
      let promotionOutcome: DeploymentMutationOutcome;
      try {
        promotionOutcome = await observeDeploymentMutation(
          deps,
          stagedDeployment!,
          [{ versionId: candidateVersionId, percentage: 100 }],
          workersEnv,
          "Canary promotion did not create the expected production deployment.",
        );
      } catch (error) {
        rollbackRefusal = "Automatic restoration refused because production no longer matched the staged deployment.";
        throw error;
      }
      if (promotionOutcome.disposition === "unchanged") {
        throw new Error("Canary promotion did not create the expected production deployment.");
      }
      promotedDeployment = promotionOutcome.deployment;
      phase = "verify_promotion";
      await waitForProductionDeployment(deps, promotedDeployment, workersEnv);
    } else {
      phase = "atomic_deploy";
      atomicMutationAttempted = true;
      await deps.runCommand("pnpm", [
        "exec", "wrangler", "deploy", "--tag", sourceSha,
        "--message", `Spoonjoy ${releaseMode} ${sourceSha}`,
      ], { env: workersEnv });
      phase = "version_lookup";
      candidateVersionId = await lookUpUploadedVersion(deps, versionsBefore.stdout, sourceSha, workersEnv);
      phase = "verify_promotion";
      const atomicOutcome = await observeDeploymentMutation(
        deps,
        previousDeployment,
        [{ versionId: candidateVersionId, percentage: 100 }],
        workersEnv,
        "Atomic release did not create the expected production deployment.",
      );
      if (atomicOutcome.disposition === "unchanged") {
        throw new Error("Atomic release did not create the expected production deployment.");
      }
      promotedDeployment = atomicOutcome.deployment;
      phase = "verify_promotion";
      await waitForProductionDeployment(deps, promotedDeployment, workersEnv);

      if (releaseMode === "atomic-bootstrap") {
        phase = "bootstrap_probe";
        const baseUrl = deps.env?.SPOONJOY_MCP_CANARY_BASE_URL ?? "https://spoonjoy.app";
        await waitForBootstrapProbe(deps, baseUrl, candidateVersionId);
      }

      phase = "canary";
      await deps.runCommand("pnpm", [
        "run", "smoke:mcp:oauth", "--", "--out", deps.artifactDir, "--worker-version-id", candidateVersionId,
      ], { env: d1Env });
    }

    const result: ReleaseArtifact = {
      status: "promoted",
      sourceSha,
      ...metadata,
      phase: "complete",
      treeHash,
      reviewedMigrations,
      migrationApply,
      databaseRollbackSupported: false,
      ...restorePoint(),
      previousVersionId,
      candidateVersionId,
    };
    phase = "artifact";
    await deps.writeReleaseArtifact(result);
    return result;
  } catch (error) {
    if (phase === "verify_promotion" && isDeploymentOwnershipObservationFailure(error)) {
      rollbackRefusal =
        "Automatic restoration refused because production no longer matched the staged deployment.";
    }
    const failurePhase = phase;
    const failure = sanitize(error);

    if (staged && previousVersionId && candidateVersionId && previousDeployment) {
      if (!rollbackRefusal) {
        try {
          const restorationRefusal =
            "Automatic restoration refused because production no longer matched the staged deployment.";
          let ownershipReconciled = false;
          if (!stagedDeployment) {
            const stageOutcome = await observeDeploymentMutation(
              deps,
              previousDeployment,
              [
                { versionId: candidateVersionId, percentage: 0 },
                { versionId: previousVersionId, percentage: 100 },
              ],
              workersEnv,
              restorationRefusal,
            );
            if (stageOutcome.disposition === "unchanged") {
              staged = false;
            } else {
              stagedDeployment = stageOutcome.deployment;
            }
            ownershipReconciled = true;
          }
          if (staged && stagedDeployment && !promotedDeployment && phase === "promote") {
            const promotionOutcome = await observeDeploymentMutation(
              deps,
              stagedDeployment,
              [{ versionId: candidateVersionId, percentage: 100 }],
              workersEnv,
              restorationRefusal,
            );
            if (promotionOutcome.disposition === "created") {
              promotedDeployment = promotionOutcome.deployment;
            }
            ownershipReconciled = true;
          }
          if (staged && !ownershipReconciled) {
            const currentDeployments = await deps.runCommand(
              "pnpm",
              ["exec", "wrangler", "deployments", "list", "--json"],
              { env: workersEnv },
            );
            const disposition = restorationDisposition(
              currentDeployments.stdout,
              previousDeployment,
              candidateVersionId,
              (promotedDeployment ?? stagedDeployment)!.id,
              true,
              restorationRefusal,
            );
            if (disposition === "already_restored") staged = false;
          }
        } catch {
          rollbackRefusal =
            "Automatic restoration refused because production no longer matched the staged deployment.";
        }
      }
      if (rollbackRefusal) {
        const artifact: ReleaseArtifact = {
          status: "rollback_failed",
          sourceSha,
          ...metadata,
          phase: failurePhase,
          treeHash,
          reviewedMigrations,
          migrationApply,
          databaseRollbackSupported: false,
          ...restorePoint(),
          previousVersionId,
          candidateVersionId,
          failure,
          rollbackFailure: rollbackRefusal,
        };
        try {
          await deps.writeReleaseArtifact(artifact);
        } catch (artifactError) {
          throw new Error(
            `${failure} Rollback failed: ${rollbackRefusal}. Release artifact write also failed: ${sanitize(artifactError)}`,
          );
        }
        throw new Error(`${failure} Rollback failed: ${rollbackRefusal}.`);
      }
      try {
        if (staged) {
          await restoreOwnedProductionDeployment(
            deps,
            previousDeployment,
            (promotedDeployment ?? stagedDeployment)!,
            workersEnv,
            `Restore after failed ${sourceSha}`,
          );
        } else {
          await waitForProductionDeployment(deps, previousDeployment, workersEnv, {
            requiredConsecutiveMatches: 2,
          });
        }
        phase = "verify_rollback";
      } catch (rollbackError) {
        const artifact: ReleaseArtifact = {
          status: "rollback_failed",
          sourceSha,
          ...metadata,
          phase: failurePhase,
          treeHash,
          reviewedMigrations,
          migrationApply,
          databaseRollbackSupported: false,
          ...restorePoint(),
          previousVersionId,
          candidateVersionId,
          failure,
          rollbackFailure: sanitize(rollbackError),
        };
        try {
          await deps.writeReleaseArtifact(artifact);
        } catch (artifactError) {
          throw new Error(
            `${failure} Rollback failed: ${artifact.rollbackFailure}. Release artifact write also failed: ${sanitize(artifactError)}`,
          );
        }
        throw new Error(`${failure} Rollback failed: ${artifact.rollbackFailure}.`);
      }

      return writeFailureArtifact(deps.writeReleaseArtifact, {
        status: "rolled_back",
        sourceSha,
        ...metadata,
        phase: failurePhase,
        treeHash,
        reviewedMigrations,
        migrationApply,
        databaseRollbackSupported: false,
        ...restorePoint(),
        previousVersionId,
        candidateVersionId,
        failure,
      }, error, sanitize);
    }

    const migrationMutationOccurred = migrationApply !== "not_started" && migrationApply !== "not_needed";
    const needsForwardRepair = atomicMutationAttempted || migrationMutationOccurred;
    return writeFailureArtifact(deps.writeReleaseArtifact, {
      status: needsForwardRepair ? "forward_repair_required" : "failed_before_stage",
      sourceSha,
      ...metadata,
      phase: failurePhase,
      ...(treeHash ? { treeHash } : {}),
      reviewedMigrations,
      migrationApply,
      databaseRollbackSupported: false,
      ...restorePoint(),
      ...(previousVersionId ? { previousVersionId } : {}),
      ...(candidateVersionId ? { candidateVersionId } : {}),
      failure,
    }, error, sanitize);
  }
}

export function createReleaseCommandRunner(
  execFileImpl: ExecFileLike = nodeExecFile as unknown as ExecFileLike,
): ReleaseCommandRunner {
  return (command, args, options) => new Promise((resolve, reject) => {
    let flushStdout: () => void = () => undefined;
    let flushStderr: () => void = () => undefined;
    const child = execFileImpl(command, args, {
      encoding: "utf8",
      env: options?.env,
      maxBuffer: 16 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      flushStdout();
      flushStderr();
      if (error) {
        const exitCode = error.code === undefined ? "unknown" : String(error.code);
        reject(new Error(`Command failed with exit code ${exitCode}: ${command} ${args.join(" ")}`));
        return;
      }
      if (stderr.trim() !== "" || findUnexpectedWarnings(stdout).length > 0) {
        reject(new Error(`Command emitted unexpected warning output: ${command}`));
        return;
      }
      resolve({ stdout, stderr });
    });
    if (child && typeof child === "object") {
      flushStdout = streamCommandOutput(
        (child as { stdout?: unknown }).stdout,
        (chunk) => process.stdout.write(chunk),
      );
      flushStderr = streamCommandOutput(
        (child as { stderr?: unknown }).stderr,
        (chunk) => process.stderr.write(chunk),
      );
    }
  });
}

function assertReleaseArtifactLifecycle(artifact: ReleaseArtifact): void {
  assertReleaseLifecycleShape(artifact);
  // Checked after the lifecycle shape, so every lifecycle check stays reachable on every status path:
  // a restore point is recorded only once migrations were about to run, as a D1 Time Travel bookmark.
  const { preMigrationBookmark, migrationApply } = artifact as unknown as Record<string, unknown>;
  if (preMigrationBookmark === undefined) return;
  if (
    !D1_BOOKMARK_PATTERN.test(String(preMigrationBookmark)) ||
    !(typeof migrationApply === "string" && ["attempted", "succeeded", "failed"].includes(migrationApply))
  ) {
    throw new Error("Release artifact lifecycle is invalid.");
  }
}

function assertReleaseLifecycleShape(artifact: ReleaseArtifact): void {
  const value = artifact as unknown as Record<string, unknown>;
  const present = (key: string): boolean => value[key] !== undefined;
  const phase = value.phase;
  const status = value.status;
  const releaseMode = value.releaseMode;
  const reviewedMigrationValue = value.reviewedMigrations;
  const migrationApply = value.migrationApply;
  const fail = (): never => {
    throw new Error("Release artifact lifecycle is invalid.");
  };
  const inSet = (candidate: unknown, options: readonly string[]): boolean => (
    typeof candidate === "string" && options.includes(candidate)
  );
  const reviewedMigrations = Array.isArray(reviewedMigrationValue)
    ? reviewedMigrationValue
    : fail();

  if (!RELEASE_SHA_PATTERN.test(String(value.sourceSha))) fail();
  if (!inSet(releaseMode, ["atomic-bootstrap", "atomic-product-activation", "protocol-v1-canary"])) fail();
  const isCanary = releaseMode === "protocol-v1-canary";
  if (value.deploymentStrategy !== (isCanary ? "gradual" : "atomic")) fail();
  if (isCanary) {
    if (!RELEASE_SHA_PATTERN.test(String(value.protocolV1BoundarySha))) fail();
  } else if (present("protocolV1BoundarySha")) fail();
  if (value.databaseRollbackSupported !== false) fail();
  if (!reviewedMigrations.every((name: unknown) => (
    typeof name === "string" && MIGRATION_NAME_PATTERN.test(name) && !name.includes("..")
  ))) fail();
  if (new Set(reviewedMigrations).size !== reviewedMigrations.length) fail();
  if (!inSet(migrationApply, ["not_started", "not_needed", "attempted", "succeeded", "failed"])) fail();
  if (migrationApply === "not_needed" && reviewedMigrations.length !== 0) fail();
  if (
    inSet(migrationApply, ["attempted", "succeeded", "failed"]) &&
    reviewedMigrations.length === 0
  ) fail();
  for (const key of ["treeHash", "previousVersionId", "candidateVersionId"] as const) {
    if (!present(key)) continue;
    const pattern = key === "treeHash" ? TREE_HASH_PATTERN : WORKER_VERSION_PATTERN;
    if (!pattern.test(String(value[key]))) fail();
  }
  for (const key of ["failure", "rollbackFailure"] as const) {
    if (present(key) && (typeof value[key] !== "string" || value[key].trim().length === 0)) fail();
  }
  if (present("previousVersionId") && present("candidateVersionId")) {
    const equal = value.previousVersionId === value.candidateVersionId;
    if ((phase === "rollback_already_active") !== equal) fail();
  }

  const preDiscoveryPhases = [
    "validate", "provenance", "initial_preflight", "build", "post_build_provenance",
    "post_build_posthog", "migration_list",
  ];
  if (inSet(phase, preDiscoveryPhases) && reviewedMigrations.length !== 0) fail();
  if (phase === "migration_review" && reviewedMigrations.length === 0) fail();

  if (
    isCanary &&
    status === "failed_before_stage" &&
    !inSet(migrationApply, ["not_started", "not_needed"])
  ) fail();

  if (!isCanary) {
    if (phase === "bootstrap_probe" && releaseMode !== "atomic-bootstrap") fail();
    if (status === "failed_before_stage") {
      const atomicEarly = [
        "validate", "provenance", "initial_preflight", "build", "post_build_provenance",
        "post_build_posthog", "migration_list", "migration_review", "current_deployment",
        "version_snapshot",
        // Rollback dispatches run in every release mode and fail before staging in these phases.
        "rollback_version_lookup", "rollback_current_deployment", "rollback_already_active",
        "rollback_active_version_mapping", "rollback_protocol_ancestry",
      ];
      if (!(
        inSet(phase, atomicEarly) ||
        (phase === "full_preflight" && migrationApply === "not_needed") ||
        (phase === "deployment_revalidation" && inSet(migrationApply, ["not_started", "not_needed"]))
      )) {
        fail();
      }
    }
  }

  const noFailures = (): boolean => !present("failure") && !present("rollbackFailure");
  const completeFields = (): boolean => (
    phase === "complete" && present("treeHash") && present("previousVersionId") &&
    present("candidateVersionId") && noFailures()
  );

  if (status === "promoted") {
    if (!completeFields() || !inSet(migrationApply, ["not_needed", "succeeded"])) fail();
    return;
  }
  if (status === "rollback_promoted") {
    if (!completeFields() || migrationApply !== "not_needed" || reviewedMigrations.length !== 0) fail();
    return;
  }
  if (status === "rolled_back" || status === "rollback_failed") {
    if (
      !inSet(phase, [
        "stage", "canary", "candidate_csp", "promotion_revalidation", "promote",
        "verify_promotion", "artifact",
      ]) ||
      !present("treeHash") ||
      !present("previousVersionId") ||
      !present("candidateVersionId") ||
      !present("failure") ||
      !inSet(migrationApply, ["not_needed", "succeeded"])
    ) fail();
    if ((status === "rollback_failed") !== present("rollbackFailure")) fail();
    return;
  }
  if (status === "forward_repair_required") {
    const migrationRepairPhase = inSet(phase, [
      "migration_apply", "full_preflight", "deployment_revalidation",
    ]) || (
      isCanary && inSet(phase, ["version_upload", "version_lookup", "stage_revalidation"])
    );
    const atomicRepairPhase = !isCanary && inSet(phase, [
      "atomic_deploy", "version_lookup", "verify_promotion", "bootstrap_probe", "artifact",
    ]);
    if (
      (!migrationRepairPhase && !atomicRepairPhase) ||
      !present("treeHash") ||
      !present("previousVersionId") ||
      !present("failure") ||
      present("rollbackFailure")
    ) fail();
    const needsCandidate = (
      isCanary && phase === "stage_revalidation"
    ) || (
      !isCanary && inSet(phase, ["verify_promotion", "bootstrap_probe", "artifact"])
    );
    if (needsCandidate !== present("candidateVersionId")) fail();
    if (phase === "migration_apply" && migrationApply !== "failed") fail();
    if (inSet(phase, ["full_preflight", "deployment_revalidation"]) && migrationApply !== "succeeded") fail();
    if (
      isCanary &&
      inSet(phase, ["version_upload", "version_lookup", "stage_revalidation"]) &&
      migrationApply !== "succeeded"
    ) fail();
    if (
      phase !== "migration_apply" &&
      phase !== "full_preflight" &&
      phase !== "deployment_revalidation" &&
      phase !== "version_upload" &&
      phase !== "version_lookup" &&
      phase !== "stage_revalidation" &&
      !inSet(migrationApply, ["not_needed", "succeeded"])
    ) fail();
    return;
  }
  if (status !== "failed_before_stage" || !present("failure") || present("rollbackFailure")) fail();

  const allowedFailurePhases = [
    "validate", "provenance", "initial_preflight", "build", "post_build_provenance",
    "post_build_posthog", "migration_list", "migration_review", "full_preflight",
    "current_deployment", "deployment_revalidation", "version_snapshot", "version_upload", "version_lookup",
    "stage_revalidation",
    "rollback_version_lookup", "rollback_current_deployment", "rollback_already_active",
    "protocol_ancestry", "rollback_protocol_ancestry", "active_version_mapping",
    "rollback_active_version_mapping",
  ];
  if (!inSet(phase, allowedFailurePhases)) fail();

  if (inSet(phase, ["protocol_ancestry", "active_version_mapping"])) {
    if (migrationApply !== "not_started") fail();
  } else if (inSet(phase, [
    "rollback_version_lookup", "rollback_current_deployment", "rollback_already_active",
    "rollback_protocol_ancestry", "rollback_active_version_mapping",
  ])) {
    if (migrationApply !== "not_needed") fail();
  } else if (inSet(phase, ["validate", "provenance"])) {
    if (!inSet(migrationApply, isCanary ? ["not_started", "not_needed"] : ["not_started"])) fail();
  } else if (inSet(phase, [
    "initial_preflight", "build", "post_build_provenance", "post_build_posthog",
    "migration_list", "migration_review", "current_deployment", "version_snapshot",
  ])) {
    if (migrationApply !== "not_started") fail();
  }

  const treeRequired = inSet(phase, [
    "initial_preflight", "build", "post_build_provenance", "post_build_posthog",
    "migration_list", "migration_review", "migration_apply", "full_preflight",
    "current_deployment", "deployment_revalidation", "version_snapshot",
    "version_upload", "version_lookup", "stage_revalidation", "rollback_version_lookup", "rollback_current_deployment",
    "rollback_already_active", "protocol_ancestry", "rollback_protocol_ancestry",
    "active_version_mapping", "rollback_active_version_mapping",
  ]);
  if (treeRequired !== present("treeHash")) fail();

  const previousOptional = phase === "rollback_current_deployment" || phase === "migration_review";
  const previousRequired = inSet(phase, [
    "version_snapshot", "migration_apply", "full_preflight", "deployment_revalidation", "version_upload", "version_lookup",
    "stage_revalidation", "rollback_already_active", "protocol_ancestry", "rollback_protocol_ancestry",
    "active_version_mapping", "rollback_active_version_mapping",
  ]);
  if (!previousOptional && previousRequired !== present("previousVersionId")) fail();

  const candidateRequired = inSet(phase, [
    "stage_revalidation", "rollback_current_deployment", "rollback_already_active", "rollback_protocol_ancestry",
    "rollback_active_version_mapping",
  ]);
  if (candidateRequired !== present("candidateVersionId")) fail();
}

export async function writeReleaseArtifactFile(
  artifactDir: string,
  artifact: ReleaseArtifact,
): Promise<void> {
  assertReleaseArtifactLifecycle(artifact);
  const sanitized: ReleaseArtifact = {
    status: artifact.status,
    sourceSha: artifact.sourceSha,
    releaseMode: artifact.releaseMode,
    deploymentStrategy: artifact.deploymentStrategy,
    ...(artifact.protocolV1BoundarySha
      ? { protocolV1BoundarySha: artifact.protocolV1BoundarySha }
      : {}),
    phase: artifact.phase,
    ...(artifact.treeHash ? { treeHash: artifact.treeHash } : {}),
    reviewedMigrations: [...artifact.reviewedMigrations],
    migrationApply: artifact.migrationApply,
    databaseRollbackSupported: false,
    ...(artifact.preMigrationBookmark ? { preMigrationBookmark: artifact.preMigrationBookmark } : {}),
    ...(artifact.previousVersionId ? { previousVersionId: artifact.previousVersionId } : {}),
    ...(artifact.candidateVersionId ? { candidateVersionId: artifact.candidateVersionId } : {}),
    ...(artifact.failure ? { failure: sanitizedFailure(artifact.failure) } : {}),
    ...(artifact.rollbackFailure ? { rollbackFailure: sanitizedFailure(artifact.rollbackFailure) } : {}),
  };
  assertReleaseArtifactLifecycle(sanitized);
  await mkdir(artifactDir, { recursive: true });
  await writeFile(
    path.join(artifactDir, RELEASE_ARTIFACT_NAME),
    `${JSON.stringify(sanitized, null, 2)}\n`,
    { encoding: "utf8", mode: 0o600 },
  );
}

interface ReleaseCliOptions {
  artifactDir: string;
  releaseSha: string;
  releaseMode: ReleaseMode;
  protocolV1BoundarySha?: string;
  rollbackVersionId?: string;
}

export function parseReleaseCliOptions(argv: readonly string[], env: NodeJS.ProcessEnv): ReleaseCliOptions {
  let artifactDir = "mcp-oauth-canary-artifacts";
  let releaseSha = env.SOURCE_SHA ?? env.GITHUB_SHA ?? "";
  const releaseModeValue: unknown = env.SPOONJOY_RELEASE_MODE;
  const protocolV1BoundarySha = env.SPOONJOY_PROTOCOL_V1_BOUNDARY_SHA;
  let rollbackVersionId: string | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const option = argv[index];
    const value = argv[index + 1];
    if (
      option === "--source-sha" ||
      option === "--artifact-dir" ||
      option === "--rollback-version-id"
    ) {
      if (!value || value.startsWith("--")) throw new Error(`${option} requires a value.`);
      if (option === "--source-sha") releaseSha = value;
      else if (option === "--artifact-dir") artifactDir = value;
      else {
        rollbackVersionId = requireWorkerVersionId(value, "Rollback version");
      }
      index += 1;
      continue;
    }
    throw new Error(`Unknown production release option: ${option}`);
  }

  const releaseMode = requireReleaseMode(releaseModeValue);
  const boundary = requireProtocolBoundary(releaseMode, protocolV1BoundarySha);
  return {
    artifactDir,
    releaseMode,
    releaseSha: requireReleaseSha(releaseSha),
    ...(boundary ? { protocolV1BoundarySha: boundary } : {}),
    ...(rollbackVersionId ? { rollbackVersionId } : {}),
  };
}

interface ReleaseCliDeps {
  argv?: readonly string[];
  d1Fetch?: typeof fetch;
  d1BookmarkFetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  execFileImpl?: ExecFileLike;
  readBootstrapProbe?: (
    baseUrl: string,
    expectedVersionId: string,
  ) => Promise<BootstrapProbeResult>;
  readClientBuildMetadata?: () => Promise<Record<string, unknown>>;
  readClientBundleSources?: () => Promise<readonly string[]>;
  readGeneratedWorkerConfig?: () => Promise<Record<string, unknown>>;
  readWranglerConfig?: () => Promise<Record<string, unknown>>;
  readCandidateCspHeaders?: (baseUrl: string, candidateVersionId: string) => Promise<Headers>;
  readPublicWorkerVersion?: (baseUrl: string) => Promise<string | null>;
  verifyCandidatePages?: (baseUrl: string, candidateVersionId: string) => Promise<void>;
  listClientAssets?: () => Promise<readonly string[]>;
  runCommand?: ReleaseCommandRunner;
  sleep?: (milliseconds: number) => Promise<void>;
  verificationAttempts?: number;
  writeReleaseArtifact?: (artifactDir: string, artifact: ReleaseArtifact) => Promise<void>;
}

export async function runProductionReleaseCli(deps: ReleaseCliDeps): Promise<ReleaseArtifact> {
  const env = deps.env ?? process.env;
  const options = parseReleaseCliOptions(deps.argv ?? [], env);
  const wrangler = await (
    deps.readWranglerConfig ?? (async () => JSON.parse(
      await readFile("wrangler.json", "utf8"),
    ) as Record<string, unknown>)
  )();
  const shared = {
    artifactDir: options.artifactDir,
    env,
    postHogHost: resolvePostHogBuildHost(wrangler),
    readBootstrapProbe: deps.readBootstrapProbe,
    readClientBuildMetadata: deps.readClientBuildMetadata,
    readClientBundleSources: deps.readClientBundleSources,
    readCandidateCspHeaders: deps.readCandidateCspHeaders ?? readCandidateCspHeaders,
    readGeneratedWorkerConfig: deps.readGeneratedWorkerConfig,
    readPublicWorkerVersion: deps.readPublicWorkerVersion ?? readPublicWorkerVersion,
    verifyCandidatePages: deps.verifyCandidatePages,
    listClientAssets: deps.listClientAssets ?? listClientAssetNames,
    releaseSha: options.releaseSha,
    releaseMode: options.releaseMode,
    ...(options.protocolV1BoundarySha
      ? { protocolV1BoundarySha: options.protocolV1BoundarySha }
      : {}),
    runCommand: deps.runCommand ?? createReleaseCommandRunner(deps.execFileImpl),
    sleep: deps.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))),
    ...(deps.verificationAttempts === undefined ? {} : { verificationAttempts: deps.verificationAttempts }),
    writeReleaseArtifact: (artifact: ReleaseArtifact) => (
      deps.writeReleaseArtifact ?? writeReleaseArtifactFile
    )(options.artifactDir, artifact),
  };
  if (options.rollbackVersionId) {
    return runProductionRollback({ ...shared, rollbackVersionId: options.rollbackVersionId });
  }
  return runProductionCanaryRelease({
    ...shared,
    ...(deps.d1Fetch ? { d1Fetch: deps.d1Fetch } : {}),
    ...(deps.d1BookmarkFetch ? { d1BookmarkFetch: deps.d1BookmarkFetch } : {}),
  });
}

/* istanbul ignore if -- @preserve the CLI boundary delegates to the fully tested function above. */
if (import.meta.url === `file://${process.argv[1]}`) {
  runProductionReleaseCli({ argv: process.argv.slice(2) }).catch((error) => {
    console.error(sanitizedFailure(error, cloudflareCredentialValues(process.env)));
    process.exitCode = 1;
  });
}
