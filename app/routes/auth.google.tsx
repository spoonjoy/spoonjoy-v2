import type { Route } from "./+types/auth.google";
import { redirect } from "react-router";
import { getGoogleOAuthConfig } from "~/lib/env.server";
import {
  buildOAuthCallbackUrl,
  generateOAuthState,
  getOAuthEnv,
  resolveOAuthStartSessionData,
  assertCanStartOAuthLinking,
  appendOAuthError,
  redirectToProvider,
} from "~/lib/oauth-route.server";
import { createGoogleAuthorizationURL, generateCodeVerifier } from "~/lib/google-oauth.server";
import { authTelemetryFromContext } from "~/lib/auth-telemetry.server";

async function initiateGoogleOAuth({ request, context }: Route.LoaderArgs | Route.ActionArgs) {
  const state = generateOAuthState();
  const codeVerifier = generateCodeVerifier();
  const sessionData = resolveOAuthStartSessionData(request, state, { codeVerifier });
  const env = context.cloudflare?.env;
  const linkingRedirect = await assertCanStartOAuthLinking(request, sessionData, env);
  if (linkingRedirect) return linkingRedirect;

  let config;
  try {
    config = getGoogleOAuthConfig(getOAuthEnv(context));
  } catch (error) {
    authTelemetryFromContext(context).captureException(error, { provider: "google", phase: "initiate" });
    return redirect(appendOAuthError(sessionData.failureRedirect, "oauth_unconfigured"));
  }

  let authorizationUrl;
  try {
    const redirectUri = buildOAuthCallbackUrl(request, "google", env?.SPOONJOY_BASE_URL);
    sessionData.redirectUri = redirectUri;
    authorizationUrl = createGoogleAuthorizationURL(config, redirectUri, state, codeVerifier);
  } catch (error) {
    authTelemetryFromContext(context).captureException(error, { provider: "google", phase: "initiate" });
    return redirect(appendOAuthError(sessionData.failureRedirect, "oauth_unconfigured"));
  }
  return redirectToProvider(request, "google", authorizationUrl, sessionData, env);
}

export async function loader(args: Route.LoaderArgs) {
  return initiateGoogleOAuth(args);
}

export async function action(args: Route.ActionArgs) {
  return initiateGoogleOAuth(args);
}

export default function GoogleOAuthRoute() {
  return null;
}
