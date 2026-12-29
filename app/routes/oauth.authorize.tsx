import type { Route } from "./+types/oauth.authorize";
import type { ReactNode } from "react";
import { data, useLoaderData } from "react-router";
import { getRequestDb } from "~/lib/route-platform.server";
import { d1UnavailableHeaders } from "~/lib/d1-write-retry.server";
import {
  handleOAuthAuthorizeAction,
  loadOAuthAuthorize,
  oauthAuthorizeTelemetryFor,
  oauthAuthorizeTelemetryForRequest,
  withOAuthAuthorizeTelemetry,
  type AuthorizeView,
  type OAuthAuthorizeTelemetryMetadata,
} from "~/lib/oauth-routes.server";
import { getOAuthClient } from "~/lib/oauth-server.server";
import {
  getOAuthProviderHint,
  redirectTo,
  resolveOAuthProviderHintStartPath,
} from "~/lib/oauth-route.server";
import { enforceRateLimit, rateLimitedResponse, type RateLimitScope } from "~/lib/rate-limit.server";
import {
  captureEvent,
  requestContentBytes,
  resolvePostHogServerConfig,
  safeHeaderHost,
  userAgentFamily,
} from "~/lib/analytics-server";
import { resolveIssuerOrigin } from "~/lib/oauth-metadata.server";
import { claim } from "~/lib/ouro/claims";
import { Collapsible } from "~/components/ouro/collapsible/collapsible";
import { DescriptionList } from "~/components/ouro/description-list/description-list";
import { Heading } from "~/components/ouro/text/heading";
import { Button } from "~/components/ouro/button/button";
import { Text } from "~/components/ouro/text/text";
import { OAUTH_FORM_ACTION_ORIGIN_HEADER } from "~/lib/security-headers.server";
import { OAUTH_SCOPE_LABELS } from "~/lib/oauth-scope-labels";
import { safeOAuthClientDisplayName } from "~/lib/oauth-client-metadata";
import { claim } from "~/lib/ouro/claims";

// Per-IP throttle on the OAuth 2.1 authorize endpoint — applied to both the
// loader (consent screen / login-gate redirect) and the action (Approve/Deny).
// Cheap to call; runs before any DB work.
async function checkAuthorizeRateLimit(request: Request, env: { API_IP_RATE_LIMITER?: unknown } | null | undefined) {
  const rateLimit = await enforceRateLimit({
    ip: request.headers.get("CF-Connecting-IP"),
    ipLimiter: env?.API_IP_RATE_LIMITER as Parameters<typeof enforceRateLimit>[0]["ipLimiter"],
  });
  if (!rateLimit.allowed) {
    return {
      response: rateLimitedResponse(rateLimit.retryAfterSeconds),
      scope: rateLimit.scope,
    };
  }
  return null;
}

function safeIssuerHost(request: Request, baseUrl: string | null | undefined): string | undefined {
  try {
    return safeHeaderHost(resolveIssuerOrigin(request.url, baseUrl));
  } catch {
    return undefined;
  }
}

function observeOAuthAuthorizeResult(
  args: Pick<Route.LoaderArgs, "context" | "request">,
  input: {
    phase: "loader" | "action";
    response: Response;
    startedAt: number;
    telemetry?: OAuthAuthorizeTelemetryMetadata;
    rateLimitScope?: RateLimitScope;
  },
): Response {
  const cloudflare = args.context.cloudflare;
  const env = cloudflare?.env;
  const waitUntil = cloudflare?.ctx?.waitUntil ? cloudflare.ctx.waitUntil.bind(cloudflare.ctx) : undefined;
  if (!env || !waitUntil) return input.response;

  const postHogConfig = resolvePostHogServerConfig(env);
  if (!postHogConfig.enabled) return input.response;

  const telemetry = { ...oauthAuthorizeTelemetryFor(input.response), ...input.telemetry };
  waitUntil(captureEvent(postHogConfig, {
    event: "spoonjoy.oauth.authorize",
    distinctId: telemetry.principalId ?? telemetry.clientId ?? "anon",
    properties: {
      route_template: "/oauth/authorize",
      phase: input.phase,
      method: args.request.method,
      status: input.response.status,
      outcome: telemetry.outcome ?? (input.response.status >= 400 ? "error" : undefined),
      client_id: telemetry.clientId,
      principal_id: telemetry.principalId,
      login_route: telemetry.loginRoute,
      login_method: telemetry.loginMethod,
      decision: telemetry.decision,
      error_code: telemetry.errorCode,
      state_class: telemetry.stateClass,
      scope: telemetry.scope,
      resource: telemetry.resource,
      request_bytes: requestContentBytes(args.request),
      request_host: safeHeaderHost(args.request.url),
      issuer_host: safeIssuerHost(args.request, env.SPOONJOY_BASE_URL),
      origin_host: safeHeaderHost(args.request.headers.get("Origin")),
      referrer_host: safeHeaderHost(args.request.headers.get("Referer")),
      user_agent_family: userAgentFamily(args.request.headers.get("User-Agent")),
      rate_limit_scope: input.rateLimitScope,
      latency_ms: Math.max(0, Date.now() - input.startedAt),
    },
  }));

  return input.response;
}

function observeOAuthAuthorizeView(
  args: Pick<Route.LoaderArgs, "context" | "request">,
  input: {
    view: AuthorizeView;
    startedAt: number;
  },
): AuthorizeView {
  observeOAuthAuthorizeResult(args, {
    phase: "loader",
    response: new Response(null, { status: 200 }),
    startedAt: input.startedAt,
    telemetry: oauthAuthorizeTelemetryFor(input.view),
  });
  return input.view;
}

export function meta({ data }: Route.MetaArgs) {
  if (data?.kind === "consent") {
    const appName = safeOAuthClientDisplayName(data.clientName);
    return [
      { title: `Authorize ${appName} - Spoonjoy` },
      { name: "description", content: `${appName} is requesting access to your Spoonjoy kitchen.` },
    ];
  }
  if (data?.kind === "error" || data?.kind === "leave") {
    return [
      { title: "Connection problem - Spoonjoy" },
      { name: "description", content: "There was a problem with this Spoonjoy connection request." },
    ];
  }
  return [
    { title: "Authorize access - Spoonjoy" },
    { name: "description", content: "Authorize an app to access your Spoonjoy kitchen." },
  ];
}

export function headers({
  parentHeaders,
  loaderHeaders,
  actionHeaders,
  errorHeaders,
}: Route.HeadersArgs) {
  const result = new Headers(parentHeaders);
  for (const source of [loaderHeaders, actionHeaders, errorHeaders]) {
    if (!source) continue;
    for (const [name, value] of source) result.set(name, value);
  }
  return result;
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const startedAt = Date.now();
  const limited = await checkAuthorizeRateLimit(request, context.cloudflare?.env);
  if (limited) {
    throw observeOAuthAuthorizeResult({ request, context }, {
      phase: "loader",
      response: limited.response,
      startedAt,
      telemetry: {
        ...(await oauthAuthorizeTelemetryForRequest(request, "loader")),
        outcome: "rate_limited",
        errorCode: "rate_limited",
      },
      rateLimitScope: limited.scope,
    });
  }
  const db = await getRequestDb(context);
  const result = await loadOAuthAuthorize(request, db, context.cloudflare?.env);
  // Redirects (login gate / error back to the client) are thrown so React
  // Router performs them; consent/error views are returned for rendering.
  if (result instanceof Response) {
    const telemetry = oauthAuthorizeTelemetryFor(result);
    if (telemetry.outcome === "login_redirect" && getOAuthProviderHint(request)) {
      const clientId = new URL(request.url).searchParams.get("client_id")!;
      const client = await getOAuthClient(
        db,
        clientId,
        resolveIssuerOrigin(request.url, context.cloudflare?.env?.SPOONJOY_BASE_URL),
      );
      const providerStartPath = resolveOAuthProviderHintStartPath(request, client);
      if (providerStartPath) {
        const providerResponse = withOAuthAuthorizeTelemetry(redirectTo(providerStartPath), telemetry);
        // Keeps the first-party login marker the sign-in redirect set.
        const marker = result.headers.get("Set-Cookie");
        if (marker) providerResponse.headers.append("Set-Cookie", marker);
        throw observeOAuthAuthorizeResult({ request, context }, {
          phase: "loader",
          response: providerResponse,
          startedAt,
        });
      }
    }
    throw observeOAuthAuthorizeResult({ request, context }, {
      phase: "loader",
      response: result,
      startedAt,
    });
  }
  const view = observeOAuthAuthorizeView({ request, context }, { view: result, startedAt });
  // The database was briefly unavailable: the page says so, and a reload tries again.
  if (view.kind === "error" && view.retryable) return data(view, { status: 503, headers: d1UnavailableHeaders() });
  if (view.kind !== "consent") return view;
  return data(view, {
    headers: {
      [OAUTH_FORM_ACTION_ORIGIN_HEADER]: new URL(view.params.redirectUri).origin,
    },
  });
}

export async function action({ request, context }: Route.ActionArgs) {
  const startedAt = Date.now();
  const limited = await checkAuthorizeRateLimit(request, context.cloudflare?.env);
  if (limited) {
    return observeOAuthAuthorizeResult({ request, context }, {
      phase: "action",
      response: limited.response,
      startedAt,
      telemetry: {
        ...(await oauthAuthorizeTelemetryForRequest(request, "action")),
        outcome: "rate_limited",
        errorCode: "rate_limited",
      },
      rateLimitScope: limited.scope,
    });
  }
  const db = await getRequestDb(context);
  const response = await handleOAuthAuthorizeAction(request, db, context.cloudflare?.env);
  return observeOAuthAuthorizeResult({ request, context }, {
    phase: "action",
    response,
    startedAt,
  });
}

function ConnectorConsentShell({ children }: { children: ReactNode }) {
  return (
    <div className="px-5 py-8 sm:px-8 sm:py-10">
      <section className="mx-auto w-full max-w-2xl">
        {children}
      </section>
    </div>
  );
}

function scopeItems(scope: string): string[] {
  const scopes = scope.split(" ").filter(Boolean);
  return Array.from(new Set(scopes.map((item) => OAUTH_SCOPE_LABELS[item] ?? item)));
}

export default function OAuthAuthorize() {
  const view = useLoaderData<AuthorizeView>();

  if (view.kind === "error") {
    return (
      <ConnectorConsentShell>
        <p className="font-sj-ui text-xs font-semibold uppercase tracking-[0.18em] text-[var(--sj-ink-soft)]">
          Kitchen connection
        </p>
        <Heading level={1} size="xl" className="mt-3">Connection problem</Heading>
        <Text tone="muted" className="mt-4" role="alert">
          {view.message}
        </Text>
      </ConnectorConsentShell>
    );
  }

  const appName = safeOAuthClientDisplayName(view.clientName);
  if (view.kind === "leave") {
    return (
      <ConnectorConsentShell>
        <p className="font-sj-ui text-xs font-semibold uppercase tracking-[0.18em] text-[var(--sj-ink-soft)]">
          Kitchen connection
        </p>
        <Heading level={1} size="xl" className="mt-3">Connection problem</Heading>
        <Text tone="muted" className="mt-4 leading-7">
          {appName} asked to connect to your kitchen, but its request has a mistake in it.{" "}
          {claim("This request gave it no access.", { source: { test: "test/lib/oauth-routes.server.test.ts::loadOAuthAuthorize > gives an app nothing for a faulty request" }, verify: [{ testExists: "test/lib/oauth-routes.server.test.ts::loadOAuthAuthorize > gives an app nothing for a faulty request" }] })}
        </Text>
        <div className="mt-6 border-y border-[var(--sj-border)] py-4" role="alert">
          <p className="mb-1 font-sj-ui text-sm font-semibold text-[var(--sj-ink)]">Unverified app</p>
          <Text tone="muted">
            Continuing leaves Spoonjoy for <span className="break-all font-semibold text-[var(--sj-ink)]">{new URL(view.continueUrl).origin}</span> and
            tells it what went wrong. Continue only if you recognize this site and started the connection.
          </Text>
        </div>
        <div className="mt-6 grid gap-3 sm:flex sm:flex-wrap">
          <Button className="w-full sm:w-auto" href="/">Stay on Spoonjoy</Button>
          <Button className="w-full sm:w-auto" href={view.continueUrl} variant="outline" tone="secondary">
            Continue to this site
          </Button>
        </div>
      </ConnectorConsentShell>
    );
  }

  const redirectOrigin = new URL(view.params.redirectUri).origin;
  const resourceLabel = view.params.resource || "REST API";
  // The warning names what the app can actually do: kitchen:write can change anything in the
  // kitchen, while kitchen:read only reads it. A read-only request must not be told it can make
  // changes (audit 2026-10-09).
  const requestedScopes = view.scope.split(" ");
  const kitchenAccess = requestedScopes.includes("kitchen:write")
    ? `${appName} can make broad kitchen changes.`
    : requestedScopes.includes("kitchen:read")
      ? `${appName} can read your whole kitchen, including your recipes, cookbooks and shopping list, but cannot change anything.`
      : null;
  const accessItems = scopeItems(view.scope);
  return (
    <ConnectorConsentShell>
      <p className="font-sj-ui text-xs font-semibold uppercase tracking-[0.18em] text-[var(--sj-ink-soft)]">
        Kitchen connection
      </p>
      <div className="mt-4 border-y border-[var(--sj-border)] py-4" role="alert">
        {view.isClaude ? null : (
          <p className="mb-1 font-sj-ui text-sm font-semibold text-[var(--sj-ink)]">Unverified app</p>
        )}
        <Text tone="muted">
          Sends you back to <span className="break-all font-semibold text-[var(--sj-ink)]">{redirectOrigin}</span>.{" "}
          {view.isClaude
            ? "Approve only if you started this connection."
            : "Approve only if you recognize this site and started the connection."}
        </Text>
      </div>
      <Heading level={1} size="xl" className="mt-3">Connect {appName} to Spoonjoy</Heading>
      <Text tone="muted" className="mt-4 leading-7">
        {appName} wants access to your Spoonjoy kitchen.
      </Text>

      <div className="mt-6 border-y border-[var(--sj-border)] py-5">
        <h2 className="font-sj-ui text-sm font-semibold text-[var(--sj-ink)]">Access requested</h2>
        <ul className="mt-3 space-y-2 text-sm/6 text-[var(--sj-ink)]">
          {accessItems.map((item) => (
            <li key={item} className="flex gap-2">
              <span aria-hidden="true">-</span>
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </div>

      {kitchenAccess ? (
        <Text tone="muted" className="mt-4" role="alert">
          {kitchenAccess}{view.isClaude ? null : " Approve only if this is the connection you started."}
        </Text>
      ) : null}
      <Text tone="muted" className="mt-4">
        This connection stays active while {appName} keeps using it. {claim("It ends when you disconnect it, sign out everywhere, or leave it unused for 180 days.", { source: { test: "test/routes/account-settings.test.tsx::Account Settings Route > action - API and app access > disconnects an OAuth app by revoking refresh and live access credentials" }, verify: [{ testExists: "test/routes/account-settings.test.tsx::Account Settings Route > action - API and app access > disconnects an OAuth app by revoking refresh and live access credentials" }, { testExists: "test/routes/account-settings-sessions.test.tsx::Account settings - revocable sessions > bearer credentials > sign out everywhere revokes API tokens, agent tokens, OAuth and MCP connections, unused codes and approved agent requests" }, { testExists: "test/lib/oauth-server.server.test.ts::connector token issuance + rotation > refresh token reuse and expiry > refuses a refresh token 180 days after it was issued and ends the connection" }, { testExists: "test/lib/oauth-server.server.test.ts::connector token issuance + rotation > refresh token reuse and expiry > gives every rotation a fresh 180-day window, so an active client stays connected" }] })}
      </Text>

      <Collapsible title="Connection details" className="mt-5">
        <DescriptionList
          items={[
            { term: "Redirect origin", details: redirectOrigin },
            { term: "Client id", details: view.params.clientId },
            { term: "Resource", details: resourceLabel },
          ]}
        />
      </Collapsible>

      <div className="mt-6 grid gap-3 sm:flex sm:flex-wrap">
        <form method="post">
          <input type="hidden" name="consent_token" value={view.consentToken} />
          <Button className="w-full sm:w-auto" type="submit" name="decision" value="approve">
            Approve access
          </Button>
        </form>
        <form method="post">
          <input type="hidden" name="consent_token" value={view.consentToken} />
          <Button className="w-full sm:w-auto" type="submit" name="decision" value="deny" variant="outline" tone="secondary">
            Deny
          </Button>
        </form>
      </div>
    </ConnectorConsentShell>
  );
}
