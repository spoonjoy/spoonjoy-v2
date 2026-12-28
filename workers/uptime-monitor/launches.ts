/**
 * The launch watch: hears from the app Worker when a released Apple app opens, or can't, and opens one GitHub issue for
 * each build that can't.
 *
 * Anyone can send the reports it hears, so it believes one only about a build that spoonjoy-apple's TestFlight workflow
 * recorded sending to Apple (a deployment in its `testflight-builds` environment), and opens at most one issue a build.
 */
import { GitHub, canSignIn, type GitHubSignIn } from "./github";

export interface LaunchWatchEnv extends GitHubSignIn {
  /** owner/repo that receives alert issues. */
  GITHUB_REPOSITORY: string;
  /** The Apple apps' owner/repo, whose deployments say which builds were released. */
  APP_REPOSITORY: string;
  STATE: {
    get(key: string): Promise<string | null>;
    put(key: string, value: string): Promise<void>;
  };
}

type Platform = "ios" | "macos";
type Release = { platform: Platform; build: string; sent: string };
type Trouble = { at: string; version: string };
export type Launches = { opened?: string; trouble?: Trouble; issue?: number; testIssue?: number };
type Deps = { fetchImpl?: typeof fetch; now?: () => number; log?: (...args: unknown[]) => void };

export const RELEASES_KEY = "released-builds";
/** A build nobody has heard of makes the list be read again, at most this often. */
export const RELEASES_FRESH_MS = 60_000;

const NAMES: Record<Platform, string> = { ios: "iPhone and iPad", macos: "Mac" };
const launchKey = ({ platform, build }: { platform: Platform; build: string }) => `app-launches:${platform}:${build}`;

async function readJson<T>(env: LaunchWatchEnv, key: string): Promise<T | null> {
  const raw = await env.STATE.get(key);
  return raw ? (JSON.parse(raw) as T) : null;
}

/** The builds sent to Apple, newest first. */
async function releases(env: LaunchWatchEnv, { fetchImpl = fetch, now = Date.now }: Deps, missing: (known: Release[]) => boolean) {
  const kept = await readJson<{ at: number; builds: Release[] }>(env, RELEASES_KEY);
  if (kept && (now() - kept.at < RELEASES_FRESH_MS || !missing(kept.builds))) return kept.builds;
  if (!env.GITHUB_TOKEN) return kept?.builds ?? [];
  // The app is installed on GITHUB_REPOSITORY only, so the token reads this one.
  const deployments = await new GitHub(env.APP_REPOSITORY, { GITHUB_TOKEN: env.GITHUB_TOKEN }, fetchImpl).request<
    Array<{ created_at: string; payload: { build?: number; platform?: string } }>
  >("GET", "/deployments?environment=testflight-builds&per_page=100");
  const builds = (deployments ?? []).map(({ created_at: sent, payload }): Release => ({
    platform: payload.platform === "mac" ? "macos" : "ios",
    build: String(payload.build),
    sent,
  }));
  await env.STATE.put(RELEASES_KEY, JSON.stringify({ at: now(), builds }));
  return builds;
}

/** Opens the issue and remembers its number. A test's trouble is never kept: `openMissedIssues` would take it for a real one. */
async function openIssue(env: LaunchWatchEnv, build: { platform: Platform; build: string }, launches: Launches, trouble: Trouble, test: boolean, fetchImpl: typeof fetch) {
  if (!canSignIn(env)) return;
  const name = `Spoonjoy ${trouble.version} (${build.build}) for ${NAMES[build.platform]}`;
  const issue = await new GitHub(env.GITHUB_REPOSITORY, env, fetchImpl).request("POST", "/issues", {
    title: `${test ? "Test: " : ""}${name} can't open on some devices`,
    body: [
      ...(test ? ["This is a test of the alert. The report was made up, and nothing is wrong with the app.", ""] : []),
      `${name} crashed several times in a row before it finished opening, on at least one device. It then opened in its safe mode, which sent this report at ${trouble.at}.`,
      "",
      `Has this build opened anywhere? ${launches.opened ? "Yes." : "Not yet, as far as we've heard."}`,
      "",
      `Next: read the crash in App Store Connect or Xcode's Organizer. Which commit the build came from is in [${env.APP_REPOSITORY}'s deployments](https://github.com/${env.APP_REPOSITORY}/deployments/testflight-builds). A fix is a new build.`,
      "",
      "`workers/uptime-monitor/launches.ts` opened this. It opens one issue for each build, so closing it is enough.",
    ].join("\n"),
  });
  await env.STATE.put(launchKey(build), JSON.stringify({ ...launches, [test ? "testIssue" : "issue"]: Number(issue?.number) }));
}

/** One start of the app, as the app Worker passes it on (`AppLaunch`). */
export async function recordLaunch(env: LaunchWatchEnv, report: unknown, deps: Deps = {}) {
  const { fetchImpl = fetch, now = Date.now } = deps;
  const { outcome, platform, version, build, test } = (report ?? {}) as Record<string, unknown>;
  if (platform !== "ios" && platform !== "macos") return "ignored";
  if (typeof build !== "string" || !/^\d{1,9}$/.test(build)) return "ignored";
  if (typeof version !== "string" || !/^\d[\d.]{0,19}$/.test(version)) return "ignored";
  const which = { platform, build } as const;
  const launches = (await readJson<Launches>(env, launchKey(which))) ?? {};
  if (outcome === "opened" ? launches.opened : test ? launches.testIssue : launches.issue) return "known";
  const known = (builds: Release[]) => builds.some((release) => release.platform === platform && release.build === build);
  const builds = await releases(env, deps, (kept) => !known(kept));
  if (!known(builds)) return "ignored";

  const at = new Date(now()).toISOString();
  if (outcome === "opened") {
    await env.STATE.put(launchKey(which), JSON.stringify({ ...launches, opened: at }));
    return "opened";
  }
  if (outcome !== "crash_loop") return "ignored";
  if (test) {
    // The newest build only, so that nobody can fill the issues with tests.
    if (builds.find((release) => release.platform === platform)?.build !== build) return "ignored";
    await openIssue(env, which, launches, { at, version }, true, fetchImpl);
    return "trouble";
  }
  // Kept first: if GitHub can't take the issue now, `openMissedIssues` tries again.
  launches.trouble = { at, version };
  await env.STATE.put(launchKey(which), JSON.stringify(launches));
  await openIssue(env, which, launches, launches.trouble, false, fetchImpl);
  return "trouble";
}

/** Twice an hour: the issues GitHub didn't take when the report came. A build with trouble is on the kept list already, so GitHub isn't asked for a newer one. */
export async function openMissedIssues(env: LaunchWatchEnv, deps: Deps = {}) {
  const builds = await releases(env, deps, () => false);
  for (const release of builds) {
    const launches = await readJson<Launches>(env, launchKey(release));
    if (launches?.trouble && !launches.issue) await openIssue(env, release, launches, launches.trouble, false, deps.fetchImpl ?? fetch);
  }
}

/** What is known of each build. "Not opened yet" is said out loud: no news isn't good news. */
export async function launchesPage(env: LaunchWatchEnv, deps: Deps = {}) {
  const builds = await releases(env, deps, () => true);
  const lines: string[] = [];
  for (const platform of ["ios", "macos"] as const) {
    lines.push(`Spoonjoy for ${NAMES[platform]}`);
    for (const release of builds.filter((one) => one.platform === platform)) {
      const launches = (await readJson<Launches>(env, launchKey(release))) ?? {};
      const issue = launches.issue ? `: https://github.com/${env.GITHUB_REPOSITORY}/issues/${launches.issue}` : "";
      lines.push(
        `  build ${release.build}, sent ${release.sent}: ${launches.opened ? "has opened" : "not opened yet"}${launches.trouble ? `, can't open on some devices${issue}` : ""}`,
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}
