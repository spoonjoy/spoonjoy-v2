// Where a sign-up waits for its emailed code (migrations/0063_sign_up_code.sql), and the only way a password sign-up
// becomes an account on a hosted Spoonjoy.
import { Buffer } from "node:buffer";
import type { PrismaClient } from "@prisma/client";
import { createCookie } from "react-router";
import { renderAccountEmail } from "~/domains/platform";
import { findUsernameConflict } from "~/lib/account-identity.server";
import { captureEvent, resolvePostHogServerConfig } from "~/lib/analytics-server";
import { createVerifiedPasswordUser, emailExists, hashPassword } from "~/lib/auth.server";
import { retryD1Write } from "~/lib/d1-write-retry.server";
import { ipv6NetworkForRateLimit } from "~/lib/rate-limit.server";
import { isSelfHosted } from "~/lib/server-access.server";
import { signedCookieSettings, type SessionEnv } from "~/lib/session.server";
import { resolveEmailDeliveryMode, sendTransactionalEmail, type TransactionalEmailEnv } from "~/lib/transactional-email.server";
import {
  newSignUpCode,
  SIGN_UP_CODE_TRIES,
  SIGN_UP_CODE_TTL_MS,
  SIGN_UP_NETWORK_WINDOW_MS,
  SIGN_UP_SEND_WINDOW_MS,
  SIGN_UP_SENDS_PER_ADDRESS,
  SIGN_UP_SENDS_PER_DAY,
  SIGN_UP_SENDS_PER_NETWORK,
  signUpCodeEmail,
  typedSignUpCode,
  type SignUpProblem,
} from "../model/sign-up-code";

export type SignUpEnv = TransactionalEmailEnv & SessionEnv;
type Env = SignUpEnv | null | undefined;

// spoonjoy-apple's journeys make their accounts through QA's sign-up form. QA alone captures its mail, and nobody can
// own an address at example.com.
const NATIVE_JOURNEY_ADDRESS = /^codex-native-[a-z0-9-]+@example\.com$/;

/**
 * What a password sign-up needs before an account is made: a mailed code; nothing, on a self-hosted server (its invites
 * decide who gets in, and its first account must not wait on mail settings) and in local development without mail; or
 * it can't be done, on a hosted server that can't send mail.
 */
export function signUpProof(env: Env, email: string): "code" | "none" | "unavailable" {
  if (isSelfHosted(env)) return "none";
  const mode = resolveEmailDeliveryMode(env);
  if (mode === "disabled") return env?.NODE_ENV === "development" ? "none" : "unavailable";
  return mode === "capture" && NATIVE_JOURNEY_ADDRESS.test(email) ? "none" : "code";
}

/** Keeps a waiting sign-up's secret in the browser that asked: a reload, or a phone dropping the tab, comes back to the code. */
export function signUpCookie(env: Env, request: Request) {
  return createCookie("__sj_sign_up", {
    httpOnly: true,
    // "/", because the page's own data requests go to /signup.data.
    path: "/",
    sameSite: "lax",
    secure: signedCookieSettings(env, request).secure,
    maxAge: SIGN_UP_CODE_TTL_MS / 1000,
  });
}

/** The secret this browser holds, or "" when it isn't signing up. */
export async function signUpSecret(env: Env, request: Request): Promise<string> {
  const value: unknown = await signUpCookie(env, request).parse(request.headers.get("Cookie"));
  return typeof value === "string" ? value : "";
}

async function sha256(value: string): Promise<string> {
  return Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))).toString("hex");
}

async function keyedHash(env: Env, ...parts: string[]): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(signedCookieSettings(env).secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Buffer.from(await crypto.subtle.sign("HMAC", key, encoder.encode(["sign-up", ...parts].join("\u0000")))).toString("hex");
}

/** Counts this send, unless it would pass a limit. Each send is written before it's counted, so none slip through together. */
async function limitReached(db: PrismaClient, env: Env, email: string, ip: string | null, now: Date): Promise<SignUpProblem | null> {
  const since = (ms: number) => ({ gt: new Date(now.getTime() - ms) });
  const addressHash = await keyedHash(env, "address", email);
  const networkHash = await keyedHash(env, "network", ip ? ipv6NetworkForRateLimit(ip) : "unknown");
  await db.signUpCodeSend.deleteMany({ where: { createdAt: { lte: new Date(now.getTime() - SIGN_UP_SEND_WINDOW_MS) } } });
  const { id } = await db.signUpCodeSend.create({ data: { addressHash, networkHash, createdAt: now } });
  const day = since(SIGN_UP_SEND_WINDOW_MS);
  const problem: SignUpProblem | null =
    (await db.signUpCodeSend.count({ where: { addressHash, createdAt: day } })) > SIGN_UP_SENDS_PER_ADDRESS ? "address"
    : (await db.signUpCodeSend.count({ where: { networkHash, createdAt: since(SIGN_UP_NETWORK_WINDOW_MS) } })) > SIGN_UP_SENDS_PER_NETWORK ? "network"
    : (await db.signUpCodeSend.count({ where: { createdAt: day } })) > SIGN_UP_SENDS_PER_DAY ? "everyone"
    : null;
  if (problem) await db.signUpCodeSend.delete({ where: { id } });
  return problem;
}

async function mailCode(db: PrismaClient, env: Env, email: string, code: string): Promise<boolean> {
  const baseUrl = env?.SPOONJOY_BASE_URL?.trim() || "https://spoonjoy.app";
  try {
    await sendTransactionalEmail(db, env, {
      to: email,
      purpose: "verify_email",
      subject: `${code} is your Spoonjoy code`,
      ...renderAccountEmail(signUpCodeEmail(code), baseUrl),
    });
    return true;
  } catch {
    // sendTransactionalEmail has recorded why.
    return false;
  }
}

/** How each step went, with no address and no code. */
async function record(env: Env, step: "sent" | "resent" | "finished", outcome: SignUpProblem | "ok"): Promise<void> {
  if (env) await captureEvent(resolvePostHogServerConfig(env), { event: `spoonjoy.sign_up_code.${step}`, distinctId: "system", properties: { outcome } });
}

export type SignUpStart = { ok: true; secret: string } | { ok: false; problem: SignUpProblem };

/** Keeps the sign-up and mails its code. `secret` goes to the browser that asked, and only it can finish. */
export async function startSignUp(
  db: PrismaClient,
  env: Env,
  input: { email: string; username: string; password: string; ip: string | null },
  now = new Date(),
): Promise<SignUpStart> {
  const start = async (): Promise<SignUpStart> => {
    const problem = await limitReached(db, env, input.email, input.ip, now);
    if (problem) return { ok: false, problem };
    const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
    const id = await sha256(secret);
    const code = newSignUpCode();
    const { hashedPassword } = await hashPassword(input.password);
    const codeHash = await keyedHash(env, "code", id, code);
    await db.signUpCode.deleteMany({ where: { expiresAt: { lte: now } } });
    await retryD1Write(
      { scope: "sign_up_code.create", applied: () => db.signUpCode.findUnique({ where: { id } }) },
      () => db.signUpCode.create({
        data: { id, email: input.email, username: input.username, hashedPassword, codeHash, createdAt: now, expiresAt: new Date(now.getTime() + SIGN_UP_CODE_TTL_MS) },
      }),
    );
    if (await mailCode(db, env, input.email, code)) return { ok: true, secret };
    await db.signUpCode.deleteMany({ where: { id } });
    return { ok: false, problem: "sendFailed" };
  };
  const result = await start();
  await record(env, "sent", result.ok ? "ok" : result.problem);
  return result;
}

/** The sign-up this browser is waiting to finish, if it still can. */
export async function waitingSignUp(db: PrismaClient, secret: string, now = new Date()): Promise<{ email: string; username: string } | null> {
  return db.signUpCode.findFirst({ where: { id: await sha256(secret), expiresAt: { gt: now } }, select: { email: true, username: true } });
}

/** Mails a new code for the same sign-up; the one before stops working once the new one is on its way. */
export async function resendSignUpCode(db: PrismaClient, env: Env, secret: string, ip: string | null, now = new Date()): Promise<SignUpProblem | null> {
  const resend = async (): Promise<SignUpProblem | null> => {
    const waiting = await waitingSignUp(db, secret, now);
    if (!waiting) return "expired";
    const problem = await limitReached(db, env, waiting.email, ip, now);
    if (problem) return problem;
    const code = newSignUpCode();
    if (!(await mailCode(db, env, waiting.email, code))) return "sendFailed";
    const id = await sha256(secret);
    const codeHash = await keyedHash(env, "code", id, code);
    await retryD1Write({ scope: "sign_up_code.resend" }, () => db.signUpCode.updateMany({
      where: { id },
      data: { codeHash, tries: 0, expiresAt: new Date(now.getTime() + SIGN_UP_CODE_TTL_MS) },
    }));
    return null;
  };
  const problem = await resend();
  await record(env, "resent", problem ?? "ok");
  return problem;
}

export async function cancelSignUp(db: PrismaClient, secret: string): Promise<{ email: string; username: string } | null> {
  const waiting = await waitingSignUp(db, secret);
  await db.signUpCode.deleteMany({ where: { id: await sha256(secret) } });
  return waiting;
}

export type SignUpFinish = { ok: true; userId: string } | { ok: false; problem: SignUpProblem };

/**
 * Makes the account when the code is right. The try is counted before the code is looked at. The sign-up is kept until
 * its code expires, or a new one it asked for does, so the same browser sending the code again after a lost answer gets
 * the account it made (#1696).
 */
export async function finishSignUp(db: PrismaClient, env: Env, secret: string, typed: unknown, now = new Date()): Promise<SignUpFinish> {
  const finish = async (): Promise<SignUpFinish> => {
    const id = await sha256(secret);
    const { count } = await db.signUpCode.updateMany({
      where: { id, expiresAt: { gt: now }, tries: { lt: SIGN_UP_CODE_TRIES } },
      data: { tries: { increment: 1 } },
    });
    const waiting = await db.signUpCode.findFirst({ where: { id, expiresAt: { gt: now } } });
    if (!waiting) return { ok: false, problem: "expired" };
    if (count === 0) return { ok: false, problem: "tries" };
    if ((await keyedHash(env, "code", id, typedSignUpCode(typed))) !== waiting.codeHash) return { ok: false, problem: "wrong" };
    const taken = async (): Promise<SignUpProblem | null> =>
      (await emailExists(db, waiting.email)) ? "emailTaken" : (await findUsernameConflict(db, waiting.username)) ? "usernameTaken" : null;
    // A bcrypt hash has its own salt, so only the account this sign-up made has this one. Signing out everywhere or
    // changing the password raises sessionVersion, and the code stops working like any other old sign-in.
    const made = () => db.user.findFirst({ where: { email: waiting.email, hashedPassword: waiting.hashedPassword, sessionVersion: 0 }, select: { id: true } });
    const refused = async (problem: SignUpProblem): Promise<SignUpFinish> => {
      const user = await made();
      return user ? { ok: true, userId: user.id } : { ok: false, problem };
    };
    const before = await taken();
    if (before) return refused(before);
    let userId: string;
    try {
      userId = (await createVerifiedPasswordUser(db, { ...waiting, verifiedAt: now })).id;
    } catch (error) {
      // Someone else took the email or username between the check and the write.
      const since = await taken();
      if (!since) throw error;
      return refused(since);
    }
    await db.signUpCode.deleteMany({ where: { email: waiting.email, id: { not: id } } });
    return { ok: true, userId };
  };
  const result = await finish();
  await record(env, "finished", result.ok ? "ok" : result.problem);
  return result;
}
