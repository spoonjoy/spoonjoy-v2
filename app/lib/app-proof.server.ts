import { APP_PROOF_HEADER, type AppAttestAppId, type AppProof } from "~/lib/app-attest.server";
import { APPLE_BUNDLE_IDS, appleTeamID } from "~/lib/web-route-manifest.server";

/** The Spoonjoy app App Attest should vouch for, or null on a server with no Apple team set, such as a self-hosted one. */
export function spoonjoyAppAttestId(env: { APPLE_TEAM_ID?: string } | null | undefined): AppAttestAppId | null {
  if (!env?.APPLE_TEAM_ID?.trim()) return null;
  return { teamIdentifier: appleTeamID(env as Pick<Env, "APPLE_TEAM_ID">), bundleIdentifier: APPLE_BUNDLE_IDS[0] };
}

/** Tells the app its key is gone, so it makes another. Nothing else about the check is said. */
export function withAppProofAnswer(response: Response, proof: AppProof): Response {
  if (proof === "unknown") response.headers.set(APP_PROOF_HEADER, proof);
  return response;
}
