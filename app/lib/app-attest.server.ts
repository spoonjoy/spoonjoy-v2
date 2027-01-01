import { verifyAssertion, verifyAttestation } from "node-app-attest";
import type { PrismaClient } from "@prisma/client";
import { readLimitedTextBody } from "~/lib/request-body-limit.server";

/**
 * Apple's App Attest: is a request from our app on a real device? It only answers; it never refuses a request.
 * https://developer.apple.com/documentation/devicecheck/validating-apps-that-connect-to-your-server
 *
 * Copied from ourostack/poopalz#347 (api/src/attest.ts), until ourostack/.github#886 puts it in a package. Keep
 * Spoonjoy out of this file, so it can be swapped for that package.
 */

export type AppAttestDb = Pick<PrismaClient, "appAttestKey" | "appAttestChallenge">;

export interface AppAttestAppId {
  teamIdentifier: string;
  bundleIdentifier: string;
}

export const APP_PROOF_HEADER = "X-App-Proof";

/** Why the app says it has no proof: a device that can't make one, Apple or us not answering, Apple or us saying no, or taking too long. */
const NO_PROOF = ["unsupported", "unavailable", "failed", "late"] as const;

/** Where the app got to, and what stopped it. A newer app says so after the word, such as `failed attest_invalid_key` or `late attest`. */
const STEPS = ["challenge", "make", "attest", "keep", "sign"];
const CAUSES = ["unknown_system_failure", "feature_unsupported", "invalid_input", "invalid_key", "server_unavailable", "unreachable", "refused", "other"];
const REASONS = new Set(STEPS.flatMap((step) => [step, ...CAUSES.map((cause) => `${step}_${cause}`)]));

function withoutProof(header: string | null): { said?: (typeof NO_PROOF)[number]; why?: string } {
  const [word, ...rest] = (header ?? "").split(" ");
  const said = NO_PROOF.find((one) => one === word);
  if (!said || !rest.length) return { said };
  const why = rest.join(" ");
  // A newer app may know a reason we don't. Never count its own words: a script can send any.
  return { said, why: REASONS.has(why) ? why : "other" };
}

/** Where an app with no proof says it got to, and what stopped it. Undefined when it doesn't say. */
export const appProofReason = (request: Request): string | undefined => withoutProof(request.headers.get(APP_PROOF_HEADER)).why;

/**
 * `missing` is no header: an older build, or a script. `unknown` is a key we don't have, so the app should make
 * another. `error` is a fault of ours. `off` is a server that wasn't told which app is ours.
 */
export type AppProof = "ok" | "missing" | "wrong" | "replayed" | "unknown" | "error" | "off" | (typeof NO_PROOF)[number];

export const APP_ATTEST_CHALLENGE_MS = 10 * 60_000;
const UNUSED_KEY_MS = 90 * 24 * 60 * 60_000;
/** The longest a check may hold up the request it belongs to. */
const PATIENCE_MS = 1_000;
const MAX_HEADER_LENGTH = 8_192;
const MAX_BODY_BYTES = 64 * 1024;

/** Only the day. A time would match the sign-in made in the same moment, and say whose key it is. */
const day = (at: number) => new Date(at).toISOString().slice(0, 10);

const bytes = (base64: string) => Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));

/** True once for each challenge we gave out. */
async function spend(db: AppAttestDb, challenge: string): Promise<boolean> {
  const { count } = await db.appAttestChallenge.deleteMany({ where: { challenge, expiresAt: { gt: new Date() } } });
  return count === 1;
}

/** Random text for the app to sign, good once. */
export async function createAppAttestChallenge(db: AppAttestDb): Promise<string> {
  const now = Date.now();
  await db.appAttestChallenge.deleteMany({ where: { expiresAt: { lte: new Date(now) } } });
  const challenge = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  await db.appAttestChallenge.create({ data: { challenge, expiresAt: new Date(now + APP_ATTEST_CHALLENGE_MS) } });
  return challenge;
}

/** Keeps a device's key once Apple's certificate shows our app made it. False when it doesn't. */
export async function keepAppAttestKey(
  db: AppAttestDb,
  app: AppAttestAppId,
  offered: { key: string; challenge: string; attestation: string },
): Promise<boolean> {
  if (!(await spend(db, offered.challenge))) return false;
  let publicKey: string;
  try {
    ({ publicKey } = verifyAttestation({ attestation: bytes(offered.attestation), challenge: offered.challenge, keyId: offered.key, ...app }));
  } catch (error) {
    console.info(JSON.stringify({ event: "app_attest.key_refused", reason: (error as Error).message }));
    return false;
  }
  const usedOn = day(Date.now());
  await db.appAttestKey.upsert({
    where: { keyId: offered.key },
    create: { keyId: offered.key, publicKey, usedOn },
    update: { usedOn },
  });
  return true;
}

/** Deletes keys no sign-in has used for 90 days. The scheduled cleanup runs it, so it never waits on another device. */
export async function deleteUnusedAppAttestKeys(db: Pick<AppAttestDb, "appAttestKey">): Promise<number> {
  const { count } = await db.appAttestKey.deleteMany({ where: { usedOn: { lte: day(Date.now() - UNUSED_KEY_MS) } } });
  return count;
}

/** What the app signs: the challenge, and the request it goes with. */
export async function appProofText(challenge: string, method: string, path: string, body: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  return [challenge, method, path, Buffer.from(digest).toString("hex")].join("\n");
}

function readHeader(header: string): { key: string; challenge: string; assertion: Uint8Array } | null {
  try {
    const { key, challenge, assertion } = JSON.parse(atob(header)) as Record<string, unknown>;
    if (typeof key !== "string" || typeof challenge !== "string" || typeof assertion !== "string") return null;
    return { key, challenge, assertion: bytes(assertion) };
  } catch {
    return null;
  }
}

async function check(request: Request, header: string, app: AppAttestAppId, openDb: () => Promise<AppAttestDb>): Promise<AppProof> {
  const sent = header.length > MAX_HEADER_LENGTH ? null : readHeader(header);
  if (!sent) return "wrong";
  // Read a copy before anything else is awaited, because the request's own handler is about to read the body.
  const body = await readLimitedTextBody(request.clone() as Request, MAX_BODY_BYTES);
  const db = await openDb();
  const known = await db.appAttestKey.findUnique({ where: { keyId: sent.key } });
  if (!known) return "unknown";
  const payload = await appProofText(sent.challenge, request.method, new URL(request.url).pathname, body);
  try {
    verifyAssertion({ assertion: sent.assertion, payload, publicKey: known.publicKey, signCount: 0, ...app });
  } catch {
    return "wrong";
  }
  // The challenge works once, and that alone stops a copy. Apple also suggests refusing a count that didn't go up, but
  // two requests from one device can arrive the wrong way round.
  if (!(await spend(db, sent.challenge))) return "replayed";
  const today = day(Date.now());
  if (known.usedOn !== today) await db.appAttestKey.updateMany({ where: { keyId: sent.key }, data: { usedOn: today } });
  return "ok";
}

/**
 * What a request's proof says. Call it before the request's body is read; the body can still be read after. It never
 * throws and never takes longer than a second, so a fault here can't stop or hold up anyone.
 */
export async function checkAppProof(
  request: Request,
  app: AppAttestAppId | null,
  openDb: () => Promise<AppAttestDb>,
): Promise<AppProof> {
  const header = request.headers.get(APP_PROOF_HEADER);
  if (!header) return "missing";
  const { said } = withoutProof(header);
  if (said) return said;
  if (!app) return "off";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooSlow = new Promise<AppProof>((resolve) => {
    timer = setTimeout(() => {
      console.warn(JSON.stringify({ event: "app_attest.check_slow" }));
      resolve("error");
    }, PATIENCE_MS);
  });
  const checked = check(request, header, app, openDb).catch((error: unknown): AppProof => {
    console.warn(JSON.stringify({ event: "app_attest.check_failed", error: error instanceof Error ? error.name : "unknown" }));
    return "error";
  });
  try {
    return await Promise.race([checked, tooSlow]);
  } finally {
    clearTimeout(timer);
  }
}
