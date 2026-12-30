import type { Route } from "./+types/login";
import { useRef } from "react";
import { Form as RouterForm, redirectDocument, data, useActionData, useLoaderData } from "react-router";
import { getRequestDb } from "~/lib/route-platform.server";
import { authenticateUserByEmailOrUsername, authenticateUserByEmailOrUsernameOnD1, lookupUserIdByEmailOrUsername } from "~/lib/auth.server";
import { authTelemetryFromContext } from "~/lib/auth-telemetry.server";
import { recordSignInFailed, recordSignInSucceeded } from "~/lib/sign-in-outcome.server";
import { recordAccountSignIn } from "~/lib/account-activity.server";
import { d1UnavailableHeaders, isD1Unavailable } from "~/lib/d1-write-retry.server";
import { requestD1 } from "~/lib/d1-read.server";
import { createUserSession, getUserId, sanitizeSessionRedirect } from "~/lib/session.server";
import { claimPendingAppleLinkFromCookie } from "~/lib/pending-apple-link.server";
import { enforceAuthRateLimit } from "~/lib/rate-limit.server";
import { OAuthButtonGroup, OAuthError } from "~/components/oauth";
import { Separator } from "~/components/ouro/separator/separator";
import { getConfiguredOAuthProviders, getOidcButtonLabel, type OAuthProvider } from "~/lib/env.server";
import { getOAuthEnv } from "~/lib/oauth-route.server";
import { takePasswordChanged } from "~/lib/password-changed-notice.server";
import { passwordResetAvailable } from "~/lib/password-reset.server";
import { AuthPage } from "~/components/auth/auth-page";
import { PasskeySignInButton } from "~/components/auth/PasskeySignInButton";
import { Alert } from "~/components/ouro/alert/alert";
import { Form } from "~/components/ouro/form/form";
import { TextField } from "~/components/ouro/text-field/text-field";
import { Button } from "~/components/ouro/button/button";
import { Link } from "~/components/ouro/link/link";
import { Text } from "~/components/ouro/text/text";
import { useFormErrors } from "~/hooks/use-form-errors";
import { useRedirectToWithHash } from "~/hooks/use-redirect-hash";

interface ActionData {
  errors?: {
    identifier?: string;
    password?: string;
    general?: string;
  };
}

interface LoaderData {
  oauthError?: string;
  oauthProviders: OAuthProvider[];
  /** The server owner's label for its OpenID Connect button, when one is set up. */
  oidcLabel?: string;
  /** A password change sent this browser here: it landed, and its answer was lost. */
  passwordChanged?: true;
  /** True where reset links can be mailed, so "Forgot password?" leads somewhere. */
  passwordReset: boolean;
}

function requiresPostLoginDocumentReload(redirectTo: string): boolean {
  return new URL(redirectTo, "https://spoonjoy.app").pathname === "/oauth/authorize";
}

export function meta({}: Route.MetaArgs) {
  return [
    { title: "Log in - Spoonjoy" },
    { name: "description", content: "Log in to your Spoonjoy kitchen." },
  ];
}

// Loader - redirect if already logged in, handle OAuth errors
export async function loader({ request, context }: Route.LoaderArgs) {
  const userId = await getUserId(request, context.cloudflare?.env);
  const url = new URL(request.url);
  if (userId) {
    // Somebody who signed in elsewhere meanwhile gets the page they came for. An app's authorization page needs a
    // document load.
    throw redirectDocument(sanitizeSessionRedirect(url.searchParams.get("redirectTo"), "/"));
  }

  // Check for OAuth error in URL search params
  const oauthError = url.searchParams.get("oauthError");
  const oauthProviders = getConfiguredOAuthProviders(getOAuthEnv(context));
  const oidcLabel = getOidcButtonLabel(getOAuthEnv(context));
  const passwordReset = passwordResetAvailable(context.cloudflare?.env);

  if (oauthError) {
    return { oauthError, oauthProviders, oidcLabel, passwordReset } as LoaderData;
  }

  const noticeTaken = await takePasswordChanged(context.cloudflare?.env, request);
  if (noticeTaken) {
    const loaded: LoaderData = { oauthProviders, oidcLabel, passwordReset, passwordChanged: true };
    return data(loaded, { headers: { "Set-Cookie": noticeTaken } });
  }

  return { oauthProviders, oidcLabel, passwordReset } as LoaderData;
}

export { keepPageWhenLost as clientAction } from "~/lib/lost-request";

// Action - handle login form submission
export async function action(args: Route.ActionArgs) {
  try {
    return await signIn(args);
  } catch (error) {
    // The page stays, with what the person typed, instead of giving way to the error page.
    if (!isD1Unavailable(error)) throw error;
    const telemetry = authTelemetryFromContext(args.context);
    recordSignInFailed(telemetry.captureEvent.bind(telemetry), { method: "password", platform: "web", failureReason: "database_unavailable" });
    return data({ errors: { general: "Spoonjoy's database isn't answering, so this sign-in didn't go through. Try again in a moment." } }, { status: 503, headers: d1UnavailableHeaders() });
  }
}

async function signIn({ request, context }: Route.ActionArgs) {
  const telemetry = authTelemetryFromContext(context);
  const capture = telemetry.captureEvent.bind(telemetry);
  // Throttle before any password work so brute-force can't burn bcrypt cycles.
  const rateLimit = await enforceAuthRateLimit(request, context.cloudflare?.env?.AUTH_IP_RATE_LIMITER);
  if (!rateLimit.allowed) {
    recordSignInFailed(capture, { method: "password", platform: "web", failureReason: "rate_limited" });
    return data(
      { errors: { general: "Too many attempts. Please wait a moment and try again." } },
      { status: 429 },
    );
  }

  const formData = await request.formData();
  const identifier = (formData.get("identifier") ?? formData.get("email"))?.toString().trim() ?? "";
  const password = formData.get("password")?.toString() || "";

  const url = new URL(request.url);
  const redirectTo = sanitizeSessionRedirect(url.searchParams.get("redirectTo"), "/recipes");

  const errors: ActionData["errors"] = {};

  // Validation
  if (!identifier) {
    errors.identifier = "Enter your username or email";
  }

  if (!password) {
    errors.password = "Password is required";
  }

  if (Object.keys(errors).length > 0) {
    recordSignInFailed(capture, { method: "password", platform: "web", failureReason: "missing_fields" });
    return data({ errors }, { status: 400 });
  }

  // Authenticate user by username or email: on the D1 binding when there is one, so a login
  // never builds a Prisma client.
  const d1 = requestD1(context);
  const user = d1
    ? await authenticateUserByEmailOrUsernameOnD1(d1, identifier, password)
    : await authenticateUserByEmailOrUsername(await getRequestDb(context), identifier, password);

  if (!user) {
    recordSignInFailed(capture, {
      method: "password",
      platform: "web",
      failureReason: "invalid_credentials",
      matchedUserId: telemetry.enabled ? await lookupUserIdByEmailOrUsername(await getRequestDb(context), identifier) : null,
    });
    return data(
      { errors: { general: "Invalid username, email, or password" } },
      { status: 401 }
    );
  }

  // Create session and redirect, at the session version read with the password hash.
  const response = await createUserSession(user.id, redirectTo, context.cloudflare?.env, request, {
    sessionVersion: user.sessionVersion,
    signInMethod: "password",
  });
  recordSignInSucceeded(capture, { method: "password", platform: "web", userId: user.id });
  // Not waited for where the Worker can finish it later: a slow database must not hold up a sign-in that has worked.
  const recorded = recordAccountSignIn(context.cloudflare?.env, user.id, "password");
  if (context.cloudflare?.ctx) context.cloudflare.ctx.waitUntil(recorded);
  else await recorded;
  // An Apple sign-in in this browser that found no account left a pending link: connect it now.
  const clearedPendingAppleLink = await claimPendingAppleLinkFromCookie(() => getRequestDb(context), request, context.cloudflare?.env, user.id);
  if (clearedPendingAppleLink) response.headers.append("Set-Cookie", clearedPendingAppleLink);
  if (requiresPostLoginDocumentReload(redirectTo)) {
    response.headers.set("X-Remix-Reload-Document", "true");
  }
  return response;
}

export default function Login() {
  const actionData = useActionData<ActionData>();
  const formErrors = useFormErrors(actionData?.errors, undefined, actionData);
  const loaderData = useLoaderData<LoaderData | null>();
  const oauthProviders = loaderData?.oauthProviders ?? [];
  const redirectTo = useRedirectToWithHash();
  // The identifier field is uncontrolled so React never writes to it. A
  // controlled `value` would reset anything typed before hydration: after
  // hydration any re-render of the input (a focus change, a router update)
  // makes React set the DOM value back to its state, "" — and `required` then
  // silently blocks the submit. The passkey button reads the field through
  // this ref when tapped, so it also sees autofilled values that fire no
  // input event.
  const identifierRef = useRef<HTMLInputElement>(null);

  return (
    <AuthPage formTitle="Sign in">
      <div className="w-full max-w-sm">

        {/* OAuth error messages */}
        <OAuthError error={loaderData?.oauthError} className="mt-4" />

        {loaderData?.passwordChanged ? (
          <Alert tone="success" title="Your password was changed." description="Log in with the new one." className="mt-8" />
        ) : null}

        {oauthProviders.length > 0 && (
          <>
            <OAuthButtonGroup providers={oauthProviders} oidcLabel={loaderData?.oidcLabel} redirectTo={redirectTo} className="mt-8" />
            <Separator label="or" className="my-6" data-testid="oauth-separator" />
          </>
        )}

        {/* The action's messages land on the fields by name; "general" shows at the top of the form. */}
        <Form
          method="post"
          errors={formErrors}
          render={<RouterForm />}
          className={oauthProviders.length > 0 ? "gap-6" : "mt-8 gap-6"}
        >
          <TextField
            label="Username or email"
            name="identifier"
            autoComplete="username webauthn"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            ref={identifierRef}
          />
          <TextField label="Password" type="password" name="password" autoComplete="current-password" required />
          {loaderData?.passwordReset ? (
            <Text tone="muted" align="end" className="-mt-4">
              <Link href={redirectTo ? `/forgot-password?redirectTo=${encodeURIComponent(redirectTo)}` : "/forgot-password"}>Forgot password?</Link>
            </Text>
          ) : null}

          <Button type="submit" className="w-full">
            Sign in
          </Button>
        </Form>

        <div className="my-6 border-t border-[var(--sj-border)]" aria-hidden="true" />
        <PasskeySignInButton identifierRef={identifierRef} redirectTo={redirectTo} />

        <Text tone="muted" align="center" className="mt-6">
          Don't have an account?{" "}
          <Link href={redirectTo ? `/signup?redirectTo=${encodeURIComponent(redirectTo)}` : "/signup"}>Sign up</Link>
        </Text>
      </div>
    </AuthPage>
  );
}
