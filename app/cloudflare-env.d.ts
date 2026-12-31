import type { ServerBuild } from "react-router";

export {};

declare global {
  type D1Database = unknown;

  const process: {
    env: Record<string, string | undefined>;
  };

  interface R2ObjectBody {
    body: BodyInit | null;
    /** Stored size in bytes. */
    size: number;
    /** The object's ETag, quoted, ready for an ETag header. */
    httpEtag: string;
    httpMetadata?: {
      contentType?: string;
    };
    arrayBuffer(): Promise<ArrayBuffer>;
  }

  interface R2Bucket {
    get(key: string, options?: { range?: { offset: number; length: number } }): Promise<R2ObjectBody | null>;
    /** The object's size and metadata without its body, or null when there is no such key. */
    head(key: string): Promise<{ size: number } | null>;
    put(
      key: string,
      value: Blob | ArrayBuffer | ArrayBufferView | ReadableStream,
      options?: { httpMetadata?: { contentType?: string } }
    ): Promise<unknown>;
    /** Deletes one key or, in one call, up to 1000 keys. */
    delete(keys: string | string[]): Promise<void>;
    /** Starts an upload in parts to `key`; storage holds the parts until it is completed or aborted. */
    createMultipartUpload(key: string, options?: { httpMetadata?: { contentType?: string } }): Promise<R2MultipartUpload>;
    /** The upload in parts started earlier, by its key and upload id; this makes no request of its own. */
    resumeMultipartUpload(key: string, uploadId: string): R2MultipartUpload;
  }

  interface R2UploadedPart {
    partNumber: number;
    etag: string;
  }

  interface R2MultipartUpload {
    readonly key: string;
    readonly uploadId: string;
    uploadPart(partNumber: number, value: ReadableStream | ArrayBuffer | ArrayBufferView | string | Blob): Promise<R2UploadedPart>;
    abort(): Promise<void>;
    complete(uploadedParts: R2UploadedPart[]): Promise<unknown>;
  }

  interface ExecutionContext {
    waitUntil(promise: Promise<unknown>): void;
    passThroughOnException(): void;
  }

  interface ScheduledController {
    cron: string;
    scheduledTime: number;
    noRetry(): void;
  }

  interface ExportedHandler<Environment = unknown> {
    fetch(
      request: Request,
      env: Environment,
      ctx: ExecutionContext
    ): Response | Promise<Response>;
    scheduled?(
      controller: ScheduledController,
      env: Environment,
      ctx: ExecutionContext
    ): void | Promise<void>;
    // A queue's bodies are whatever was sent; the handler checks them.
    queue?(batch: MessageBatch<unknown>, env: Environment, ctx: ExecutionContext): void | Promise<void>;
  }

  /** A Cloudflare Queue producer binding: the slice platform jobs use. */
  interface Queue<Body> {
    send(body: Body, options?: { delaySeconds?: number }): Promise<void>;
  }

  /** One delivery of a queued message. */
  interface QueueMessage<Body> {
    readonly body: Body;
    /** 1 on the first delivery. */
    readonly attempts: number;
    ack(): void;
    retry(options?: { delaySeconds?: number }): void;
  }

  interface MessageBatch<Body> {
    readonly messages: readonly QueueMessage<Body>[];
  }

  /**
   * Cloudflare's native Workers Rate Limiting binding (sliding window).
   * Configured in wrangler.json under the supported `ratelimits` binding array.
   */
  interface RateLimitBinding {
    limit(input: { key: string }): Promise<{ success: boolean }>;
  }

  interface WorkerVersionMetadata {
    id: string;
    tag: string;
    timestamp: string;
  }

  interface Env {
    DB?: D1Database;
    /** A mail provider for account mail, in the shape of Cloudflare's `send_email` binding; see transactional-email.server.ts. */
    EMAIL?: { send(message: { to: string; from: string; subject: string; text: string; html?: string }): Promise<unknown> };
    /** Secret: the Azure Communication Services connection string that production's account mail goes through. */
    SPOONJOY_AZURE_EMAIL_CONNECTION?: string;
    /** The From address for account mail, which the provider must allow. */
    SPOONJOY_EMAIL_FROM?: string;
    /** "capture" (QA) writes account mail to the EmailOutbox table instead of sending it. */
    SPOONJOY_EMAIL_MODE?: string;
    /** Secrets for the one text the Android list's phone numbers get (android-launch.server.ts): the account's SID, an API key's SID and secret, and the number that sends. */
    TWILIO_ACCOUNT?: string;
    TWILIO_KEY?: string;
    TWILIO_SECRET?: string;
    TWILIO_FROM?: string;
    PHOTOS?: R2Bucket;
    /** The Cloudflare Queue that carries platform jobs (app/domains/platform/ports/jobs.ts). Absent until a job kind ships. */
    JOBS?: Queue<import("~/domains/platform").JobMessage>;
    /** Sliding-window throttle for authenticated bearer-token traffic. */
    API_TOKEN_RATE_LIMITER?: RateLimitBinding;
    /** Sliding-window throttle for anonymous IP-based traffic to /api/*. */
    API_IP_RATE_LIMITER?: RateLimitBinding;
    /** Tighter per-IP throttle for anonymous auth attempts (login/signup/passkey). */
    AUTH_IP_RATE_LIMITER?: RateLimitBinding;
    /** Per-user throttle on AI ingredient parses (ingredient-parse.server.ts). */
    INGREDIENT_PARSE_RATE_LIMITER?: RateLimitBinding;
    CF_VERSION_METADATA?: WorkerVersionMetadata;
    COOK_SESSIONS?: DurableObjectNamespace;
    COOK_SESSION_BOOTSTRAP_MODE?: string;
    /** "v1" serves cook-session protocol v1 (cross-device cook progress); unset keeps the inert 503. */
    COOK_SESSION_PROTOCOL?: string;
    /** "apply" lets the photo sweep move unreferenced photos to quarantine; "off" stops it; anything else is a dry run. */
    PHOTO_SWEEP_MODE?: string;
    SPOONJOY_CSP_MODE?: string;
    /** Feature flags on for everyone: "all" (QA) or names (app/domains/platform/flags); unset in production. */
    SPOONJOY_FLAGS?: string;
    /** Feature flags on for chosen users, as JSON from user id to names or "all" (app/domains/platform/flags). */
    SPOONJOY_FLAG_USERS?: string;
    /** Comma-separated usernames who may review /moderation. */
    SPOONJOY_MODERATOR_USERNAMES?: string;
    /** "true" only on a self-hosted server (self-host/config.mjs): its first account is its admin (app/lib/server-access.server.ts). */
    SPOONJOY_SELF_HOSTED?: string;
    /** Only on a self-hosted server: the server's backups and account mail, answered by self-host/host-api.mjs. */
    SELF_HOST?: Fetcher;
    /** "smtp" only on a self-hosted server whose owner set SPOONJOY_SMTP_HOST: account mail goes out through SELF_HOST. */
    SPOONJOY_SELF_HOST_MAIL?: string;
    /** A self-hosted server's sign-ups, "open" or "invite", over its admin's switch. */
    SPOONJOY_SIGNUPS?: string;
    /** "1" only on a per-run QA Worker: handleError writes one scrubbed console.error line per error. */
    SPOONJOY_QA_ERROR_LOGS?: string;
    /** Share of successful fast API reads that send an analytics event (0 to 1; unset = 1). */
    SPOONJOY_API_EVENT_SAMPLE_RATE?: string;
    VITE_POSTHOG_HOST?: string;
    SESSION_SECRET?: string;
    SPOONJOY_BASE_URL?: string;
    SPOONJOY_ALLOW_INSECURE_LOCAL_SESSIONS?: string;
    OPENAI_API_KEY?: string;
    GOOGLE_API_KEY?: string;
    GEMINI_API_KEY?: string;
    GEMINI_IMAGE_MODEL?: string;
    /** Native app feature paths switched off without an app build: none, a comma list of features, or JSON (native-kill-switches.server.ts). */
    SPOONJOY_NATIVE_KILL_SWITCHES?: string;
    /** "off" stops every AI generation (kill switch). */
    SPOONJOY_AI_IMAGE_GENERATION?: string;
    /** Global AI generations per UTC day across all users; default 200. */
    SPOONJOY_AI_DAILY_GENERATION_BUDGET?: string;
    GEMINI_IMAGE_TIMEOUT_MS?: string;
    GEMINI_TEXT_MODEL?: string;
    GEMINI_TEXT_TIMEOUT_MS?: string;
    IMAGE_PROVIDER_PRIMARY?: string;
    IMAGE_PROVIDER_FALLBACKS?: string;
    INGREDIENT_PARSE_PROVIDER?: string;
    INGREDIENT_PARSE_MODEL?: string;
    INGREDIENT_PARSE_TIMEOUT_MS?: string;
    INGREDIENT_PARSE_MAX_RETRIES?: string;
    GOOGLE_CLIENT_ID?: string;
    GOOGLE_CLIENT_SECRET?: string;
    GITHUB_CLIENT_ID?: string;
    GITHUB_CLIENT_SECRET?: string;
    APPLE_CLIENT_ID?: string;
    APPLE_NATIVE_CLIENT_ID?: string;
    APPLE_NATIVE_CLIENT_IDS?: string;
    APPLE_TEAM_ID?: string;
    APPLE_KEY_ID?: string;
    APPLE_PRIVATE_KEY?: string;
    APPLE_OAUTH_CALLBACK_MODE?: string;
    APPLE_OAUTH_CLEAN_CALLBACK_REGISTERED?: string;
    VAPID_PUBLIC_KEY?: string;
    VAPID_PRIVATE_KEY?: string;
    VAPID_SUBJECT?: string;
    /** The push relay for the Apple apps' notifications (docs/push-relay.md): the relay's workers.dev address (DEFAULT_PUSH_RELAY_URL) unless set, or "off". */
    SPOONJOY_PUSH_RELAY_URL?: string;
    /** This server's relay key, from the relay's POST /v1/servers. Without it, notifications go to browsers only. */
    SPOONJOY_PUSH_RELAY_KEY?: string;
    POSTHOG_KEY?: string;
    POSTHOG_HOST?: string;
    POSTHOG_DISABLED?: string;
    /** The launch watch (workers/uptime-monitor/launches.ts). A self-hosted server has none. */
    LAUNCH_WATCH?: { fetch(url: string, init: RequestInit): Promise<Response> };
  }

  interface CloudflareEnvironment extends Env {}
}

declare module "react-router" {
  interface AppLoadContext {
    cloudflare?: {
      env?: Env | null;
      ctx?: ExecutionContext;
      /** The time zone Cloudflare places the request's network in (`request.cf.timezone`): an estimate. */
      timeZone?: string;
    };
    /**
     * Per-request CSP nonce, generated in `workers/app.ts`. Used for the
     * selected CSP `script-src` AND the SSR inline `<script>` nonces (read in
     * `entry.server.tsx`, provided via `NonceContext`).
     */
    nonce?: string;
  }
}

declare module "virtual:react-router/server-build" {
  const build: ServerBuild;
  export default build;
}
