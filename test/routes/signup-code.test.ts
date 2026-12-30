// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SIGN_UP_MESSAGES } from "~/domains/households-and-identity";
import { D1_WRITE_UNAVAILABLE_MESSAGE } from "~/lib/d1-write-retry.server";
import { db } from "~/lib/db.server";
import { action, loader } from "~/routes/signup";
import { cleanupDatabase } from "../helpers/cleanup";
import { NETWORK_LOST_MESSAGE } from "../helpers/flaky-d1";

describe("signing up on a hosted server", () => {
  const HOSTED = { SPOONJOY_EMAIL_MODE: "capture", SPOONJOY_BASE_URL: "http://localhost:3000", SPOONJOY_SIGNUPS: "invite" };
  const EMAIL = "new-cook@example.com";

  beforeEach(async () => {
    await cleanupDatabase();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.emailOutbox.deleteMany({});
    await cleanupDatabase();
  });

  function post(fields: Record<string, string>, { cookie = "", query = "", env = HOSTED as Record<string, string> | null } = {}) {
    return action({
      request: new Request(`http://localhost:3000/signup${query}`, {
        method: "POST",
        headers: { Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(fields).toString(),
      }),
      context: { cloudflare: { env } },
      params: {},
    } as never);
  }

  const DETAILS = { email: EMAIL, username: "new_cook", password: "Valid-Test-Password-42!", confirmPassword: "Valid-Test-Password-42!" };
  const cookiePair = (setCookie: string | undefined) => setCookie!.split(";")[0]!;
  const cookieSet = (answer: { init: ResponseInit }) => cookiePair((answer.init.headers as Record<string, string>)["Set-Cookie"]);
  /** The status and messages of an answer React Router's data() made. */
  const problemOf = (answer: unknown) => {
    const { data, init } = answer as { data: { errors: Record<string, string> }; init: ResponseInit };
    return { status: init.status, errors: data.errors };
  };

  /** Submits the form, and answers the browser's cookie. */
  async function askForCode(options: Parameters<typeof post>[1] = {}) {
    const response = (await post(DETAILS, options)) as Response;
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(`/signup${options.query ?? ""}`);
    return cookiePair(response.headers.getSetCookie().find((value) => value.startsWith("__sj_sign_up=")));
  }

  async function mailedCode() {
    const mail = await db.emailOutbox.findFirstOrThrow({ where: { toAddress: EMAIL }, orderBy: { createdAt: "desc" } });
    return mail.subject.slice(0, 6);
  }

  const load = (cookie: string, query = "") =>
    loader({ request: new Request(`http://localhost:3000/signup${query}`, { headers: { Cookie: cookie } }), context: { cloudflare: { env: HOSTED } }, params: {} } as never);

  it("makes no account without the code mailed to the address", async () => {
    const cookie = await askForCode();
    expect(await db.user.count()).toBe(0);
    expect(await load(cookie)).toEqual({ oauthProviders: [], codeSentTo: EMAIL });

    const code = await mailedCode();
    const wrong = code === "000000" ? "000001" : "000000";
    expect(problemOf(await post({ step: "code", code: wrong }, { cookie }))).toEqual({ status: 400, errors: { code: SIGN_UP_MESSAGES.wrong } });
    // The right code from a browser that didn't ask for it.
    expect(problemOf(await post({ step: "code", code }))).toEqual({ status: 400, errors: { general: SIGN_UP_MESSAGES.expired } });
    expect(await db.user.count()).toBe(0);

    const response = (await post({ step: "code", code: `${code.slice(0, 3)} ${code.slice(3)}` }, { cookie })) as Response;
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/");
    expect(response.headers.getSetCookie().some((value) => value.startsWith("__sj_sign_up=;"))).toBe(true);
    const [user] = await db.user.findMany();
    expect(user).toMatchObject({ email: EMAIL, username: "new_cook" });
    expect(user!.emailVerifiedAt).toBeInstanceOf(Date);
    expect(await db.serverSetting.count()).toBe(0);
  });

  it("still says why a provider sign-in failed while the code is waiting", async () => {
    const cookie = await askForCode();
    expect(await load(cookie, "?redirectTo=%2Fshopping-list&oauthError=access_denied"))
      .toEqual({ oauthProviders: [], codeSentTo: EMAIL, oauthError: "access_denied" });
  });

  it("forgets a provider sign-in that failed before the code was asked for, and keeps the destination", async () => {
    const response = (await post(DETAILS, { query: "?redirectTo=%2Fshopping-list&oauthError=access_denied" })) as Response;
    expect(response.headers.get("Location")).toBe("/signup?redirectTo=%2Fshopping-list");
  });

  it("signs in the person who sends the code again after a lost answer", async () => {
    const cookie = await askForCode();
    const code = await mailedCode();
    await post({ step: "code", code }, { cookie });
    // The answer never arrived, so the browser still holds the sign-up and a reload still asks for the code.
    expect(await load(cookie)).toEqual({ oauthProviders: [], codeSentTo: EMAIL });
    const again = (await post({ step: "code", code }, { cookie })) as Response;
    expect(again.status).toBe(302);
    expect(again.headers.get("Location")).toBe("/");
    expect(again.headers.getSetCookie().some((value) => value.startsWith("__sj_sign_up=;"))).toBe(true);
    expect(await db.user.count()).toBe(1);
  });

  it("signs in the person who sends the sign-up form again once their account is made, and mails no code", async () => {
    const cookie = await askForCode();
    await post({ step: "code", code: await mailedCode() }, { cookie });
    await db.emailOutbox.deleteMany({});
    const again = (await post(DETAILS)) as Response;
    expect(again.status).toBe(302);
    expect(again.headers.get("Location")).toBe("/");
    expect(await db.user.count()).toBe(1);
    expect(await db.emailOutbox.count()).toBe(0);
  });

  it("returns to the assistant's consent screen once the code is typed", async () => {
    const query = "?redirectTo=%2Foauth%2Fauthorize%3Fclient_id%3Dx";
    const cookie = await askForCode({ query });
    const response = (await post({ step: "code", code: await mailedCode() }, { cookie, query })) as Response;
    expect(response.headers.get("Location")).toBe("/oauth/authorize?client_id=x");
    expect(response.headers.get("X-Remix-Reload-Document")).toBe("true");
  });

  it("sends a new code when asked, and says when it can't", async () => {
    const cookie = await askForCode();
    const first = await mailedCode();
    await db.emailOutbox.deleteMany({});
    const resent = (await post({ step: "resend" }, { cookie })) as unknown as { data: unknown; init: ResponseInit };
    expect(resent.data).toEqual({ codeSent: true });
    expect(cookieSet(resent)).toBe(cookie);
    const second = await mailedCode();
    if (first !== second) expect(problemOf(await post({ step: "code", code: first }, { cookie })).errors.code).toBe(SIGN_UP_MESSAGES.wrong);
    expect(((await post({ step: "code", code: second }, { cookie })) as Response).status).toBe(302);
    expect(problemOf(await post({ step: "resend" }))).toEqual({ status: 400, errors: { general: SIGN_UP_MESSAGES.expired } });
  });

  it("goes back to the form with what was typed, or an empty one when the code had expired", async () => {
    const cookie = await askForCode();
    const changed = (await post({ step: "change" }, { cookie })) as unknown as { data: unknown; init: ResponseInit };
    expect(changed.data).toEqual({ values: { email: EMAIL, username: "new_cook" } });
    expect(cookieSet(changed)).toBe("__sj_sign_up=");
    expect(await load(cookie)).toEqual({ oauthProviders: [] });
    expect(((await post({ step: "change" }, { cookie })) as unknown as { data: unknown }).data).toEqual({ values: undefined });
  });

  it("says so when mail isn't set up, or an address has had its codes for the day", async () => {
    expect(problemOf(await post(DETAILS, { env: null }))).toEqual({ status: 503, errors: { general: SIGN_UP_MESSAGES.unavailable } });
    for (let sent = 0; sent < 5; sent++) await askForCode();
    expect(problemOf(await post(DETAILS))).toEqual({ status: 429, errors: { general: SIGN_UP_MESSAGES.address } });
    expect(await db.user.count()).toBe(0);
  });

  it("answers a retryable 503 at either step while the database is unavailable, and passes on any other failure", async () => {
    const lost = () => Promise.reject(new Error(NETWORK_LOST_MESSAGE));
    const create = vi.spyOn(db.signUpCode, "create").mockImplementation(lost as never);
    const busy = (await post(DETAILS)) as unknown as { data: { errors: { general: string }; values: unknown }; init: ResponseInit };
    expect(busy.init.status).toBe(503);
    expect(new Headers(busy.init.headers).get("Retry-After")).toBe("1");
    expect(busy.data).toEqual({ errors: { general: D1_WRITE_UNAVAILABLE_MESSAGE }, values: { email: EMAIL, username: "new_cook" } });
    create.mockRejectedValue(new Error("disk full"));
    await expect(post(DETAILS)).rejects.toThrow("disk full");
    create.mockRestore();

    const cookie = await askForCode();
    const code = await mailedCode();
    const createUserRow = vi.spyOn(db.user, "create").mockImplementation(lost as never);
    expect(problemOf(await post({ step: "code", code }, { cookie }))).toEqual({ status: 503, errors: { general: D1_WRITE_UNAVAILABLE_MESSAGE } });
    createUserRow.mockRejectedValue(new Error("disk full"));
    await expect(post({ step: "code", code }, { cookie })).rejects.toThrow("disk full");
    createUserRow.mockRestore();
    expect(((await post({ step: "code", code }, { cookie })) as Response).status).toBe(302);
  });
});
