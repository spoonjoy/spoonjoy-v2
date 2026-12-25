// The Move in page's upload of a backup straight to storage, in parts (app/routes/move-in.uploads*.ts):
// it begins the upload, sends the parts that haven't arrived a few at a time, trying each again after
// a dropped connection, and finishes it, which starts the move-in. The upload's id is kept for the
// file in this browser, so choosing the same file after a reload carries on from the parts that
// arrived; the server finds the same upload by the file's name, size and head too.

/** Parts in flight at once: enough to keep a phone's connection busy, few enough that a drop loses little. */
export const UPLOAD_CONCURRENCY = 3;
/** Tries per request: the first, then four more after 1, 2, 4 and 8 seconds. */
export const UPLOAD_ATTEMPTS = 5;
/**
 * How long one request may take before it counts as dropped: a stalled phone connection often never fails, it just
 * stops. Two minutes lets a 10 MiB part through at about 85 KB/s, and the finish read the backup's index.
 */
export const UPLOAD_REQUEST_MS = 120_000;
/** Tries at aborting a stopped upload, each given ABORT_REQUEST_MS: a stop shouldn't keep the page waiting long. */
export const ABORT_ATTEMPTS = 3;
export const ABORT_REQUEST_MS = 15_000;
const STORAGE_PREFIX = "spoonjoy:move-in-upload:";
/** Kept for a file in place of an upload id when its stopped upload may still be on the server: its next upload starts fresh. The id follows it. */
const STOPPED_MARK = "stopped:";

/**
 * `stopped` when the cook stopped the upload: the page goes back to the empty form, and the same file starts over.
 * `unanswered` when a request got no answer: the finish, now or on an earlier press, may have started the move-in, which
 * the same file then opens.
 */
export type UploadOutcome = { ok: true; jobId: string } | { ok: false; error: string; stopped?: true; unanswered?: true };

export const UPLOAD_STOPPED_MESSAGE = "Nothing sent so far will be used. Choose a backup to start again.";

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
type KeyValueStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export interface UploadOptions {
  app: string;
  /** Called with the bytes that have arrived and the file's size, each time a part arrives. */
  onProgress?: (sent: number, total: number) => void;
  /** Called once every part has arrived, while the backup is checked. */
  onChecking?: () => void;
  fetch?: Fetch;
  /** Where the upload's id is kept for the file; null keeps it nowhere. */
  storage?: KeyValueStore | null;
  sleep?: (ms: number) => Promise<void>;
  concurrency?: number;
  attempts?: number;
  /** How long one request may take; UPLOAD_REQUEST_MS unless a test shortens it. */
  requestMs?: number;
  /**
   * Stops the upload: parts in flight are cut off and the upload is aborted on the server. Where the abort doesn't
   * arrive, the same file's next upload asks the server to discard it. Once every part has arrived and the backup is
   * being checked, a stop no longer applies.
   */
  signal?: AbortSignal;
}

/** A size as the page shows it: "84 MB", or "1.2 GB" from a thousand megabytes on, rounded down so it never overstates. */
export function formatBytes(bytes: number): string {
  if (bytes < 1e9) return `${Math.floor(bytes / 1e6)} MB`;
  return `${(Math.floor(bytes / 1e8) / 10).toFixed(1)} GB`;
}

/** The bytes at the start of a file whose digest tells it from another: 1 MiB, read in a moment even on a phone. */
export const FILE_HEAD_BYTES = 1024 * 1024;

/** The SHA-256 of the file's first MiB, in lowercase hex. */
export async function fileHead(file: File): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.slice(0, FILE_HEAD_BYTES).arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * What tells one file from another across a reload: its name, size and head. Not its last change, which iOS's file
 * picker may report differently each time the same file is chosen (inference: unverified on a device).
 */
export function fileFingerprint(file: File, head: string): string {
  return JSON.stringify([file.name, file.size, head]);
}

function browserStorage(): KeyValueStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The store, read and written so that a browser that refuses storage still uploads. */
function remembering(store: KeyValueStore | null, fingerprint: string) {
  const key = `${STORAGE_PREFIX}${fingerprint}`;
  const quietly = <T>(act: () => T): T | null => {
    try {
      return store ? act() : null;
    } catch {
      return null;
    }
  };
  return {
    read: () => quietly(() => store!.getItem(key)),
    keep: (uploadId: string) => void quietly(() => store!.setItem(key, uploadId)),
    forget: () => void quietly(() => store!.removeItem(key)),
  };
}

/** The connection dropped, or the server kept failing, after every try. */
class Dropped extends Error {}
/** The upload is no longer on the server. `finishing` says whether every part had arrived. */
class Gone extends Error {
  constructor(readonly finishing: boolean) {
    super("upload-gone");
  }
}
/** The server turned a step away, with its message for the cook. */
class Refused extends Error {}
/** The cook stopped the upload. */
class Stopped extends Error {}

const retriable = (status: number) => status === 408 || status === 429 || status >= 500;

interface Plan {
  uploadId: string;
  partSize: number;
  partCount: number;
  done: number[];
}

/** Uploads `file` and starts its move-in, resuming an unfinished upload of the same file. */
export async function uploadBackup(file: File, options: UploadOptions): Promise<UploadOutcome> {
  const fetcher: Fetch = options.fetch ?? ((url, init) => fetch(url, init));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const attempts = options.attempts ?? UPLOAD_ATTEMPTS;
  const concurrency = options.concurrency ?? UPLOAD_CONCURRENCY;
  const requestMs = options.requestMs ?? UPLOAD_REQUEST_MS;
  const head = await fileHead(file).catch(() => null);
  if (head === null) return { ok: false, error: "The browser refused to read the backup file, which happens when it was moved or changed after you chose it. Choose it again, then press Move in." };
  const kept = remembering(options.storage === undefined ? browserStorage() : options.storage, fileFingerprint(file, head));
  /** The parts that have arrived, by number, with their sizes: what the page says has been sent. */
  const arrived = new Map<number, number>();
  const sent = () => [...arrived.values()].reduce((total, size) => total + size, 0);
  let finishing = false;
  /** The upload the server began, so a stop can abort it. */
  let begunId: string | null = null;
  const stop = options.signal;
  const stopping = () => Boolean(stop?.aborted) && !finishing;
  const halt = () => {
    if (stopping()) throw new Stopped();
  };
  /** Waits, unless the cook stops the upload first. */
  const wait = (ms: number) =>
    new Promise<void>((resolve) => {
      const early = () => {
        if (!finishing) resolve();
      };
      stop?.addEventListener("abort", early, { once: true });
      void sleep(ms).then(() => {
        stop?.removeEventListener("abort", early);
        resolve();
      });
      // A stop that came while the pause was being set up.
      if (stop?.aborted) early();
    });
  /**
   * A part is cut off by a stop as well as by its time running out. Begin and finish are left to answer, so a stop
   * never loses the id of an upload the server began. Where the browser can't join signals, a part in flight runs
   * out and the stop takes effect after it.
   */
  const partSignal = (timeout: AbortSignal) => (stop && typeof AbortSignal.any === "function" ? AbortSignal.any([timeout, stop]) : timeout);

  /** Sends a request, trying again after a dropped connection or a server error, and reads its JSON answer. */
  async function send(url: string, init: RequestInit): Promise<{ status: number; body: Record<string, unknown> }> {
    for (let attempt = 1; ; attempt++) {
      halt();
      const timeout = AbortSignal.timeout(requestMs);
      const signal = init.method === "PUT" ? partSignal(timeout) : timeout;
      const response = await fetcher(url, { credentials: "same-origin", signal, ...init }).catch(() => null);
      if (init.method === "PUT") halt();
      if (response && !retriable(response.status)) {
        const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        if (response.status === 404 && body.code === "upload-gone") throw new Gone(finishing);
        if (!response.ok && response.status !== 409) throw new Refused(typeof body.error === "string" ? body.error : `Spoonjoy's server answered ${response.status} without saying why, so the backup wasn't sent. Reload the page and press Move in again.`);
        return { status: response.status, body };
      }
      if (attempt >= attempts) throw new Dropped();
      await wait(1000 * 2 ** (attempt - 1));
    }
  }

  const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  async function sendParts(plan: Plan, parts: number[]) {
    const queue = [...parts];
    let failure: unknown = null;
    const worker = async () => {
      while (queue.length && !failure) {
        const n = queue.shift() as number;
        const blob = file.slice((n - 1) * plan.partSize, Math.min(n * plan.partSize, file.size));
        try {
          await send(`/move-in/uploads/${encodeURIComponent(plan.uploadId)}/parts/${n}`, { method: "PUT", body: blob });
        } catch (error) {
          failure ??= error;
          return;
        }
        arrived.set(n, blob.size);
        options.onProgress?.(sent(), file.size);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, parts.length) }, worker));
    if (failure) throw failure;
  }

  /** Aborts the stopped upload on the server, a few times if need be; "finished" when it had become a move-in. */
  async function abort(uploadId: string): Promise<"gone" | "finished" | "unsure"> {
    for (let attempt = 1; attempt <= ABORT_ATTEMPTS; attempt++) {
      const response = await fetcher(`/move-in/uploads/${encodeURIComponent(uploadId)}`, {
        method: "DELETE",
        credentials: "same-origin",
        signal: AbortSignal.timeout(ABORT_REQUEST_MS),
      }).catch(() => null);
      if (response && (response.ok || response.status === 404)) return "gone";
      if (response && !retriable(response.status)) return response.status === 409 ? "finished" : "unsure";
      if (attempt < ABORT_ATTEMPTS) await sleep(1000 * 2 ** (attempt - 1));
    }
    return "unsure";
  }

  let begins = 0;
  async function once(resume: string | null, fresh = false): Promise<string> {
    halt();
    begins++;
    begunId = null;
    const begun = await send("/move-in/uploads", json({ app: options.app, name: file.name, size: file.size, head, resume, ...(fresh ? { fresh } : {}) }));
    const plan = begun.body as unknown as Plan;
    begunId = plan.uploadId;
    kept.keep(plan.uploadId);
    halt();
    arrived.clear();
    for (const n of plan.done) arrived.set(n, Math.min(plan.partSize, file.size - (n - 1) * plan.partSize));
    options.onProgress?.(sent(), file.size);
    await sendParts(plan, Array.from({ length: plan.partCount }, (_, i) => i + 1).filter((n) => !arrived.has(n)));
    halt();
    options.onChecking?.();
    finishing = true;
    for (;;) {
      const finished = await send(`/move-in/uploads/${encodeURIComponent(plan.uploadId)}`, json({ app: options.app }));
      if (finished.status !== 409) return String(finished.body.jobId);
      // Parts the server lost track of: send them again, then finish again.
      if (finished.body.code !== "missing-parts") throw new Refused(String(finished.body.error));
      finishing = false;
      for (const n of finished.body.missing as number[]) arrived.delete(n);
      await sendParts(plan, finished.body.missing as number[]);
      finishing = true;
    }
  }

  const stored = kept.read();
  const wasStopped = Boolean(stored?.startsWith(STOPPED_MARK));
  // Sent even after a stop: that upload may have become a move-in on a press whose answer was lost.
  const keptId = (wasStopped ? stored!.slice(STOPPED_MARK.length) : stored) || null;
  const mayBeMoving: UploadOutcome = { ok: false, unanswered: true, error: "Every part arrived, so your kitchen may already be moving in. Press Move in again with the same file to see." };
  try {
    let jobId: string;
    try {
      jobId = await once(keptId, wasStopped);
    } catch (error) {
      // Gone before every part arrived: the upload was swept or stopped, so send it afresh. Gone at the finish may be a
      // backup the server turned away whose answer was lost, so that one isn't sent again unasked.
      if (!(error instanceof Gone) || error.finishing) throw error;
      kept.forget();
      jobId = await once(null);
    }
    kept.forget();
    return { ok: true, jobId };
  } catch (error) {
    if (stopping()) {
      // Abort it on the server too, so choosing the same file again starts afresh rather than carrying on. Where that
      // isn't certain (the abort didn't arrive, or a begin was sent whose answer never came), the file is marked so
      // its next upload asks the server to discard what it has. Stopped before any begin was sent, there is nothing new
      // to abort, and what the file had kept stays.
      // An upload that became a move-in on an earlier press, whose answer was lost, can't be stopped, and says so.
      const known = begunId ?? (begins ? keptId : null);
      const aborted = known && (await abort(known));
      if (aborted === "finished") return mayBeMoving;
      if (begunId && aborted === "gone") kept.forget();
      else if (begins > 0) kept.keep(`${STOPPED_MARK}${known ?? ""}`);
      if (aborted === "unsure" && known === keptId) {
        return { ok: false, unanswered: true, error: "The stop didn't reach Spoonjoy, so a backup that had all arrived before may already be moving in. Press Move in again with the same file to see." };
      }
      return { ok: false, error: UPLOAD_STOPPED_MESSAGE, stopped: true };
    }
    if (error instanceof Dropped && finishing) return mayBeMoving;
    if (error instanceof Dropped) {
      return {
        ok: false,
        unanswered: true,
        error: `The connection dropped after ${formatBytes(sent())} of ${formatBytes(file.size)} was sent. Press Move in again with the same file to carry on from there.`,
      };
    }
    // What the file has kept stays when the server only refused this try, as when the sign-in ran out: the upload may be
    // a move-in already. Where the server deleted a refused backup too, its next begin starts afresh.
    if (error instanceof Refused) return { ok: false, error: error.message };
    kept.forget();
    return { ok: false, error: "That upload isn't on the server any more. Press Move in to send the backup again from the start." };
  }
}
