import { browserSendsUsageCounts } from "~/domains/platform";

export const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";

const TRUE_ENV_VALUES = new Set(["1", "true", "yes", "on"]);
const SAFE_CLIENT_EVENT_NAMES = new Set([
  "spoonjoy.action",
  "spoonjoy.developer.docs.viewed",
  "spoonjoy.developer.playground.viewed",
  "spoonjoy.developer.playground.surface_selected",
  "spoonjoy.developer.playground.operation_selected",
  "spoonjoy.developer.playground.auth_mode_selected",
  "spoonjoy.developer.playground.sign_in_clicked",
  "spoonjoy.developer.playground.request_submitted",
  "spoonjoy.developer.playground.response_received",
]);
const SAFE_CLIENT_PROPERTY_KEYS = new Set([
  "action",
  "auth_flow_count",
  "auth_mode",
  "auth_status",
  "client_scenario_count",
  "experiment",
  "method",
  "ms",
  "operation_auth",
  "operation_count",
  "operation_group",
  "operation_id",
  "operation_kind",
  "operation_risk",
  "outcome",
  "page",
  "request_body_present",
  "response_status",
  "response_status_class",
  "surface",
  "validation_error_count",
  "latency_bucket",
  "version",
]);
const SAFE_CLIENT_STRING_PATTERN = /^[A-Za-z0-9 _./:{}-]+$/;
const SECRET_VALUE_PATTERN = /\b(?:sj|ort|sjdc|oac)_[A-Za-z0-9_-]+\b/i;
const UNSAFE_STRING_PATTERN = /(?:https?:\/\/|\?|#|Bearer\s+|Authorization|Cookie|clientMutationId|code_verifier|raw_|request_body|response_body)/i;

export type PostHogEnv = {
  readonly VITE_POSTHOG_KEY?: string | boolean;
  readonly VITE_POSTHOG_HOST?: string | boolean;
  readonly VITE_POSTHOG_DISABLED?: string | boolean;
};

export type SafeClientTelemetryEventName =
  | "spoonjoy.action"
  | "spoonjoy.developer.docs.viewed"
  | "spoonjoy.developer.playground.viewed"
  | "spoonjoy.developer.playground.surface_selected"
  | "spoonjoy.developer.playground.operation_selected"
  | "spoonjoy.developer.playground.auth_mode_selected"
  | "spoonjoy.developer.playground.sign_in_clicked"
  | "spoonjoy.developer.playground.request_submitted"
  | "spoonjoy.developer.playground.response_received";

export type SafeClientTelemetryProperties = Record<string, string | number | boolean | null | undefined>;

export type PostHogCaptureClient = {
  capture?: (event: string, properties?: Record<string, string | number | boolean | null>) => void;
} | null | undefined;

export type PostHogConfig =
  | { enabled: true; key: string; host: string }
  | { enabled: false; reason: "disabled" | "missing-key" };

export function isTruthyEnvFlag(value: string | boolean | undefined) {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return false;

  return TRUE_ENV_VALUES.has(value.trim().toLowerCase());
}

function readEnvString(value: string | boolean | undefined) {
  return typeof value === "string" ? value.trim() : "";
}

export function resolvePostHogConfig(env: PostHogEnv): PostHogConfig {
  if (isTruthyEnvFlag(env.VITE_POSTHOG_DISABLED)) {
    return { enabled: false, reason: "disabled" };
  }

  const key = readEnvString(env.VITE_POSTHOG_KEY);
  if (!key) {
    return { enabled: false, reason: "missing-key" };
  }

  return {
    enabled: true,
    key,
    host: readEnvString(env.VITE_POSTHOG_HOST) || DEFAULT_POSTHOG_HOST,
  };
}

export function toAnalyticsPageUrl(location: Pick<Location | URL, "origin" | "pathname">) {
  return `${location.origin}${location.pathname}`;
}

type PostHogEvent = { properties: Record<string, unknown>; $set?: Record<string, unknown>; $set_once?: Record<string, unknown> };

const ADDRESS = /^https?:\/\//i;
// The words a search engine passed on, as PostHog keeps them for the event, the visit and the person; and the page's
// title, which can be a recipe's.
const TYPED_WORDS = /^(?:(?:\$session_entry_|\$initial_)?ph_keyword|title)$/;

function withoutQuery(text: string) {
  if (ADDRESS.test(text)) return text.split(/[?#]/, 1)[0];
  return text.replace(/[^\s"'<>]+/g, (word) => word.replace(/^([^?#]*\/[^?#]*)[?#].*$/, "$1"));
}

function withoutTypedWords(value: unknown): unknown {
  if (typeof value === "string") return withoutQuery(value);
  if (Array.isArray(value)) return value.map(withoutTypedWords);
  if (value && Object.getPrototypeOf(value) === Object.prototype) return privateProperties(value as Record<string, unknown>);
  return value;
}

function privateProperties(properties: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(properties)
    .filter(([name]) => !TYPED_WORDS.test(name))
    .map(([name, value]) => [name, withoutTypedWords(value)]));
}

/**
 * PostHog's `before_send`. PostHog adds details of its own to every event, such as where the visit began, and a query
 * can hold what a person typed into search. This cuts every address at its query or hash, also inside error messages,
 * drops searched words and page titles, and keeps PostHog from storing the visitor's IP address or place.
 * Once counts are turned off for this browser, pages already open drop every event here.
 */
export function makeEventPrivate<Event extends PostHogEvent>(event: Event | null): Event | null {
  if (!event || !browserSendsUsageCounts()) return null;
  const safe = {
    ...event,
    properties: { ...privateProperties(event.properties), $ip: "0.0.0.0", $geoip_disable: true },
  };
  for (const key of ["$set", "$set_once"] as const) {
    const person = event[key];
    if (person) safe[key] = privateProperties(person);
  }
  return safe;
}

/**
 * How the browser's PostHog runs. Everything that reports outside `before_send`, or that records what is on the page,
 * is off: flag requests, session replay, clicks, heatmaps and page timings.
 */
export function postHogClientOptions(host: string) {
  return {
    api_host: host,
    before_send: makeEventPrivate,
    capture_pageview: false, // app/root.tsx sends these as the route changes
    capture_pageleave: true,
    capture_exceptions: true,
    advanced_disable_flags: true,
    disable_session_recording: true,
    disable_surveys: true,
    autocapture: false,
    capture_dead_clicks: false,
    capture_heatmaps: false,
    capture_performance: false,
  } as const;
}

export function responseStatusClass(status: number) {
  if (!Number.isFinite(status) || status <= 0) return "network";
  const hundreds = Math.floor(status / 100);
  if (hundreds >= 2 && hundreds <= 5) return `${hundreds}xx`;
  return "unknown";
}

export function latencyBucket(elapsedMs: number | null | undefined) {
  if (typeof elapsedMs !== "number" || !Number.isFinite(elapsedMs) || elapsedMs < 0) return "unknown";
  if (elapsedMs < 100) return "lt_100ms";
  if (elapsedMs < 500) return "100_499ms";
  if (elapsedMs < 1500) return "500_1499ms";
  if (elapsedMs < 5000) return "1500_4999ms";
  return "gte_5000ms";
}

function safeClientPropertyValue(value: unknown) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (!SAFE_CLIENT_STRING_PATTERN.test(trimmed)) return undefined;
  if (SECRET_VALUE_PATTERN.test(trimmed) || UNSAFE_STRING_PATTERN.test(trimmed)) return undefined;
  return trimmed;
}

export function safeClientTelemetryProperties(properties: Record<string, unknown>) {
  const safe: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (!SAFE_CLIENT_PROPERTY_KEYS.has(key)) continue;
    const safeValue = safeClientPropertyValue(value);
    if (safeValue !== undefined) safe[key] = safeValue;
  }
  return safe;
}

export function captureSafeClientEvent(
  client: PostHogCaptureClient,
  event: string,
  properties: Record<string, unknown> = {},
) {
  if (!client?.capture || !SAFE_CLIENT_EVENT_NAMES.has(event)) return;
  client.capture(event, safeClientTelemetryProperties(properties));
}
