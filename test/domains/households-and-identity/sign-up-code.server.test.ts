// @vitest-environment node
// How a hosted server proves an email address before it makes a password account.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import {
  cancelSignUp,
  finishSignUp,
  resendSignUpCode,
  signUpProof,
  signUpSecret,
  startSignUp,
  waitingSignUp,
} from "~/domains/households-and-identity";
import {
  SIGN_UP_CODE_TRIES,
  SIGN_UP_CODE_TTL_MS,
  SIGN_UP_NETWORK_WINDOW_MS,
  SIGN_UP_SEND_WINDOW_MS,
  SIGN_UP_SENDS_PER_ADDRESS,
  SIGN_UP_SENDS_PER_DAY,
  SIGN_UP_SENDS_PER_NETWORK,
} from "~/domains/households-and-identity/model/sign-up-code";
import { verifyPassword } from "~/lib/auth.server";
import { getLocalDb } from "~/lib/db.server";
import { cleanupDatabase } from "../../helpers/cleanup";
import { flakyPrisma } from "../../helpers/flaky-prisma";
import { createTestUser } from "../../utils";

const NOW = new Date("2026-12-28T12:00:00.000Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);
const PASSWORD = "Valid-Test-Password-42!";

let db: PrismaClient;
let mail: Array<{ to: string; subject: string; text: string }>;
let env: { EMAIL: { send: ReturnType<typeof vi.fn> }; SPOONJOY_EMAIL_FROM: string; SPOONJOY_BASE_URL?: string };

beforeEach(async () => {
  await cleanupDatabase();
  db = await getLocalDb();
  mail = [];
  env = { EMAIL: { send: vi.fn(async (message) => { mail.push(message); }) }, SPOONJOY_EMAIL_FROM: "hello@spoonjoy.app" };
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupDatabase();
});

const start = ({ email = "cook@example.com", username = "new_cook", ip = "203.0.113.7" as string | null, now = NOW, client = db } = {}) =>
  startSignUp(client, env, { email, username, password: PASSWORD, ip }, now);

async function started(options?: Parameters<typeof start>[0]) {
  const result = await start(options);
  if (!result.ok) throw new Error(result.problem);
  return result.secret;
}

const newestCode = () => mail.at(-1)!.subject.slice(0, 6);
const otherThan = (code: string) => (code === "000000" ? "000001" : "000000");

/** Send rows as earlier sign-ups left them. */
const earlierSends = (count: number, createdAt: Date, hash: (n: number) => { addressHash: string; networkHash: string }) =>
  db.signUpCodeSend.createMany({ data: Array.from({ length: count }, (_, n) => ({ ...hash(n), createdAt })) });

describe("what a password sign-up needs first", () => {
  const CAPTURE = { SPOONJOY_EMAIL_MODE: "capture", SPOONJOY_BASE_URL: "http://localhost:3000" };

  it.each([
    ["a code, where mail is sent", { EMAIL: { send: async () => undefined }, SPOONJOY_EMAIL_FROM: "hello@spoonjoy.app" }, "cook@example.com", "code"],
    ["a code, where mail is captured", CAPTURE, "cook@example.com", "code"],
    ["nothing, for the Apple app's own test accounts where mail is captured", CAPTURE, "codex-native-ab12@example.com", "none"],
    ["a code from that same address where mail is sent", { EMAIL: { send: async () => undefined }, SPOONJOY_EMAIL_FROM: "hello@spoonjoy.app" }, "codex-native-ab12@example.com", "code"],
    ["nothing, on a self-hosted server", { ...CAPTURE, SPOONJOY_SELF_HOSTED: "true" }, "cook@example.com", "none"],
    ["nothing, in local development without mail", { NODE_ENV: "development" }, "cook@example.com", "none"],
    ["what a hosted server without mail can't give", { NODE_ENV: "production" }, "cook@example.com", "unavailable"],
    ["what an unknown environment can't give", null, "cook@example.com", "unavailable"],
  ])("is %s", (_, environment, email, proof) => {
    expect(signUpProof(environment, email)).toBe(proof);
  });
});

describe("signing up with a mailed code", () => {
  it("makes a verified account, and ends every sign-up waiting on that address", async () => {
    const other = await started({ username: "same_address" });
    const secret = await started();
    expect(mail.at(-1)).toMatchObject({ to: "cook@example.com" });
    expect(mail.at(-1)!.text).toContain(`Type ${newestCode()} `);
    expect(await waitingSignUp(db, secret, NOW)).toEqual({ email: "cook@example.com", username: "new_cook" });

    const finished = await finishSignUp(db, env, secret, newestCode(), NOW);

    const user = await db.user.findUniqueOrThrow({ where: { email: "cook@example.com" } });
    expect(finished).toEqual({ ok: true, userId: user.id });
    expect(user).toMatchObject({ username: "new_cook", emailVerifiedAt: NOW });
    expect(await verifyPassword(PASSWORD, user.hashedPassword!)).toBe(true);
    expect(user.hashedPassword!.startsWith(user.salt!)).toBe(true);
    expect(await waitingSignUp(db, other, NOW)).toBeNull();
  });

  it("gives the browser that sends its code again the account it made, until the code expires, the password changes or they sign out everywhere", async () => {
    const secret = await started();
    const code = newestCode();
    await finishSignUp(db, env, secret, code, NOW);
    const { id, hashedPassword } = await db.user.findUniqueOrThrow({ where: { email: "cook@example.com" } });

    expect(await finishSignUp(db, env, secret, code, NOW)).toEqual({ ok: true, userId: id });
    expect(await finishSignUp(db, env, secret, otherThan(code), NOW)).toEqual({ ok: false, problem: "wrong" });
    expect(await finishSignUp(db, env, "another browser", code, NOW)).toEqual({ ok: false, problem: "expired" });
    expect(await finishSignUp(db, env, secret, code, later(SIGN_UP_CODE_TTL_MS))).toEqual({ ok: false, problem: "expired" });
    for (const changed of [{ hashedPassword: "changed" }, { hashedPassword, sessionVersion: 1 }]) {
      await db.user.update({ where: { id }, data: changed });
      expect(await finishSignUp(db, env, secret, code, NOW)).toEqual({ ok: false, problem: "emailTaken" });
    }
    expect(await db.user.count()).toBe(1);
  });

  it("makes one account when the code arrives twice at once", async () => {
    const secret = await started();
    const results = await Promise.all([1, 2].map(() => finishSignUp(db, env, secret, newestCode(), NOW)));
    const user = await db.user.findFirstOrThrow();
    expect(results).toEqual(results.map(() => ({ ok: true, userId: user.id })));
    expect(await db.user.count()).toBe(1);
  });

  it("stops after its tries, even for the right code, until a new one is sent", async () => {
    const secret = await started();
    const code = newestCode();
    for (let tries = 0; tries < SIGN_UP_CODE_TRIES; tries++) {
      expect(await finishSignUp(db, env, secret, tries ? otherThan(code) : null, NOW)).toEqual({ ok: false, problem: "wrong" });
    }
    expect(await finishSignUp(db, env, secret, code, NOW)).toEqual({ ok: false, problem: "tries" });
    expect(await resendSignUpCode(db, env, secret, null, NOW)).toBeNull();
    expect(await finishSignUp(db, env, secret, newestCode(), NOW)).toMatchObject({ ok: true });
  });

  it("forgets a code once it expires", async () => {
    const secret = await started();
    const expired = later(SIGN_UP_CODE_TTL_MS);
    expect(await waitingSignUp(db, secret, expired)).toBeNull();
    expect(await finishSignUp(db, env, secret, newestCode(), expired)).toEqual({ ok: false, problem: "expired" });
    expect(await resendSignUpCode(db, env, secret, null, expired)).toBe("expired");
    await started({ email: "next@example.com", now: expired });
    expect(await db.signUpCode.count()).toBe(1);
  });

  it("refuses an email or username someone took while the code was in the mail", async () => {
    const secret = await started();
    const user = await db.user.create({ data: { ...createTestUser(), username: "New_Cook" } });
    expect(await finishSignUp(db, env, secret, newestCode(), NOW)).toEqual({ ok: false, problem: "usernameTaken" });
    await db.user.update({ where: { id: user.id }, data: { email: "cook@example.com" } });
    expect(await finishSignUp(db, env, secret, newestCode(), NOW)).toEqual({ ok: false, problem: "emailTaken" });
  });

  it("answers the same when they're taken just before the account is written, and passes on any other failure", async () => {
    const secret = await started();
    const create = db.user.create.bind(db.user);
    const spy = vi.spyOn(db.user, "create");
    spy.mockRejectedValueOnce(new Error("disk full"));
    await expect(finishSignUp(db, env, secret, newestCode(), NOW)).rejects.toThrow("disk full");
    spy.mockImplementationOnce((async (args: Parameters<typeof create>[0]) => {
      await create({ data: { ...createTestUser(), email: "cook@example.com" } });
      return create(args);
    }) as never);
    expect(await finishSignUp(db, env, secret, newestCode(), NOW)).toEqual({ ok: false, problem: "emailTaken" });
  });

  it("keeps one sign-up and makes one account when D1 loses the answers", async () => {
    const flaky = flakyPrisma(db);
    flaky.failNext("signUpCode", "create", "lost-answer");
    const secret = await started({ client: flaky.db });
    expect(await db.signUpCode.count()).toBe(1);
    flaky.failNext("user", "create", "lost-answer");
    expect(await finishSignUp(flaky.db, env, secret, newestCode(), NOW)).toMatchObject({ ok: true });
    expect(flaky.failures()).toBe(2);
    expect(await db.user.count()).toBe(1);
  });

  it("hands back what was typed when someone goes back to change it", async () => {
    const secret = await started({ now: new Date() });
    expect(await cancelSignUp(db, secret)).toEqual({ email: "cook@example.com", username: "new_cook" });
    expect(await cancelSignUp(db, secret)).toBeNull();
  });

  it("keeps nothing when the first mail fails, and keeps the code that works when a second one does", async () => {
    env.EMAIL.send.mockRejectedValueOnce(new Error("refused"));
    expect(await start()).toEqual({ ok: false, problem: "sendFailed" });
    expect(await db.signUpCode.count()).toBe(0);
    expect(await startSignUp(db, null, { email: "cook@example.com", username: "new_cook", password: PASSWORD, ip: null }, NOW)).toEqual({ ok: false, problem: "sendFailed" });

    const secret = await started();
    env.EMAIL.send.mockRejectedValueOnce(new Error("refused"));
    expect(await resendSignUpCode(db, env, secret, null, NOW)).toBe("sendFailed");
    expect(await finishSignUp(db, env, secret, newestCode(), NOW)).toMatchObject({ ok: true });
  });

  it("points its mail's links at the server's own address", async () => {
    env.SPOONJOY_BASE_URL = "https://qa.example.com";
    await started();
    expect(env.EMAIL.send.mock.calls[0]![0].html).toContain("https://qa.example.com");
  });

  it("reads no secret from a browser that isn't signing up", async () => {
    expect(await signUpSecret(null, new Request("http://localhost:3000/signup"))).toBe("");
  });
});

describe("how many codes go out", () => {
  it("limits the codes sent to one address and to one network", async () => {
    const secret = await started();
    for (let sent = 1; sent < SIGN_UP_SENDS_PER_ADDRESS; sent++) expect(await resendSignUpCode(db, env, secret, `198.51.100.${sent}`, NOW)).toBeNull();
    expect(await resendSignUpCode(db, env, secret, "198.51.100.99", NOW)).toBe("address");
    expect(await start({ ip: "198.51.100.99" })).toEqual({ ok: false, problem: "address" });
    expect(await start({ now: later(SIGN_UP_SEND_WINDOW_MS) })).toMatchObject({ ok: true });

    // One home's IPv6 addresses share their first 64 bits.
    const from = (host: number) => start({ email: `cook-${host}@example.com`, username: `cook_${host}`, ip: `2001:db8:1:2::${host}` });
    await db.signUpCodeSend.deleteMany({});
    expect(await from(1)).toMatchObject({ ok: true });
    const { networkHash: home } = await db.signUpCodeSend.findFirstOrThrow();
    await earlierSends(SIGN_UP_SENDS_PER_NETWORK - 1, NOW, (n) => ({ addressHash: `other-${n}`, networkHash: home }));
    expect(await from(3)).toEqual({ ok: false, problem: "network" });
    expect(await start({ email: "neighbour@example.com", ip: "2001:db8:1:3::1" })).toMatchObject({ ok: true });
    expect(await start({ email: "patient@example.com", ip: "2001:db8:1:2::9", now: later(SIGN_UP_NETWORK_WINDOW_MS) })).toMatchObject({ ok: true });
  });

  it("stops mailing codes to anyone past the day's limit", async () => {
    await earlierSends(SIGN_UP_SENDS_PER_DAY, NOW, (n) => ({ addressHash: `address-${n}`, networkHash: `network-${n}` }));
    expect(await start()).toEqual({ ok: false, problem: "everyone" });
    expect(mail).toEqual([]);
    expect(await db.signUpCodeSend.count()).toBe(SIGN_UP_SENDS_PER_DAY);
    expect(await start({ now: later(SIGN_UP_SEND_WINDOW_MS) })).toMatchObject({ ok: true });
  });
});
