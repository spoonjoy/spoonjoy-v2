import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { faker } from "@faker-js/faker";
import { createApiCredential } from "~/lib/api-auth.server";
import {
  completeCommittedIdempotencyKey,
  completeIdempotencyKey,
  idempotencyCompletionFailureSummary,
  hashIdempotencyRequest,
  idempotencyClientKey,
  IdempotencyConflictError,
  IDEMPOTENCY_TTL_MS,
  replayIdempotencyResponse,
  newReservationId,
  releaseIdempotencyKeyForRetry,
  reserveIdempotencyKey,
} from "~/lib/api-idempotency.server";
import { getLocalDb } from "~/lib/db.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { createTestUser } from "../utils";

describe("API idempotency helpers", () => {
  let db: Awaited<ReturnType<typeof getLocalDb>>;
  let userId: string;
  const now = new Date("2026-06-01T20:00:00.000Z");

  beforeEach(async () => {
    await cleanupDatabase();
    db = await getLocalDb();
    userId = (await db.user.create({ data: createTestUser() })).id;
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  it("exports helpers for hashing, reserving, completing, and replaying idempotent mutations", async () => {
    const mod = await import("~/lib/api-idempotency.server");

    expect(mod).toMatchObject({
      hashIdempotencyRequest: expect.any(Function),
      idempotencyClientKey: expect.any(Function),
      reserveIdempotencyKey: expect.any(Function),
      completeIdempotencyKey: expect.any(Function),
      replayIdempotencyResponse: expect.any(Function),
      IdempotencyConflictError: expect.any(Function),
    });
  });

  it("canonicalizes request hashes across object key order and request fields", async () => {
    const first = await hashIdempotencyRequest({
      method: "post",
      path: "/api/v1/shopping-list/items",
      body: { name: "Eggs", clientMutationId: "m1", nested: { b: 2, a: 1 } },
    });
    const reordered = await hashIdempotencyRequest({
      method: "POST",
      path: "/api/v1/shopping-list/items",
      body: { nested: { a: 1, b: 2 }, clientMutationId: "m1", name: "Eggs" },
    });
    const differentPath = await hashIdempotencyRequest({
      method: "POST",
      path: "/api/v1/shopping-list/items/item-1",
      body: { name: "Eggs", clientMutationId: "m1", nested: { b: 2, a: 1 } },
    });
    const arrayBody = await hashIdempotencyRequest({
      method: "POST",
      path: "/api/v1/shopping-list/items",
      body: ["Eggs", null, 2],
    });
    const primitiveBody = await hashIdempotencyRequest({
      method: "POST",
      path: "/api/v1/shopping-list/items",
      body: "Eggs",
    });

    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(reordered).toBe(first);
    expect(differentPath).not.toBe(first);
    expect(arrayBody).not.toBe(first);
    expect(primitiveBody).not.toBe(arrayBody);
  });

  it("derives client keys for bearer, session, and bearer principals missing credential ids", () => {
    expect(idempotencyClientKey({
      id: userId,
      source: "bearer",
      credentialId: "cred-1",
    })).toBe(`chef:${userId}`);
    expect(idempotencyClientKey({
      id: userId,
      source: "session",
    })).toBe(`chef:${userId}`);
    expect(idempotencyClientKey({
      id: userId,
      source: "bearer",
    })).toBe(`chef:${userId}`);
  });

  it("reserves first use, completes it, and replays exact requests with the current request id", async () => {
    const credential = await createApiCredential(db, userId, `Client ${faker.string.alphanumeric(6)}`);
    const requestHash = await hashIdempotencyRequest({
      method: "POST",
      path: "/api/v1/shopping-list/items",
      body: { clientMutationId: "m1", name: "Eggs" },
    });
    const clientKey = idempotencyClientKey({
      id: userId,
      source: "bearer",
      credentialId: credential.credential.id,
    });

    const first = await reserveIdempotencyKey(db, {
      userId,
      credentialId: credential.credential.id,
      clientKey,
      key: "m1",
      operation: "shopping_list.items.create",
      requestHash,
      now,
    });

    expect(first).toMatchObject({
      status: "reserved",
      record: {
        userId,
        credentialId: credential.credential.id,
        clientKey,
        key: "m1",
        operation: "shopping_list.items.create",
        requestHash,
        responseStatus: null,
        responseBody: null,
        expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
      },
    });

    if (first.status !== "reserved") throw new Error("expected reservation");
    await completeIdempotencyKey(db, first.record.id, {
      status: 201,
      body: {
        ok: true,
        requestId: "req_old",
        data: {
          item: { id: "item-1", name: "Eggs" },
          mutation: { clientMutationId: "m1", replayed: false },
        },
      },
    });

    const replay = await reserveIdempotencyKey(db, {
      userId,
      credentialId: credential.credential.id,
      clientKey,
      key: "m1",
      operation: "shopping_list.items.create",
      requestHash,
      now: new Date(now.getTime() + 1_000),
    });

    expect(replay.status).toBe("replay");
    if (replay.status !== "replay") throw new Error("expected replay");
    expect(replayIdempotencyResponse(replay.record, "req_current")).toEqual({
      status: 201,
      body: {
        ok: true,
        requestId: "req_current",
        data: {
          item: { id: "item-1", name: "Eggs" },
          mutation: { clientMutationId: "m1", replayed: true },
        },
      },
    });
  });

  it("reports conflicts for reused keys with different operation or request hash", async () => {
    const requestHash = await hashIdempotencyRequest({
      method: "PATCH",
      path: "/api/v1/shopping-list/items/item-1",
      body: { clientMutationId: "m2", checked: true },
    });
    const changedHash = await hashIdempotencyRequest({
      method: "PATCH",
      path: "/api/v1/shopping-list/items/item-1",
      body: { clientMutationId: "m2", checked: false },
    });

    await reserveIdempotencyKey(db, {
      userId,
      clientKey: `session:${userId}`,
      key: "m2",
      operation: "shopping_list.items.check",
      requestHash,
      now,
    });

    await expect(reserveIdempotencyKey(db, {
      userId,
      clientKey: `session:${userId}`,
      key: "m2",
      operation: "shopping_list.items.delete",
      requestHash,
      now,
    })).resolves.toMatchObject({ status: "conflict" });
    await expect(reserveIdempotencyKey(db, {
      userId,
      clientKey: `session:${userId}`,
      key: "m2",
      operation: "shopping_list.items.check",
      requestHash: changedHash,
      now,
    })).resolves.toMatchObject({ status: "conflict" });

    expect(new IdempotencyConflictError()).toMatchObject({
      name: "IdempotencyConflictError",
      code: "idempotency_conflict",
      status: 409,
      message: "Idempotency key was already used for a different request",
    });
    expect(new IdempotencyConflictError("custom")).toMatchObject({ message: "custom" });
  });

  it("replays stored error responses and rejects incomplete response rows", async () => {
    const failed = replayIdempotencyResponse({
      responseStatus: 400,
      responseBody: JSON.stringify({
        ok: false,
        requestId: "req_old",
        error: { code: "validation_error", message: "Bad", status: 400 },
      }),
    }, "req_new");
    const primitive = replayIdempotencyResponse({
      responseStatus: 202,
      responseBody: JSON.stringify("accepted"),
    }, "req_primitive");

    expect(failed).toEqual({
      status: 400,
      body: {
        ok: false,
        requestId: "req_new",
        error: { code: "validation_error", message: "Bad", status: 400 },
      },
    });
    expect(() => replayIdempotencyResponse({ responseStatus: null, responseBody: null }, "req_pending"))
      .toThrow("not complete");
    expect(primitive).toEqual({ status: 202, body: "accepted" });
  });

  it("returns in-flight for incomplete rows until the idempotency key expires", async () => {
    const requestHash = await hashIdempotencyRequest({
      method: "POST",
      path: "/api/v1/shopping-list/items",
      body: { clientMutationId: "m-pending", name: "Eggs" },
    });
    const clientKey = idempotencyClientKey({ id: userId, source: "session" });
    const first = await reserveIdempotencyKey(db, {
      userId,
      clientKey,
      key: "m-pending",
      operation: "shopping_list.items.create",
      requestHash,
      now,
    });
    if (first.status !== "reserved") throw new Error("expected reservation");

    await expect(reserveIdempotencyKey(db, {
      userId,
      clientKey,
      key: "m-pending",
      operation: "shopping_list.items.create",
      requestHash,
      now: new Date(now.getTime() + 1_000),
    })).resolves.toMatchObject({ status: "in_flight" });

    await db.apiIdempotencyKey.update({
      where: { id: first.record.id },
      data: { updatedAt: new Date(now.getTime() - 60_001) },
    });

    const stillInFlight = await reserveIdempotencyKey(db, {
      userId,
      clientKey,
      key: "m-pending",
      operation: "shopping_list.items.create",
      requestHash,
      now,
    });

    expect(stillInFlight).toMatchObject({ status: "in_flight", record: { id: first.record.id } });
  });

  it("replays stored rows even if their original credential was later revoked", async () => {
    const credential = await createApiCredential(db, userId, `Replay ${faker.string.alphanumeric(6)}`);
    const requestHash = await hashIdempotencyRequest({
      method: "DELETE",
      path: "/api/v1/shopping-list/items/item-1",
      body: { clientMutationId: "m3" },
    });
    const clientKey = `credential:${credential.credential.id}`;
    const reserved = await reserveIdempotencyKey(db, {
      userId,
      credentialId: credential.credential.id,
      clientKey,
      key: "m3",
      operation: "shopping_list.items.delete",
      requestHash,
      now,
    });
    if (reserved.status !== "reserved") throw new Error("expected reservation");

    await completeIdempotencyKey(db, reserved.record.id, {
      status: 200,
      body: { ok: true, requestId: "req_old", data: { mutation: { clientMutationId: "m3", replayed: false } } },
    });
    await db.apiCredential.update({
      where: { id: credential.credential.id },
      data: { revokedAt: new Date(now.getTime() + 1_000) },
    });

    await expect(reserveIdempotencyKey(db, {
      userId,
      credentialId: credential.credential.id,
      clientKey,
      key: "m3",
      operation: "shopping_list.items.delete",
      requestHash,
      now: new Date(now.getTime() + 2_000),
    })).resolves.toMatchObject({ status: "replay" });
  });

  it("deletes expired rows for the same key before reservation so keys can be reused", async () => {
    const oldHash = await hashIdempotencyRequest({
      method: "POST",
      path: "/api/v1/shopping-list/items",
      body: { clientMutationId: "reuse", name: "Milk" },
    });
    const newHash = await hashIdempotencyRequest({
      method: "POST",
      path: "/api/v1/shopping-list/items",
      body: { clientMutationId: "reuse", name: "Oats" },
    });
    const first = await reserveIdempotencyKey(db, {
      userId,
      clientKey: `session:${userId}`,
      key: "reuse",
      operation: "shopping_list.items.create",
      requestHash: oldHash,
      now,
    });
    if (first.status !== "reserved") throw new Error("expected reservation");
    await db.apiIdempotencyKey.update({
      where: { id: first.record.id },
      data: { expiresAt: new Date(now.getTime() - 1) },
    });

    const reused = await reserveIdempotencyKey(db, {
      userId,
      clientKey: `session:${userId}`,
      key: "reuse",
      operation: "shopping_list.items.create",
      requestHash: newHash,
      now,
    });

    expect(reused).toMatchObject({
      status: "reserved",
      record: { key: "reuse", requestHash: newHash },
    });
    expect(await db.apiIdempotencyKey.count({
      where: { userId, clientKey: `session:${userId}`, key: "reuse" },
    })).toBe(1);
  });

  it("recovers only true unique-key reservation races", async () => {
    const racedRecord = {
      id: "race-id",
      userId,
      credentialId: null,
      clientKey: `session:${userId}`,
      key: "race",
      operation: "shopping_list.items.create",
      requestHash: "hash",
      responseStatus: null,
      responseBody: null,
      createdAt: now,
      updatedAt: now,
      expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
    };

    const raceDb = (target: unknown, raced: unknown = racedRecord) => ({
      apiIdempotencyKey: {
        deleteMany: vi.fn(async () => ({ count: 0 })),
        findUnique: vi.fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(raced),
        create: vi.fn(async () => {
          throw { code: "P2002", meta: { target } };
        }),
      },
    }) as any;

    await expect(reserveIdempotencyKey(raceDb("ApiIdempotencyKey_userId_clientKey_key_key"), {
      userId,
      clientKey: `session:${userId}`,
      key: "race",
      operation: "shopping_list.items.create",
      requestHash: "hash",
      now,
    })).resolves.toMatchObject({ status: "in_flight", record: { id: "race-id" } });

    await expect(reserveIdempotencyKey(raceDb(["userId", "clientKey", "key"]), {
      userId,
      clientKey: `session:${userId}`,
      key: "race",
      operation: "shopping_list.items.create",
      requestHash: "changed",
      now,
    })).resolves.toMatchObject({ status: "conflict", record: { id: "race-id" } });

    await expect(reserveIdempotencyKey(raceDb({ userId_clientKey_key: { userId, clientKey: "client", key: "race" } }, null), {
      userId,
      clientKey: `session:${userId}`,
      key: "race",
      operation: "shopping_list.items.create",
      requestHash: "hash",
      now,
    })).rejects.toMatchObject({ code: "P2002" });

    await expect(reserveIdempotencyKey(raceDb(["userId"]), {
      userId,
      clientKey: `session:${userId}`,
      key: "race",
      operation: "shopping_list.items.create",
      requestHash: "hash",
      now,
    })).rejects.toMatchObject({ code: "P2002" });

    const nonPrismaDb = {
      apiIdempotencyKey: {
        deleteMany: vi.fn(async () => ({ count: 0 })),
        findUnique: vi.fn(async () => null),
        create: vi.fn(async () => {
          throw new Error("not unique");
        }),
      },
    } as any;

    await expect(reserveIdempotencyKey(nonPrismaDb, {
      userId,
      clientKey: `session:${userId}`,
      key: "race",
      operation: "shopping_list.items.create",
      requestHash: "hash",
      now,
    })).rejects.toThrow("not unique");

    const falsyRaceDb = {
      apiIdempotencyKey: {
        deleteMany: vi.fn(async () => ({ count: 0 })),
        findUnique: vi.fn(async () => null),
        create: vi.fn(async () => {
          throw null;
        }),
      },
    } as any;

    await expect(reserveIdempotencyKey(falsyRaceDb, {
      userId,
      clientKey: `session:${userId}`,
      key: "race",
      operation: "shopping_list.items.create",
      requestHash: "hash",
      now,
    })).rejects.toBeNull();

    const primitiveRaceDb = {
      apiIdempotencyKey: {
        deleteMany: vi.fn(async () => ({ count: 0 })),
        findUnique: vi.fn(async () => null),
        create: vi.fn(async () => {
          throw "not an object";
        }),
      },
    } as any;

    await expect(reserveIdempotencyKey(primitiveRaceDb, {
      userId,
      clientKey: `session:${userId}`,
      key: "race",
      operation: "shopping_list.items.create",
      requestHash: "hash",
      now,
    })).rejects.toBe("not an object");
  });

  it("uses the current time when no reservation clock is provided", async () => {
    const before = Date.now();
    const requestHash = await hashIdempotencyRequest({
      method: "POST",
      path: "/api/v1/shopping-list/items",
      body: { clientMutationId: "clock", name: "Flour" },
    });

    const result = await reserveIdempotencyKey(db, {
      userId,
      clientKey: `session:${userId}`,
      key: "clock",
      operation: "shopping_list.items.create",
      requestHash,
    });

    expect(result.status).toBe("reserved");
    if (result.status !== "reserved") throw new Error("expected reservation");
    expect(result.record.expiresAt.getTime()).toBeGreaterThanOrEqual(before + IDEMPOTENCY_TTL_MS);
  });

  it("saves a committed write's response, trying twice, and answers the last failure", async () => {
    const reserved = await reserveIdempotencyKey(db, {
      userId,
      clientKey: `chef:${userId}`,
      key: "committed-save",
      operation: "recipes.create",
      requestHash: "hash",
      now,
    });
    const response = { status: 201, body: { ok: true } };
    const update = vi.spyOn(db.apiIdempotencyKey, "update");

    update.mockRejectedValueOnce(new Error("first")).mockRejectedValueOnce(new Error("second"));
    await expect(completeCommittedIdempotencyKey(db, reserved.record.id, response)).resolves.toEqual(new Error("second"));
    await expect(db.apiIdempotencyKey.findUniqueOrThrow({ where: { id: reserved.record.id } }))
      .resolves.toMatchObject({ responseStatus: null });

    update.mockRejectedValueOnce(new Error("first"));
    await expect(completeCommittedIdempotencyKey(db, reserved.record.id, response)).resolves.toBeNull();
    await expect(db.apiIdempotencyKey.findUniqueOrThrow({ where: { id: reserved.record.id } }))
      .resolves.toMatchObject({ responseStatus: 201, responseBody: JSON.stringify({ ok: true }) });
    update.mockRestore();
  });

  it("summarizes a failed key save by its Prisma code, or its message", () => {
    expect(idempotencyCompletionFailureSummary(Object.assign(new Error("Record not found"), { code: "P2025" }))).toBe("P2025");
    expect(idempotencyCompletionFailureSummary(new Error("D1 is down"))).toBe("D1 is down");
    expect(idempotencyCompletionFailureSummary(new Error("Invalid `update()` invocation:\n  data: { responseBody: \"Chef's soup\" }")))
      .toBe("Invalid `update()` invocation:");
    expect(idempotencyCompletionFailureSummary("timeout")).toBe("timeout");
    expect(idempotencyCompletionFailureSummary(null)).toBe("null");
  });
});

describe("API idempotency keys when D1's connection drops", () => {
  let db: Awaited<ReturnType<typeof getLocalDb>>;
  let userId: string;
  const NETWORK_LOST = "D1_ERROR: Network connection lost.";

  beforeEach(async () => {
    await cleanupDatabase();
    db = await getLocalDb();
    userId = (await db.user.create({ data: createTestUser() })).id;
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  /** The client, with one method on idempotency keys failing once with a lost connection, after (`answer`) or before running. */
  function losing(method: "create" | "update" | "updateMany", lost: "answer" | "write") {
    let failed = false;
    return new Proxy(db, {
      get: (target, prop) => prop === "apiIdempotencyKey"
        ? new Proxy(target.apiIdempotencyKey, {
          get: (keys, name) => name !== method ? Reflect.get(keys, name) : async (args: never) => {
            if (failed) return (keys[method] as (args: never) => Promise<unknown>)(args);
            failed = true;
            if (lost === "answer") await (keys[method] as (args: never) => Promise<unknown>)(args);
            throw new Error(NETWORK_LOST);
          },
        })
        : Reflect.get(target, prop),
    }) as typeof db;
  }

  const input = (requestHash = "hash-a") => ({
    userId,
    clientKey: `chef:${userId}`,
    key: "retry-key",
    operation: "recipes.create",
    requestHash,
  });

  it("answers its own reservation when the create committed but its answer was lost", async () => {
    const reservation = await reserveIdempotencyKey(losing("create", "answer"), input());

    expect(reservation.status).toBe("reserved");
    expect(await db.apiIdempotencyKey.count()).toBe(1);
    // Another request with the same key still sees the reservation in flight.
    await expect(reserveIdempotencyKey(db, input())).resolves.toMatchObject({ status: "in_flight", record: { id: reservation.record.id } });
  });

  it("reserves once when the create never reached the database", async () => {
    const reservation = await reserveIdempotencyKey(losing("create", "write"), input());
    expect(reservation.status).toBe("reserved");
    expect(await db.apiIdempotencyKey.count()).toBe(1);
  });

  it("saves the response again after a lost connection, leaving one saved response", async () => {
    const reservation = await reserveIdempotencyKey(db, input());
    await completeIdempotencyKey(losing("update", "answer"), reservation.record.id, { status: 201, body: { ok: true } });

    await expect(reserveIdempotencyKey(db, input())).resolves.toMatchObject({
      status: "replay",
      record: { responseStatus: 201, responseBody: JSON.stringify({ ok: true }) },
    });
  });

  describe("a key released after D1 was briefly unavailable", () => {
    async function released() {
      const reservation = await reserveIdempotencyKey(db, input());
      if (reservation.status !== "reserved") throw new Error("expected reservation");
      await releaseIdempotencyKeyForRetry(db, reservation.record.id);
      return reservation.record;
    }

    it("lets the client's retry of the same request take it over, under the same key id, once", async () => {
      const record = await released();
      expect(await db.apiIdempotencyKey.findUnique({ where: { id: record.id } }))
        .toMatchObject({ responseStatus: 503, responseBody: null });

      const retry = await reserveIdempotencyKey(db, input());
      expect(retry).toMatchObject({ status: "reserved", resumed: true, record: { id: record.id, responseStatus: null } });
      // A second retry while the first runs waits, as for any key in flight.
      await expect(reserveIdempotencyKey(db, input())).resolves.toMatchObject({ status: "in_flight", record: { id: record.id } });
      expect(await db.apiIdempotencyKey.count()).toBe(1);
    });

    it("answers a conflict to a different request with the same key", async () => {
      await released();
      await expect(reserveIdempotencyKey(db, input("hash-b"))).resolves.toMatchObject({ status: "conflict" });
    });

    it("never releases a key whose response was saved", async () => {
      const reservation = await reserveIdempotencyKey(db, input());
      await completeIdempotencyKey(db, reservation.record.id, { status: 201, body: { ok: true } });
      await releaseIdempotencyKeyForRetry(db, reservation.record.id);
      await expect(reserveIdempotencyKey(db, input())).resolves.toMatchObject({
        status: "replay",
        record: { responseStatus: 201 },
      });
    });

    it.each([
      ["an hour", 60 * 60_000, 10 * 60_000, "a day after the takeover"],
      ["ninety days", 90 * IDEMPOTENCY_TTL_MS, 10 * 60_000, "when it already did"],
      ["an hour, for an operation without its own limit,", 60 * 60_000, undefined, "when it already did"],
    ] as const)("makes a key with %s left that is taken over expire as it should", async (_left, leftMs, stoppedAfterMs, expires) => {
      const record = await released();
      const expiresAt = new Date(Date.now() + leftMs);
      await db.apiIdempotencyKey.update({ where: { id: record.id }, data: { expiresAt } });
      const now = new Date();
      const retry = await reserveIdempotencyKey(db, { ...input(), now, stoppedAfterMs });
      expect(retry).toMatchObject({ status: "reserved", resumed: true });
      const row = await db.apiIdempotencyKey.findUniqueOrThrow({ where: { id: record.id } });
      expect(row.expiresAt).toEqual(retry.record.expiresAt);
      if (expires === "when it already did") expect(row.expiresAt).toEqual(expiresAt);
      else expect(row.expiresAt.getTime()).toBeGreaterThanOrEqual(now.getTime() + IDEMPOTENCY_TTL_MS);
    });

    it("leaves a key that a retry has taken over since the time it is given", async () => {
      const first = await released();
      const retry = await reserveIdempotencyKey(db, input());
      await releaseIdempotencyKeyForRetry(db, first.id, first.updatedAt);
      await expect(reserveIdempotencyKey(db, input())).resolves.toMatchObject({ status: "in_flight" });
      await releaseIdempotencyKeyForRetry(db, first.id, retry.record.updatedAt);
      await expect(reserveIdempotencyKey(db, input())).resolves.toMatchObject({ status: "reserved", resumed: true });
    });

    it.each(["answer", "write"] as const)(
      "takes the key over once when the takeover's connection drops (lost %s)",
      async (lost) => {
        const record = await released();
        const retry = await reserveIdempotencyKey(losing("updateMany", lost), input());
        expect(retry).toMatchObject({ status: "reserved", resumed: true, record: { id: record.id } });
        await expect(reserveIdempotencyKey(db, input())).resolves.toMatchObject({ status: "in_flight" });
      },
    );

    it("waits when another retry took the key over first", async () => {
      const record = await released();
      const at = new Date();
      await db.apiIdempotencyKey.update({ where: { id: record.id }, data: { updatedAt: new Date(at.getTime() - 60 * 60_000) } });
      const racing = new Proxy(db, {
        get: (target, prop) => prop === "apiIdempotencyKey"
          ? new Proxy(target.apiIdempotencyKey, {
            get: (keys, name) => name !== "updateMany" ? Reflect.get(keys, name) : async (args: never) => {
              // The other retry's takeover lands between this request's read and its claim.
              await db.apiIdempotencyKey.update({ where: { id: record.id }, data: { responseStatus: null } });
              return keys.updateMany(args);
            },
          })
          : Reflect.get(target, prop),
      }) as typeof db;

      // The answer is as recent as that takeover, not as old as the key was when it was read.
      await expect(reserveIdempotencyKey(racing, { ...input(), now: at })).resolves.toMatchObject({ status: "in_flight", record: { id: record.id, updatedAt: at } });
    });

    it("answers D1 unavailable when the release cannot reach D1", async () => {
      const reservation = await reserveIdempotencyKey(db, input());
      const down = new Proxy(db, {
        get: (target, prop) => prop === "apiIdempotencyKey"
          ? new Proxy(target.apiIdempotencyKey, {
            get: (keys, name) => name !== "updateMany" ? Reflect.get(keys, name) : async () => {
              throw new Error(NETWORK_LOST);
            },
          })
          : Reflect.get(target, prop),
      }) as typeof db;

      await expect(releaseIdempotencyKeyForRetry(down, reservation.record.id)).rejects.toMatchObject({ name: "D1WriteUnavailableError" });
      // The key stays in flight until it expires, as before a release existed.
      await expect(reserveIdempotencyKey(db, input())).resolves.toMatchObject({ status: "in_flight" });
    });
  });

  it("makes reservation ids shaped like Prisma's cuids, in time order", () => {
    const first = newReservationId(new Date("2026-06-01T20:00:00.000Z"));
    const later = newReservationId(new Date("2026-06-01T20:00:00.001Z"));
    expect(first).toMatch(/^c[a-z0-9]{24}$/);
    expect(later).toMatch(/^c[a-z0-9]{24}$/);
    expect(later > first).toBe(true);
    expect(newReservationId(new Date(0))).toMatch(/^c00000000[a-z0-9]{16}$/);
  });
});

