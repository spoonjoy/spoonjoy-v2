/**
 * Spoonjoy push relay: the one place that holds Apple's push keys (APNs), so any Spoonjoy server,
 * spoonjoy.app or one someone runs at home, can notify the Spoonjoy iPhone, iPad and Mac app.
 *
 *   GET  /health       whether the relay is up, and whether its Apple keys and relay keys are set.
 *   POST /v1/servers   a server registers its address and gets a relay key, limited per IP address.
 *   POST /v1/send      with that key as a bearer token: one notification to one device. The relay
 *                      signs Apple's provider token (ES256, one per key and 30-minute window)
 *                      with the key for the send's environment, sends to
 *                      api.push.apple.com or api.sandbox.push.apple.com and answers with Apple's
 *                      status. `revoke: true` means Apple says the token is dead, so the server
 *                      stops sending to that device.
 *
 * It keeps nothing: a relay key is the server's id signed with RELAY_KEY_SECRET (HMAC-SHA256), so
 * checking one needs no storage, and the rate limits count by key, by a hash of the device token
 * and by IP address, each per Cloudflare location. Payloads and tokens pass through and are never
 * logged, and the Worker records no invocation logs (wrangler.json), so request headers aren't kept
 * either. A server id listed in
 * REVOKED_SERVER_IDS is refused.
 *
 * Apple limits a key made for a single app to one of its two services, so there are two keys:
 * APNS_KEY_P8 and APNS_KEY_ID for production, APNS_SANDBOX_KEY_P8 and APNS_SANDBOX_KEY_ID for
 * development (APNS_TEAM_ID, a var, is for both). Until an environment's key is set, a send to it
 * answers 503 not_configured; until RELAY_KEY_SECRET is set, so does registering.
 */

/** The Workers Rate Limiting binding (wrangler.json `ratelimits`). */
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface RelayEnv {
  /** The app's bundle id, which APNs calls the topic. */
  APNS_TOPIC: string;
  /** The Apple developer team that owns the keys. */
  APNS_TEAM_ID?: string;
  /** The production APNs auth key's id (the XXXXXXXXXX in AuthKey_XXXXXXXXXX.p8). */
  APNS_KEY_ID?: string;
  /** The production APNs auth key: the .p8 file's PEM text. */
  APNS_KEY_P8?: string;
  /** The sandbox APNs auth key's id. */
  APNS_SANDBOX_KEY_ID?: string;
  /** The sandbox APNs auth key: the .p8 file's PEM text. */
  APNS_SANDBOX_KEY_P8?: string;
  /** Signs relay keys. */
  RELAY_KEY_SECRET?: string;
  /** Server ids, separated by commas, whose keys the relay refuses. */
  REVOKED_SERVER_IDS?: string;
  REGISTER_LIMITER: RateLimiter;
  SEND_KEY_LIMITER: RateLimiter;
  SEND_TOKEN_LIMITER: RateLimiter;
}

export interface RelayDeps {
  fetch: typeof fetch;
  /** Milliseconds since the epoch. */
  now: () => number;
  log: (line: string) => void;
}

/**
 * Where servers reach the relay. It moves to https://push.spoonjoy.app once the spoonjoy.app zone is
 * in this Cloudflare account; docs/push-relay.md lists the steps, and the tests check the workflow and
 * docs give this address. Relay keys are signed with the Worker's own secret, so keys servers hold
 * keep working at the new address.
 */
export const RELAY_URL = "https://spoonjoy-push-relay.mendelow-studio.workers.dev";

export const APNS_HOSTS = {
  production: "https://api.push.apple.com",
  development: "https://api.sandbox.push.apple.com",
} as const;
export type ApnsEnvironment = keyof typeof APNS_HOSTS;

/**
 * Apple refuses a provider token older than an hour, and one team key's tokens renewed more often
 * than every 20 minutes. Every instance of the relay dates its token to the start of the same
 * 30-minute window, so across all of them Apple sees one new token every 30 minutes, each at most
 * 30 minutes old when used.
 */
export const PROVIDER_TOKEN_WINDOW_MS = 30 * 60_000;
export const APNS_TIMEOUT_MS = 10_000;
/** Apple's limit on an alert's payload. */
export const MAX_PAYLOAD_BYTES = 4096;
export const MAX_BASE_URL_LENGTH = 2048;
const MAX_BODY_BYTES = 16_384;
const MAX_COLLAPSE_ID_BYTES = 64;
/** Printable ASCII, since it goes in a header. */
const COLLAPSE_ID = /^[\x20-\x7e]{1,64}$/;
/** Device tokens are 32 bytes (64 hex digits) today; Apple says they may grow. */
const DEVICE_TOKEN = /^[0-9a-f]{64,200}$/i;
const KEY_PREFIX = "sjr1";
// Changing this label makes every relay key issued under the old one fail.
const KEY_LABEL = "spoonjoy push relay key v1";
/**
 * Apple's reasons that mean the token will never work for this app. Not BadDeviceToken: Apple
 * also gives it for a good token sent to the other environment's host.
 */
const DEAD_TOKEN_REASONS = new Set(["DeviceTokenNotForTopic", "Unregistered"]);
/**
 * Apple's reasons that mean the relay's own key or token is at fault. For a key sent to the service
 * it isn't for, Apple answers BadEnvironmentKeyInToken; its docs say BadEnvironmentKeyIdInToken.
 */
const PROVIDER_TOKEN_REASONS = new Set([
  "BadEnvironmentKeyIdInToken",
  "BadEnvironmentKeyInToken",
  "ExpiredProviderToken",
  "InvalidProviderToken",
  "MissingProviderToken",
  "TooManyProviderTokenUpdates",
  "UnrelatedKeyIdInToken",
]);

const encoder = new TextEncoder();

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

function refuse(status: number, error: string, message: string): Response {
  return json({ error, message }, status);
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64url(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

function present(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

type ApnsKey = { teamId: string; keyId: string; p8: string };

/** Apple's key for one of its services, or null until it's set. */
function apnsKey(env: RelayEnv, environment: ApnsEnvironment): ApnsKey | null {
  const teamId = present(env.APNS_TEAM_ID);
  const keyId = present(environment === "production" ? env.APNS_KEY_ID : env.APNS_SANDBOX_KEY_ID);
  const p8 = present(environment === "production" ? env.APNS_KEY_P8 : env.APNS_SANDBOX_KEY_P8);
  return teamId && keyId && p8 ? { teamId, keyId, p8 } : null;
}

export function apnsConfigured(env: RelayEnv, environment: ApnsEnvironment): boolean {
  return apnsKey(env, environment) !== null;
}

// ---- Relay keys --------------------------------------------------------------------------------

async function keySigner(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

/** A new server's id and its relay key, `sjr1.<id>.<signature>`. */
export async function issueRelayKey(secret: string): Promise<{ serverId: string; relayKey: string }> {
  const serverId = base64url(crypto.getRandomValues(new Uint8Array(16)));
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", await keySigner(secret), encoder.encode(`${KEY_LABEL}\u0000${serverId}`)));
  return { serverId, relayKey: `${KEY_PREFIX}.${serverId}.${base64url(signature)}` };
}

/** The server id a relay key was issued to, or null when this secret didn't sign it. */
export async function verifyRelayKey(secret: string, relayKey: string): Promise<string | null> {
  const parts = relayKey.split(".");
  if (parts.length !== 3 || parts[0] !== KEY_PREFIX || !/^[A-Za-z0-9_-]{22}$/.test(parts[1]) || !/^[A-Za-z0-9_-]{43}$/.test(parts[2])) {
    return null;
  }
  const [, serverId, signature] = parts;
  const valid = await crypto.subtle.verify("HMAC", await keySigner(secret), fromBase64url(signature), encoder.encode(`${KEY_LABEL}\u0000${serverId}`));
  return valid ? serverId : null;
}

function revokedServers(env: RelayEnv): Set<string> {
  return new Set((env.REVOKED_SERVER_IDS ?? "").split(",").map((id) => id.trim()).filter(Boolean));
}

// ---- Apple's provider token --------------------------------------------------------------------

type CachedProviderToken = { token: string; window: number; identity: string };
/** One token per environment, so one per key: a send to one service never renews the other key's token. */
const cachedProviderTokens = new Map<ApnsEnvironment, CachedProviderToken>();

/** Forget the cached provider tokens (tests). */
export function resetProviderTokenCache(): void {
  cachedProviderTokens.clear();
}

async function importApnsKey(p8: string): Promise<CryptoKey> {
  const body = p8.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  return crypto.subtle.importKey("pkcs8", fromBase64url(body), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
}

/**
 * Apple's provider token for one of its services: a JWT signed with that service's key (ES256),
 * issued at the start of the current 30-minute window (PROVIDER_TOKEN_WINDOW_MS) and reused until
 * the window ends.
 */
export async function providerToken(env: RelayEnv, environment: ApnsEnvironment, now: number): Promise<string> {
  const { teamId, keyId, p8 } = apnsKey(env, environment)!;
  const identity = `${teamId}.${keyId}.${p8}`;
  const window = Math.floor(now / PROVIDER_TOKEN_WINDOW_MS) * PROVIDER_TOKEN_WINDOW_MS;
  const cached = cachedProviderTokens.get(environment);
  if (cached?.identity === identity && cached.window === window) return cached.token;
  const header = base64url(encoder.encode(JSON.stringify({ alg: "ES256", kid: keyId })));
  const claims = base64url(encoder.encode(JSON.stringify({ iss: teamId, iat: window / 1000 })));
  const signingInput = `${header}.${claims}`;
  // WebCrypto's ECDSA signature is r || s, which is JWS's ES256 form already.
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, await importApnsKey(p8), encoder.encode(signingInput)),
  );
  const token = `${signingInput}.${base64url(signature)}`;
  cachedProviderTokens.set(environment, { token, window, identity });
  return token;
}

// ---- Requests ----------------------------------------------------------------------------------

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return null;
  const text = await request.text();
  if (encoder.encode(text).length > MAX_BODY_BYTES) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function sha256Hex(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value.toLowerCase())));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function clientIp(request: Request): string {
  return request.headers.get("cf-connecting-ip") ?? "unknown";
}

async function register(request: Request, env: RelayEnv, deps: RelayDeps): Promise<Response> {
  const secret = present(env.RELAY_KEY_SECRET);
  if (!secret) return refuse(503, "not_configured", "This relay can't issue keys yet.");
  if (!(await env.REGISTER_LIMITER.limit({ key: `ip:${clientIp(request)}` })).success) {
    return refuse(429, "rate_limited", "Too many registrations from this address; try again in a minute.");
  }
  const body = await readJson(request);
  const baseUrl = body?.baseUrl;
  let url: URL | null = null;
  if (typeof baseUrl === "string" && baseUrl.length <= MAX_BASE_URL_LENGTH) {
    try {
      url = new URL(baseUrl);
    } catch {
      url = null;
    }
  }
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) {
    return refuse(400, "invalid_request", "Send { baseUrl } with your server's http:// or https:// address.");
  }
  const issued = await issueRelayKey(secret);
  deps.log(JSON.stringify({ event: "server-registered", serverId: issued.serverId, origin: url.origin }));
  return json(issued, 201);
}

type SendRequest = {
  token: string;
  environment: ApnsEnvironment;
  payload: Record<string, unknown>;
  payloadText: string;
  pushType: "alert" | "background";
  collapseId?: string;
  expiration?: number;
};

function parseSend(body: Record<string, unknown> | null): SendRequest | string {
  if (!body) return "The body must be a JSON object.";
  const { token, environment, payload, pushType = "alert", collapseId, expiration } = body;
  if (typeof token !== "string" || !DEVICE_TOKEN.test(token)) return "token must be the device token in hex.";
  if (environment !== "production" && environment !== "development") return "environment must be development or production.";
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return "payload must be an object.";
  const aps = (payload as Record<string, unknown>).aps;
  if (!aps || typeof aps !== "object" || Array.isArray(aps)) return "payload.aps must be an object.";
  const payloadText = JSON.stringify(payload);
  if (encoder.encode(payloadText).length > MAX_PAYLOAD_BYTES) return `payload must be at most ${MAX_PAYLOAD_BYTES} bytes.`;
  if (pushType !== "alert" && pushType !== "background") return "pushType must be alert or background.";
  if (collapseId !== undefined && (typeof collapseId !== "string" || !COLLAPSE_ID.test(collapseId))) {
    return `collapseId must be at most ${MAX_COLLAPSE_ID_BYTES} printable ASCII characters.`;
  }
  if (expiration !== undefined && (typeof expiration !== "number" || !Number.isInteger(expiration) || expiration < 0)) {
    return "expiration must be a whole number of seconds since 1970.";
  }
  return {
    token: token.toLowerCase(),
    environment,
    payload: payload as Record<string, unknown>,
    payloadText,
    pushType,
    ...(collapseId === undefined ? {} : { collapseId }),
    ...(expiration === undefined ? {} : { expiration }),
  };
}

async function postToApple(env: RelayEnv, send: SendRequest, token: string, deps: RelayDeps): Promise<Response> {
  const headers: Record<string, string> = {
    authorization: `bearer ${token}`,
    "apns-topic": env.APNS_TOPIC,
    "apns-push-type": send.pushType,
    // Apple requires priority 5 for background pushes; alerts go at once.
    "apns-priority": send.pushType === "background" ? "5" : "10",
    "content-type": "application/json",
  };
  if (send.collapseId) headers["apns-collapse-id"] = send.collapseId;
  if (send.expiration !== undefined) headers["apns-expiration"] = String(send.expiration);
  return deps.fetch(`${APNS_HOSTS[send.environment]}/3/device/${send.token}`, {
    method: "POST",
    headers,
    body: send.payloadText,
    signal: AbortSignal.timeout(APNS_TIMEOUT_MS),
  });
}

async function appleReason(response: Response): Promise<string | null> {
  const text = await response.text();
  try {
    const reason = (JSON.parse(text) as { reason?: unknown }).reason;
    return typeof reason === "string" ? reason : null;
  } catch {
    return null;
  }
}

async function send(request: Request, env: RelayEnv, deps: RelayDeps): Promise<Response> {
  const secret = present(env.RELAY_KEY_SECRET);
  const auth = request.headers.get("authorization") ?? "";
  const relayKey = /^Bearer\s+(\S+)$/i.exec(auth)?.[1];
  const serverId = secret && relayKey ? await verifyRelayKey(secret, relayKey) : null;
  if (!serverId) return refuse(401, "unauthorized", "Send your relay key as a bearer token.");
  if (revokedServers(env).has(serverId)) return refuse(403, "revoked", "This relay key was revoked.");
  if (!(await env.SEND_KEY_LIMITER.limit({ key: `server:${serverId}` })).success) {
    return refuse(429, "rate_limited", "Too many notifications from this server; try again in a minute.");
  }
  const parsed = parseSend(await readJson(request));
  if (typeof parsed === "string") return refuse(400, "invalid_request", parsed);
  if (!(await env.SEND_TOKEN_LIMITER.limit({ key: `token:${await sha256Hex(parsed.token)}` })).success) {
    return refuse(429, "rate_limited", "Too many notifications to this device; try again in a minute.");
  }
  if (!apnsConfigured(env, parsed.environment)) {
    return refuse(503, "not_configured", `This relay has no Apple push key for ${parsed.environment} yet.`);
  }

  let token: string;
  try {
    token = await providerToken(env, parsed.environment, deps.now());
  } catch (error) {
    deps.log(JSON.stringify({ event: "apns-key-unreadable", environment: parsed.environment, error: error instanceof Error ? error.name : "Error" }));
    return refuse(503, "misconfigured", "This relay's Apple push key can't be read.");
  }
  let response: Response;
  try {
    response = await postToApple(env, parsed, token, deps);
  } catch (error) {
    deps.log(JSON.stringify({ event: "apns-unreachable", serverId, error: error instanceof Error ? error.name : "Error" }));
    return refuse(502, "apns_unreachable", "Apple's push service didn't answer.");
  }
  const reason = response.ok ? null : await appleReason(response);
  const revoke = response.status === 410 || (reason !== null && DEAD_TOKEN_REASONS.has(reason));
  // Apple refusing the relay's own token fails every send, so it gets its own event to alert on.
  const event = reason !== null && PROVIDER_TOKEN_REASONS.has(reason) ? "provider-token-refused" : "sent";
  deps.log(JSON.stringify({ event, serverId, environment: parsed.environment, status: response.status, reason }));
  return json({ status: response.status, reason, apnsId: response.headers.get("apns-id"), revoke });
}

export async function handle(request: Request, env: RelayEnv, deps: RelayDeps): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/health" && (request.method === "GET" || request.method === "HEAD")) {
    return json({
      ok: true,
      service: "spoonjoy-push-relay",
      apns: apnsConfigured(env, "production") ? "configured" : "not configured",
      apnsSandbox: apnsConfigured(env, "development") ? "configured" : "not configured",
      registration: present(env.RELAY_KEY_SECRET) ? "open" : "not configured",
    });
  }
  if (pathname === "/v1/servers") {
    return request.method === "POST" ? register(request, env, deps) : refuse(405, "method_not_allowed", "Use POST.");
  }
  if (pathname === "/v1/send") {
    return request.method === "POST" ? send(request, env, deps) : refuse(405, "method_not_allowed", "Use POST.");
  }
  return refuse(404, "not_found", "See https://github.com/spoonjoy/spoonjoy-v2/blob/main/docs/push-relay.md");
}

export default {
  fetch(request: Request, env: RelayEnv): Promise<Response> {
    return handle(request, env, { fetch: (input, init) => fetch(input, init), now: Date.now, log: (line) => console.log(line) });
  },
};
