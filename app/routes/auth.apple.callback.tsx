import type { Route } from "./+types/auth.apple.callback";
import { handleAppleCallback } from "~/lib/oauth-callback-route.server";
import { readOAuthStartSession, redirectWithOAuthError } from "~/lib/oauth-route.server";

export async function action({ request, context }: Route.ActionArgs) {
  return handleAppleCallback(request, context);
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = context.cloudflare?.env;
  const stored = await readOAuthStartSession(request, "apple", env, new URL(request.url).searchParams.get("state"));
  return redirectWithOAuthError(request, stored?.failureRedirect ?? "/login", "invalid_request", env);
}

export default function AppleOAuthCallbackRoute() {
  return null;
}
