/**
 * The hourly checks: starts each workflow in WORKFLOW_CRONS on its cron, keeps what GitHub answered, and starts it from
 * the every-minute run when its own cron didn't. `/checks` shows the answers, because few people can read this Worker's
 * log. hourly-checks-alarm.yml, on GitHub's side, opens an issue when a check still isn't being started.
 */
import { GitHub, type GitHubSignIn } from "./github";

/** Half an hour apart, because the audit waits for a running canary to finish. */
export const WORKFLOW_CRONS: Record<string, string> = {
  "23 * * * *": "mcp-oauth-canary.yml",
  "53 * * * *": "mcp-oauth-d1-audit.yml",
};

export interface ChecksEnv extends GitHubSignIn {
  /** owner/repo whose workflows are started. */
  GITHUB_REPOSITORY: string;
  STATE: {
    get(key: string): Promise<string | null>;
    put(key: string, value: string): Promise<void>;
  };
}

type Starts = { started?: string; by?: "cron" | "retry"; as?: string; refused?: { at: string; why: string } };
type Deps = { fetchImpl?: typeof fetch; now?: () => number; log?: (...args: unknown[]) => void };

const HOUR_MS = 60 * 60_000;
/** KV can answer with a value up to a minute old, so a retry never comes sooner after the last try than that. */
const RETRY_EVERY_MS = 5 * 60_000;

const startsKey = (workflow: string) => `check-starts:${workflow}`;

async function readStarts(env: ChecksEnv, workflow: string): Promise<Starts> {
  return JSON.parse((await env.STATE.get(startsKey(workflow))) ?? "{}") as Starts;
}

export async function startCheck(env: ChecksEnv, workflow: string, { fetchImpl = fetch, now = Date.now, log = console.log }: Deps = {}, by: "cron" | "retry" = "cron") {
  const starts = await readStarts(env, workflow);
  const at = new Date(now()).toISOString();
  try {
    const github = new GitHub(env.GITHUB_REPOSITORY, env, fetchImpl);
    await github.request("POST", `/actions/workflows/${workflow}/dispatches`, { ref: "main", inputs: { started_by: "uptime-monitor" } });
    Object.assign(starts, { started: at, by, as: github.signedInAs });
    log(JSON.stringify({ event: "workflow-dispatched", workflow, by }));
  } catch (error) {
    starts.refused = { at, why: error instanceof Error ? error.message : String(error) };
    log(JSON.stringify({ event: "workflow-dispatch-failed", workflow, by, error: starts.refused.why }));
  }
  await env.STATE.put(startsKey(workflow), JSON.stringify(starts));
}

/** Every five minutes: starts each check whose last hourly start didn't happen, whether GitHub refused it or its cron never ran. */
export async function startMissedChecks(env: ChecksEnv, minute: number, deps: Deps = {}) {
  if (Math.floor(minute / 60_000) % (RETRY_EVERY_MS / 60_000) !== 0) return;
  for (const [cron, workflow] of Object.entries(WORKFLOW_CRONS)) {
    const offset = Number.parseInt(cron, 10) * 60_000;
    const due = Math.floor((minute - offset) / HOUR_MS) * HOUR_MS + offset;
    const { started } = await readStarts(env, workflow);
    if (!started || Date.parse(started) < due) await startCheck(env, workflow, deps, "retry");
  }
}

export async function checksPage(env: ChecksEnv) {
  const lines: string[] = [];
  for (const [cron, workflow] of Object.entries(WORKFLOW_CRONS)) {
    const { started, by, as, refused } = await readStarts(env, workflow);
    lines.push(
      `${workflow}, due hourly at :${cron.split(" ")[0]}`,
      `  last started: ${started ? `${started}${by === "retry" ? ", on a retry" : ""}` : "not yet"}`,
      ...(as ? [`  signed in to GitHub as: ${as}`] : []),
      `  last failure: ${refused ? `${refused.at}, ${refused.why}` : "none kept"}`,
      "",
    );
  }
  return lines.join("\n");
}
