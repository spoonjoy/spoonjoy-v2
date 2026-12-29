// What the Worker asks of the server around it, through the SELF_HOST service binding
// (self-host/config.mjs): the backups the admin sees on Server settings. Only the Worker can call
// it; nothing outside the container reaches it.
//
//   POST /mail                    send one account email through the owner's SMTP server (self-host/mail.mjs)
//   GET  /backups                 the schedule, the number kept and the backups, newest first
//   POST /backups[?key=<press>]   back up now; the same press sent again answers with the backup it made
//   GET  /backups/<name>          the backup file, to download
//   POST /backups/<name>/restore  replace the kitchen with that backup's
//
// One backup or restore runs at a time (`oneAtATime`, which the scheduled backups share); another
// asked for meanwhile gets a 409.
import { createReadStream, existsSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { isBackupName, listBackups } from "./backup.mjs";

export class BusyError extends Error {
  constructor() {
    super("A backup or restore is already running. Try again when it's done.");
  }
}

/** Runs one piece of work at a time, refusing another with a BusyError while one runs. */
export function oneAtATime() {
  let busy = false;
  return async (work) => {
    if (busy) throw new BusyError();
    busy = true;
    try {
      return await work();
    } finally {
      busy = false;
    }
  };
}

/** How long a press's backup, once made, answers the same press sent again. */
const PRESS_REMEMBERED_MS = 5 * 60_000;

/**
 * The binding's handler. `settings` are backupSettings'; `backUp(kind)` and `restore(file)` do the
 * work and resolve to what they did, one at a time through `exclusive` (`oneAtATime`). `sendMail`
 * is smtpMailer's, or null when the server has no SMTP settings. `Response` is Miniflare's, which
 * the binding must answer with.
 */
export function hostApi({ settings, backUp, restore, exclusive, sendMail = null, Response }) {
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const run = (work) => answer(() => exclusive(work));
  const answer = async (made) => {
    try {
      return json(await made());
    } catch (error) {
      if (error instanceof BusyError) return json({ error: error.message }, 409);
      return json({ error: error instanceof Error ? error.message : String(error) }, 500);
    }
  };

  // Each keyed backup, still running or made in the last few minutes, for a press sent again because its answer was
  // lost. Such a press made after the backup was done is told when that was; hours later it makes a new backup.
  const keyed = new Map();
  const backUpOnce = async (key) => {
    for (const [each, { doneAt }] of keyed) if (doneAt && Date.now() - doneAt > PRESS_REMEMBERED_MS) keyed.delete(each);
    const earlier = keyed.get(key);
    if (earlier) {
      const { doneAt } = earlier;
      const backup = await earlier.made;
      return doneAt ? { ...backup, madeAt: new Date(doneAt).toISOString() } : backup;
    }
    const press = { made: exclusive(() => backUp("manual")), doneAt: 0 };
    if (key) {
      keyed.set(key, press);
      // One that failed or was turned away made nothing, so the same press tries again.
      press.made.then(() => { press.doneAt = Date.now(); }, () => keyed.delete(key));
    }
    return press.made;
  };

  return async (request) => {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === "/mail" && request.method === "POST") {
      if (!sendMail) return json({ error: "This server has no SMTP settings." }, 404);
      try {
        await sendMail(await request.json());
        return json({ sent: true });
      } catch (error) {
        // Only the SMTP error's code goes back: the server's words can quote the address.
        return json({ error: error?.code ?? error?.name ?? "Error" }, 502);
      }
    }
    if (pathname === "/backups") {
      if (request.method === "GET") return json({ schedule: settings.schedule, keep: settings.keep, backups: listBackups(settings.dir) });
      if (request.method === "POST") return answer(() => backUpOnce(searchParams.get("key")));
    }
    const match = /^\/backups\/([^/]+)(\/restore)?$/.exec(pathname);
    const name = match ? decodeURIComponent(match[1]) : "";
    const file = path.join(settings.dir, name);
    if (!match || !isBackupName(name) || !existsSync(file)) return json({ error: "There's no such backup." }, 404);
    if (match[2] && request.method === "POST") return run(() => restore(file));
    if (!match[2] && request.method === "GET") {
      return new Response(Readable.toWeb(createReadStream(file)), {
        headers: { "Content-Type": "application/gzip", "Content-Disposition": `attachment; filename="${name}"` },
      });
    }
    return json({ error: "There's no such backup." }, 404);
  };
}
