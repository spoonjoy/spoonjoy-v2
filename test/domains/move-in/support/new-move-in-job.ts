import { createMoveInJob } from "~/domains/move-in/adapters/storage/job-store.server";

/** Creates a move-in job of its own, as a press of Move in on a newly opened form does, and returns its id. */
export async function newMoveInJob(db: Parameters<typeof createMoveInJob>[0], job: Omit<Parameters<typeof createMoveInJob>[1], "id">): Promise<string> {
  const id = `movein_${crypto.randomUUID()}`;
  await createMoveInJob(db, { id, ...job });
  return id;
}
