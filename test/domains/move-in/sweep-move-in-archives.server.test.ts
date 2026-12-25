// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { moveInJobStore, readMoveInProgress } from "~/domains/move-in/adapters/storage/job-store.server";
import {
  MOVE_IN_ABANDONED_MS,
  MOVE_IN_UPLOAD_BACKSTOP_MS,
  MOVE_IN_UPLOAD_GRACE_MS,
  runScheduledMoveInSweep,
  sweepMoveInArchives,
  sweepMoveInUploads,
} from "~/domains/move-in/adapters/worker/sweep-move-in-archives.server";
import { MOVE_IN_UPLOAD_KEPT_MS } from "~/domains/move-in/adapters/worker/backup-upload.server";
import type { Jobs } from "~/domains/platform";
import { migratedSqliteD1, type MigratedSqlite } from "../../helpers/migrated-sqlite";
import { newMoveInJob } from "./support/new-move-in-job";

let database: MigratedSqlite;
const start = new Date("2026-11-23T12:00:00.000Z");
const at = (ms: number) => new Date(start.getTime() + ms);

/** An R2 bucket in memory that lists by prefix, a page at a time, and deletes. */
function memoryBucket(objects: Record<string, Date>) {
  const listed: Array<string | undefined> = [];
  return {
    objects,
    listed,
    async list({ prefix, cursor, limit }: { prefix: string; cursor?: string; limit?: number }) {
      listed.push(prefix);
      const keys = Object.keys(objects).filter((key) => key.startsWith(prefix)).sort();
      const from = cursor ? Number(cursor) : 0;
      const page = keys.slice(from, from + (limit ?? 1000));
      const next = from + page.length;
      return {
        objects: page.map((key) => ({ key, uploaded: objects[key] })),
        truncated: next < keys.length,
        cursor: next < keys.length ? String(next) : undefined,
      };
    },
    delete: async (keys: string | string[]) => {
      for (const key of [keys].flat()) delete objects[key];
    },
    aborted: [] as string[],
    /** Uploads in parts storage won't abort, by upload id. */
    refuses: new Set<string>(),
    resumeMultipartUpload(_key: string, uploadId: string) {
      return {
        abort: async () => {
          if (this.refuses.has(uploadId)) throw new Error("NoSuchUpload");
          this.aborted.push(uploadId);
        },
      };
    },
  };
}

/** An upload in parts the cook began at `startedAt`, with one part in, and the job it became, if any. */
function upload(id: string, startedAt: Date, jobId: string | null = null) {
  database.sqlite.prepare(
    `INSERT INTO "ImportUpload" ("id", "ownerId", "fingerprint", "archiveKey", "uploadId", "name", "size", "partSize", "startedAt", "jobId")
     VALUES (?, 'chef-1', 'fp', ?, ?, 'backup.zip', 100, 10, ?, ?)`,
  ).run(id, `pending-uploads/move-in/chef-1/${id}.zip`, `r2-${id}`, startedAt.toISOString(), jobId);
  database.sqlite.prepare(`INSERT INTO "ImportUploadPart" ("uploadId", "partNumber", "etag", "size") VALUES (?, 1, 'e', 10)`).run(id);
}

const uploadIds = () => database.sqlite.prepare(`SELECT "id" FROM "ImportUpload" ORDER BY "id"`).all().map((row) => (row as { id: string }).id);

const job = (archiveKey: string) =>
  newMoveInJob(database.binding, { ownerId: "chef-1", kind: "mealie-backup", archiveKey, archiveName: "backup.zip", now: start });

beforeEach(() => {
  database = migratedSqliteD1();
  database.sqlite.prepare(`INSERT INTO "User" ("id", "email", "username") VALUES ('chef-1', 'cook@example.com', 'chef')`).run();
});

afterEach(() => database.close());

describe("sweepMoveInArchives", () => {
  it("deletes the backup of a job that finished, and keeps one still moving in", async () => {
    const done = await job("pending-uploads/move-in/chef-1/done.zip");
    await moveInJobStore(database.binding, () => start).updateJob(done, { status: "done", phase: "done" });
    await job("pending-uploads/move-in/chef-1/live.zip");
    const bucket = memoryBucket({ "pending-uploads/move-in/chef-1/done.zip": start, "pending-uploads/move-in/chef-1/live.zip": start });
    expect(await sweepMoveInArchives({ db: database.binding, bucket, now: at(60_000) })).toEqual({ deleted: 1, expired: 0 });
    expect(Object.keys(bucket.objects)).toEqual(["pending-uploads/move-in/chef-1/live.zip"]);
    expect(bucket.listed).toEqual(["pending-uploads/move-in/"]);
  });

  it("deletes a backup with no job once an upload has had time to create its job", async () => {
    const bucket = memoryBucket({ "pending-uploads/move-in/gone/a.zip": start });
    expect(await sweepMoveInArchives({ db: database.binding, bucket, now: at(MOVE_IN_UPLOAD_GRACE_MS - 1) })).toEqual({ deleted: 0, expired: 0 });
    expect(await sweepMoveInArchives({ db: database.binding, bucket, now: at(MOVE_IN_UPLOAD_GRACE_MS) })).toEqual({ deleted: 1, expired: 0 });
    expect(bucket.objects).toEqual({});
  });

  it("ends a job that stopped moving forward, says why, and deletes its backup", async () => {
    const id = await job("pending-uploads/move-in/chef-1/old.zip");
    const bucket = memoryBucket({ "pending-uploads/move-in/chef-1/old.zip": start });
    expect(await sweepMoveInArchives({ db: database.binding, bucket, now: at(MOVE_IN_ABANDONED_MS - 1) })).toEqual({ deleted: 0, expired: 0 });
    expect(await sweepMoveInArchives({ db: database.binding, bucket, now: at(MOVE_IN_ABANDONED_MS) })).toEqual({ deleted: 1, expired: 1 });
    const progress = await readMoveInProgress(database.binding, { ownerId: "chef-1", jobId: id });
    expect(progress?.job).toMatchObject({ status: "failed", lastError: "expired" });
    expect(progress?.events.at(-1)).toMatchObject({ kind: "job-failed", level: "error", message: expect.stringMatching(/^This move-in went a day/) });
  });

  it("ends a server move-in that went a day without moving forward, and deletes its token", async () => {
    const key = "pending-uploads/move-in/chef-1/server.json";
    await newMoveInJob(database.binding, { ownerId: "chef-1", kind: "mealie-api", archiveKey: key, archiveName: "recipes.example.com", now: start });
    const bucket = memoryBucket({ [key]: start });
    expect(await sweepMoveInArchives({ db: database.binding, bucket, now: at(MOVE_IN_ABANDONED_MS) })).toEqual({ deleted: 1, expired: 1 });
    expect(bucket.objects).toEqual({});
  });

  it("leaves a quiet job alone while a run has just taken it", async () => {
    const id = await job("pending-uploads/move-in/chef-1/back.zip");
    await moveInJobStore(database.binding, () => start).claim(id, at(MOVE_IN_ABANDONED_MS - 1000));
    const bucket = memoryBucket({ "pending-uploads/move-in/chef-1/back.zip": start });
    expect(await sweepMoveInArchives({ db: database.binding, bucket, now: at(MOVE_IN_ABANDONED_MS) })).toEqual({ deleted: 0, expired: 0 });
  });

  it("reads every page of a long listing", async () => {
    const objects = Object.fromEntries(Array.from({ length: 3 }, (_, i) => [`pending-uploads/move-in/gone/${i}.zip`, start]));
    const bucket = memoryBucket(objects);
    const list = bucket.list;
    bucket.list = (options) => list({ ...options, limit: 2 });
    expect(await sweepMoveInArchives({ db: database.binding, bucket, now: at(MOVE_IN_UPLOAD_GRACE_MS) })).toEqual({ deleted: 3, expired: 0 });
  });
});

describe("sweepMoveInUploads", () => {
  it("aborts an upload in parts left unfinished for a day and forgets it, and keeps a newer one", async () => {
    upload("upload_old", start);
    upload("upload_new", at(1));
    const bucket = memoryBucket({});
    expect(await sweepMoveInUploads({ db: database.binding, bucket, now: at(MOVE_IN_UPLOAD_KEPT_MS) })).toEqual({ aborted: 1 });
    expect(bucket.aborted).toEqual(["r2-upload_old"]);
    expect(uploadIds()).toEqual(["upload_new"]);
    expect(database.sqlite.prepare(`SELECT "uploadId" FROM "ImportUploadPart" ORDER BY "uploadId"`).all()).toEqual([{ uploadId: "upload_new" }]);
  });

  it("forgets an upload that became a move-in after a day, without touching storage, and keeps a newer one", async () => {
    upload("upload_done", start, "movein_1");
    upload("upload_done_new", at(1), "movein_2");
    const bucket = memoryBucket({});
    expect(await sweepMoveInUploads({ db: database.binding, bucket, now: at(MOVE_IN_UPLOAD_KEPT_MS) })).toEqual({ aborted: 0 });
    expect(bucket.aborted).toEqual([]);
    expect(uploadIds()).toEqual(["upload_done_new"]);
    expect(database.sqlite.prepare(`SELECT "uploadId" FROM "ImportUploadPart"`).all()).toEqual([{ uploadId: "upload_done_new" }]);
  });

  it("tries again on the next cron when storage won't abort, until storage's own backstop has cleared it", async () => {
    upload("upload_old", start);
    const bucket = memoryBucket({});
    bucket.refuses.add("r2-upload_old");
    expect(await sweepMoveInUploads({ db: database.binding, bucket, now: at(MOVE_IN_UPLOAD_BACKSTOP_MS - 1) })).toEqual({ aborted: 0 });
    expect(uploadIds()).toEqual(["upload_old"]);
    expect(await sweepMoveInUploads({ db: database.binding, bucket, now: at(MOVE_IN_UPLOAD_BACKSTOP_MS) })).toEqual({ aborted: 1 });
    expect(uploadIds()).toEqual([]);
  });
});

describe("runScheduledMoveInSweep", () => {
  const enqueue = vi.fn<Jobs["enqueue"]>(async () => ({ enqueued: true }));
  const jobs: Jobs = { enqueue: enqueue as Jobs["enqueue"] };
  beforeEach(() => void enqueue.mockClear());

  it("queues the mail for each ended move-in whose backup it deletes, only where the Worker has a jobs queue, and sweeps on if it can't", async () => {
    const lines: string[] = [];
    const sweep = async (name: string, env: object) => {
      const key = `pending-uploads/move-in/chef-1/${name}.zip`;
      const id = await job(key);
      const bucket = memoryBucket({ [key]: start });
      expect(await runScheduledMoveInSweep({ DB: database.binding, PHOTOS: bucket, ...env }, at(MOVE_IN_ABANDONED_MS), jobs, (line) => lines.push(line))).toMatchObject({ deleted: 1, expired: 1 });
      return id;
    };

    await sweep("no-queue", {});
    expect(enqueue).not.toHaveBeenCalled();

    const id = await sweep("queue", { JOBS: {} });
    expect(enqueue.mock.calls).toEqual([[expect.objectContaining({ type: "move-in.mail" }), { jobId: id }, { key: `move-in:${id}:mail` }]]);

    // A move-in an earlier sweep ended, before it stopped short of queueing the mail.
    enqueue.mockClear();
    const key = "pending-uploads/move-in/chef-1/half-swept.zip";
    const halfSwept = await job(key);
    await moveInJobStore(database.binding, () => start).updateJob(halfSwept, { status: "failed", lastError: "expired" });
    const half = { DB: database.binding, PHOTOS: memoryBucket({ [key]: start }), JOBS: {} };
    expect(await runScheduledMoveInSweep(half, at(60_000), jobs, (line) => lines.push(line))).toMatchObject({ deleted: 1, expired: 0 });
    expect(enqueue.mock.calls.map(([, payload]) => payload)).toEqual([{ jobId: halfSwept }]);

    enqueue.mockRejectedValueOnce(new Error("the queue is down"));
    await sweep("queue-down", { JOBS: {} });
    expect(lines.filter((line) => line.includes("mail"))).toEqual([JSON.stringify({ event: "move_in_mail_not_queued", message: "the queue is down" })]);
  });

  it("sweeps on the cron and logs what it did", async () => {
    upload("upload_old", start);
    const bucket = memoryBucket({ "pending-uploads/move-in/gone/a.zip": start });
    const lines: string[] = [];
    const report = await runScheduledMoveInSweep({ DB: database.binding, PHOTOS: bucket }, at(MOVE_IN_UPLOAD_KEPT_MS), jobs, (line) => lines.push(line));
    expect(report).toEqual({ deleted: 1, expired: 0, aborted: 1 });
    expect(lines).toEqual([JSON.stringify({ event: "move_in_archive_sweep", deleted: 1, expired: 0, aborted: 1 })]);
  });

  it("still sweeps the backups when the uploads' sweep fails, and logs the failure", async () => {
    database.sqlite.exec(`DROP TABLE "ImportUploadPart"; DROP TABLE "ImportUpload";`);
    const bucket = memoryBucket({ "pending-uploads/move-in/gone/a.zip": start });
    const lines: string[] = [];
    const report = await runScheduledMoveInSweep({ DB: database.binding, PHOTOS: bucket }, at(MOVE_IN_UPLOAD_KEPT_MS), jobs, (line) => lines.push(line));
    expect(report).toEqual({ deleted: 1, expired: 0, aborted: 0 });
    expect(JSON.parse(lines[0])).toEqual({ event: "move_in_upload_sweep_failed", message: expect.stringContaining("ImportUpload") });
    expect(lines[1]).toBe(JSON.stringify({ event: "move_in_archive_sweep", deleted: 1, expired: 0, aborted: 0 }));
  });

  it("logs a failure that isn't an Error as it came", async () => {
    const lines: string[] = [];
    const db = { prepare: () => { throw "D1 said no"; }, batch: () => Promise.reject("D1 said no") } as never;
    // With no backups in storage the backups' sweep never reads the database.
    expect(await runScheduledMoveInSweep({ DB: db, PHOTOS: memoryBucket({}) }, start, jobs, (line) => lines.push(line))).toEqual({ deleted: 0, expired: 0, aborted: 0 });
    expect(lines[0]).toBe(JSON.stringify({ event: "move_in_upload_sweep_failed", message: "D1 said no" }));
  });

  it("does nothing where the Worker has no database or bucket", async () => {
    expect(await runScheduledMoveInSweep({}, start, jobs)).toBeNull();
  });
});
