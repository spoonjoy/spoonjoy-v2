import { describe, expect, it } from "vitest";

import { checkAppProof, keepAppAttestKey, type AppAttestDb } from "../../app/lib/app-attest.server";
import real from "../fixtures/app-attest/real-attestation.json";
import { makeAppAttestDevice } from "../helpers/app-attest";

// node-app-attest reads Apple's certificates with Node's crypto, so this runs it in workerd, where the site does.
// The rows are held in memory because this lane's database isn't migrated yet when this file runs.
function memoryDb() {
  const keys = new Map<string, { keyId: string; publicKey: string; usedOn: string }>();
  const challenges = new Set<string>();
  const db = {
    appAttestKey: {
      findUnique: async ({ where }: { where: { keyId: string } }) => keys.get(where.keyId) ?? null,
      deleteMany: async () => ({ count: 0 }),
      updateMany: async () => ({ count: 1 }),
      upsert: async ({ create }: { create: { keyId: string; publicKey: string; usedOn: string } }) => {
        keys.set(create.keyId, create);
        return create;
      },
    },
    appAttestChallenge: {
      deleteMany: async ({ where }: { where: { challenge: string } }) => ({ count: challenges.delete(where.challenge) ? 1 : 0 }),
    },
  };
  return { keys, challenges, db: db as unknown as AppAttestDb };
}

const realApp = { teamIdentifier: real.teamIdentifier, bundleIdentifier: real.bundleIdentifier };
const offered = { key: real.keyId, challenge: real.challenge, attestation: real.attestation };

describe("App Attest in workerd", () => {
  it("keeps a real device's key once, for its own app and challenge only", async () => {
    const { db, keys, challenges } = memoryDb();
    const changed = Uint8Array.from(atob(real.attestation), (character) => character.charCodeAt(0));
    changed[400] ^= 1;

    for (const [app, offer] of [
      [{ ...realApp, bundleIdentifier: "app.spoonjoy" }, offered],
      [realApp, { ...offered, challenge: "another" }],
      [realApp, { ...offered, attestation: btoa(String.fromCharCode(...changed)) }],
      [realApp, { ...offered, attestation: "not base64!" }],
    ] as const) {
      challenges.add(offer.challenge);
      await expect(keepAppAttestKey(db, app, offer)).resolves.toBe(false);
    }
    expect(keys.size).toBe(0);

    challenges.add(real.challenge);
    await expect(keepAppAttestKey(db, realApp, offered)).resolves.toBe(true);
    await expect(keepAppAttestKey(db, realApp, offered)).resolves.toBe(false);
    expect([...keys.keys()]).toEqual([real.keyId]);
  });

  it("passes a request a known device signed, and leaves its body to be read", async () => {
    const { db, keys, challenges } = memoryDb();
    const device = await makeAppAttestDevice();
    keys.set(device.keyId, { keyId: device.keyId, publicKey: device.publicKey, usedOn: "2026-01-01" });
    challenges.add("once");
    const body = JSON.stringify({ emailOrUsername: "chef" });
    const request = new Request("https://spoonjoy.test/sign-in", {
      method: "POST",
      headers: { "X-App-Proof": await device.sign("/sign-in", body, "once") },
      body,
    });

    const proof = checkAppProof(request, { teamIdentifier: "TEAMID1234", bundleIdentifier: "app.spoonjoy" }, async () => db);

    await expect(request.text()).resolves.toBe(body);
    await expect(proof).resolves.toBe("ok");
  });
});
