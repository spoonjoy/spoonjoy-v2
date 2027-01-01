// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Request as UndiciRequest } from "undici";

vi.mock("~/lib/analytics-server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/analytics-server")>()),
  captureEvent: vi.fn(() => Promise.resolve()),
  captureIdentify: vi.fn(() => Promise.resolve()),
}));

import { captureEvent } from "~/lib/analytics-server";
import { checkAppProof, deleteUnusedAppAttestKeys, keepAppAttestKey } from "~/lib/app-attest.server";
import { createUser } from "~/lib/auth.server";
import { getLocalDb } from "~/lib/db.server";
import { createAuthorizationCode, SPOONJOY_APPLE_OAUTH_REDIRECT_URI } from "~/lib/oauth-server.server";
import { SIGN_IN_FAILED_EVENT, SIGN_IN_SUCCEEDED_EVENT } from "~/lib/sign-in-outcome.server";
import { action } from "~/routes/api.v1.$";
import { action as tokenAction } from "~/routes/oauth.token";
import real from "../fixtures/app-attest/real-attestation.json";
import { makeAppAttestDevice } from "../helpers/app-attest";
import { cleanupDatabase } from "../helpers/cleanup";
import { expectConsoleWarning } from "../warning-policy";

const PASSWORD = "correct horse battery staple";
const SIGN_IN = "auth/password/native";
const SIGN_IN_PATH = `/api/v1/${SIGN_IN}`;
const ENV = { POSTHOG_KEY: "ph_test", APPLE_TEAM_ID: "TEAMID1234" };

describe("App Attest on the app's sign-ins", () => {
  let db: Awaited<ReturnType<typeof getLocalDb>>;
  let username: string;
  let userId: string;

  beforeEach(async () => {
    vi.mocked(captureEvent).mockClear();
    db = await getLocalDb();
    await cleanupDatabase();
    username = "attest_chef";
    userId = (await createUser(db, "attest_chef@example.com", username, PASSWORD)).id;
  });
  afterEach(async () => {
    vi.useRealTimers();
    await cleanupDatabase();
  });

  function call(path: string, body?: string, options: { proof?: string; env?: Record<string, unknown>; method?: string } = {}) {
    const request = new UndiciRequest(`http://localhost/api/v1/${path}`, {
      method: options.method ?? "POST",
      headers: { "Content-Type": "application/json", ...(options.proof === undefined ? {} : { "X-App-Proof": options.proof }) },
      body,
    }) as unknown as Request;
    return action({
      request,
      params: { "*": path },
      context: { cloudflare: { env: options.env ?? ENV, ctx: { waitUntil: vi.fn() } } },
    } as never) as Promise<Response>;
  }

  const credentials = (password = PASSWORD) => JSON.stringify({ emailOrUsername: username, password });
  const signIn = (proof?: string, options: { body?: string; env?: Record<string, unknown> } = {}) =>
    call(SIGN_IN, options.body ?? credentials(), { proof, env: options.env });
  const challenge = async () => ((await (await call("native/app-challenge")).json()) as { data: { challenge: string } }).data.challenge;
  const said = () => vi.mocked(captureEvent).mock.calls
    .map(([, input]) => input)
    .filter(({ event }) => event === SIGN_IN_SUCCEEDED_EVENT || event === SIGN_IN_FAILED_EVENT)
    .map(({ properties }) => (properties as Record<string, unknown>).app_proof);

  async function knownDevice(appId?: string) {
    const device = await makeAppAttestDevice(appId);
    await db.appAttestKey.create({ data: { keyId: device.keyId, publicKey: device.publicKey, usedOn: "2026-01-01" } });
    return device;
  }

  it("counts a sign-in from the real app as ok, and a copy of it as replayed", async () => {
    const device = await knownDevice();
    const proof = await device.sign(SIGN_IN_PATH, credentials(), await challenge());

    expect((await signIn(proof)).status).toBe(201);
    expect((await signIn(proof)).status).toBe(201);

    expect(said()).toEqual(["ok", "replayed"]);
    expect((await db.appAttestKey.findUniqueOrThrow({ where: { keyId: device.keyId } })).usedOn).toBe(new Date().toISOString().slice(0, 10));
  });

  it("passes two sign-ins from one device that arrive the wrong way round", async () => {
    const device = await knownDevice();
    const first = await device.sign(SIGN_IN_PATH, credentials(), await challenge());
    const second = await device.sign(SIGN_IN_PATH, credentials(), await challenge());

    await signIn(second);
    await signIn(first);

    expect(said()).toEqual(["ok", "ok"]);
  });

  it("lets in everyone without a proof, and counts why", async () => {
    for (const proof of [undefined, "unsupported", "unavailable", "failed", "late"]) {
      expect((await signIn(proof)).status).toBe(201);
    }
    expect(said()).toEqual(["missing", "unsupported", "unavailable", "failed", "late"]);
  });

  it("counts where the app got to and what stopped it, and never a script's own words", async () => {
    for (const proof of ["failed attest_invalid_key", "late attest", "failed anything at all", "failed", "nonsense late attest"]) {
      expect((await signIn(proof)).status).toBe(201);
    }
    const counted = vi.mocked(captureEvent).mock.calls.map(([, { event, properties }]) => ({ event, ...properties as Record<string, unknown> }))
      .filter(({ event }) => event === SIGN_IN_SUCCEEDED_EVENT) as Record<string, unknown>[];
    expect(counted.map(({ app_proof, app_proof_reason }) => [app_proof, app_proof_reason])).toEqual([
      ["failed", "attest_invalid_key"], ["late", "attest"], ["failed", "other"], ["failed", undefined], ["wrong", undefined],
    ]);
  });

  it("lets in a proof for another body, another path or another app, and nonsense, and counts each as wrong", async () => {
    const device = await knownDevice();
    const stranger = await knownDevice("TEAMID1234.com.example.other");
    const proofs = [
      await device.sign(SIGN_IN_PATH, credentials("something else"), await challenge()),
      await device.sign("/api/v1/auth/apple/native", credentials(), await challenge()),
      await stranger.sign(SIGN_IN_PATH, credentials(), await challenge()),
      "nonsense",
      btoa("{}"),
      "a".repeat(9_000),
    ];

    for (const proof of proofs) expect((await signIn(proof)).status).toBe(201);

    expect(said()).toEqual(proofs.map(() => "wrong"));
  });

  it("counts a challenge we never gave, or that ran out, as replayed", async () => {
    const device = await knownDevice();
    await db.appAttestChallenge.create({ data: { challenge: "old", expiresAt: new Date(Date.now() - 1) } });

    for (const spent of ["made-up", "old"]) await signIn(await device.sign(SIGN_IN_PATH, credentials(), spent));

    expect(said()).toEqual(["replayed", "replayed"]);
  });

  it("tells the app when its key is gone, and says nothing about any other result", async () => {
    const device = await makeAppAttestDevice();
    const forgotten = await signIn(await device.sign(SIGN_IN_PATH, credentials(), await challenge()));

    expect(forgotten.status).toBe(201);
    expect(forgotten.headers.get("X-App-Proof")).toBe("unknown");
    expect((await signIn("nonsense")).headers.get("X-App-Proof")).toBeNull();
    expect(said()).toEqual(["unknown", "wrong"]);
  });

  it("counts the proof on a failed sign-in too, and tells the app when its key is gone", async () => {
    const body = credentials("wrong password");
    const device = await makeAppAttestDevice();
    const forgotten = await signIn(await device.sign(SIGN_IN_PATH, body, await challenge()), { body });

    expect(forgotten.status).toBe(401);
    expect(forgotten.headers.get("X-App-Proof")).toBe("unknown");
    expect((await signIn("unsupported", { body })).headers.get("X-App-Proof")).toBeNull();
    expect(said()).toEqual(["unknown", "unsupported"]);
  });

  it("lets people in when the check breaks or hangs", async () => {
    for (const error of ["Error", "unknown", "RequestBodyTooLargeError"]) {
      expectConsoleWarning(JSON.stringify({ event: "app_attest.check_failed", error }));
    }
    expectConsoleWarning(JSON.stringify({ event: "app_attest.check_slow" }));
    const app = { teamIdentifier: "TEAMID1234", bundleIdentifier: "app.spoonjoy" };
    const device = await makeAppAttestDevice();
    const proof = await device.sign("/sign-in", "{}", "any");
    const request = (body = "{}") => new UndiciRequest("http://localhost/sign-in", { method: "POST", headers: { "X-App-Proof": proof }, body }) as unknown as Request;

    await expect(checkAppProof(request(), app, () => Promise.reject(new Error("D1 is down")))).resolves.toBe("error");
    await expect(checkAppProof(request(), app, () => Promise.reject("D1 is down"))).resolves.toBe("error");
    await expect(checkAppProof(request("a".repeat(70_000)), app, async () => db)).resolves.toBe("error");
    vi.useFakeTimers();
    const hung = checkAppProof(request(), app, () => new Promise(() => undefined));
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(hung).resolves.toBe("error");
  });

  it.each([
    ["no Apple team, such as a self-hosted one", {}],
    ["the example Apple team left in place", { APPLE_TEAM_ID: "your-apple-team-id" }],
  ])("leaves a server with %s, signing people in as before", async (_name, team) => {
    const env = { POSTHOG_KEY: "ph_test", ...team };
    const device = await makeAppAttestDevice();

    expect((await signIn(await device.sign(SIGN_IN_PATH, credentials(), "any"), { env })).status).toBe(201);
    expect(said()).toEqual(["off"]);
    for (const path of ["native/app-challenge", "native/app-key"]) expect((await call(path, "{}", { env })).status).toBe(404);
  });

  it("answers only POST for a challenge or a key", async () => {
    for (const path of ["native/app-challenge", "native/app-key"]) {
      expect((await call(path, "{}", { method: "PUT" })).status).toBe(405);
    }
  });

  describe("keeping a device's key", () => {
    const env = { ...ENV, APPLE_TEAM_ID: real.teamIdentifier };
    const offer = (over: Record<string, string> = {}) =>
      call("native/app-key", JSON.stringify({ key: real.keyId, challenge: real.challenge, attestation: real.attestation, ...over }), { env });
    const give = (value: string) => db.appAttestChallenge.create({ data: { challenge: value, expiresAt: new Date(Date.now() + 60_000) } });

    it("keeps none that Apple signed for another app, and spends the challenge it came with", async () => {
      vi.spyOn(console, "info").mockImplementation(() => undefined);
      await give(real.challenge);

      const response = await offer();

      expect(response.status).toBe(201);
      await expect(response.json()).resolves.toMatchObject({ data: { kept: false } });
      expect(await db.appAttestKey.count()).toBe(0);
      expect(await db.appAttestChallenge.count()).toBe(0);
      await expect((await offer()).json()).resolves.toMatchObject({ data: { kept: false } });
      vi.mocked(console.info).mockRestore();
    });

    it("keeps one Apple signed for the app, with no account and only the day", async () => {
      await give(real.challenge);
      const app = { teamIdentifier: real.teamIdentifier, bundleIdentifier: real.bundleIdentifier };

      await expect(keepAppAttestKey(db, app, { key: real.keyId, challenge: real.challenge, attestation: real.attestation })).resolves.toBe(true);

      expect(await db.appAttestKey.findMany()).toEqual([
        { keyId: real.keyId, publicKey: expect.stringContaining("PUBLIC KEY"), usedOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
      ]);
    });

    it("deletes a key once it has gone unused for 90 days, and no sooner", async () => {
      const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
      for (const days of [89, 90]) await db.appAttestKey.create({ data: { keyId: `${days}`, publicKey: "", usedOn: daysAgo(days) } });

      await expect(deleteUnusedAppAttestKeys(db)).resolves.toBe(1);

      expect(await db.appAttestKey.findMany({ select: { keyId: true } })).toEqual([{ keyId: "89" }]);
    });

    it("refuses a request that names no key", async () => {
      expect((await offer({ key: "" })).status).toBe(400);
    });
  });

  it("counts the proof on the exchange that ends a browser sign-in in the app, and not for other clients", async () => {
    const verifier = "verifier-0123456789-abcdefghijklmnopqrstuvwxyz";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const codeChallenge = Buffer.from(digest).toString("base64url");
    async function exchange(redirectUri: string, sign: (body: string) => Promise<string>, env: Record<string, unknown> = ENV) {
      const client = await db.oAuthClient.create({ data: { clientName: "Spoonjoy Apple", redirectUris: redirectUri } });
      const code = await createAuthorizationCode(db, {
        clientId: client.id, userId, redirectUri, codeChallenge, codeChallengeMethod: "S256", scope: "kitchen:read", resource: null,
      });
      const body = new URLSearchParams({
        grant_type: "authorization_code", client_id: client.id, redirect_uri: redirectUri, code, code_verifier: verifier,
      }).toString();
      const request = new UndiciRequest("http://localhost/oauth/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "X-App-Proof": await sign(body) },
        body,
      });
      const send = async () => {
        const response = await tokenAction({
          request: request.clone(), params: {}, context: { cloudflare: { env, ctx: { waitUntil: vi.fn() } } },
        } as never);
        const { app_proof, app_proof_reason } = vi.mocked(captureEvent).mock.calls.at(-1)![1].properties as Record<string, unknown>;
        return [response.status, app_proof, ...(app_proof_reason ? [app_proof_reason] : [])];
      };
      // The second try is refused, because a code works once.
      return [await send(), await send()];
    }
    const device = await knownDevice();

    const once = await challenge();
    expect(await exchange(SPOONJOY_APPLE_OAUTH_REDIRECT_URI, (body) => device.sign("/oauth/token", body, once))).toEqual([[200, "ok"], [400, "replayed"]]);
    expect(await exchange("https://client.example/callback", async () => "late attest")).toEqual([[200, undefined], [400, undefined]]);
    expect((await exchange(SPOONJOY_APPLE_OAUTH_REDIRECT_URI, async () => "late attest"))[0]).toEqual([200, "late", "attest"]);
    const mistyped = { ...ENV, APPLE_TEAM_ID: "your-apple-team-id" };
    expect(await exchange(SPOONJOY_APPLE_OAUTH_REDIRECT_URI, (body) => device.sign("/oauth/token", body, "any"), mistyped)).toEqual([[200, "off"], [400, "off"]]);
  });
});
