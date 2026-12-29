import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { useLocation, useRouteLoaderData } from "react-router";

/**
 * Something Spoonjoy shows once, such as a new link. `label` names it to the person, `id` is what its page's data lists
 * it by while it works, and `account` is whose it is.
 */
export type OneTimeValue = { id: string; label: string; value: string; account?: string };
type Kept = OneTimeValue & { path: string; answer: object; sent: number; madeAt: number };
/**
 * A save that ends one value of the page at `path`, or all of them when it has no `id`. `answeredAt` is Infinity until its
 * answer comes. It outlasts the page, since a value asked for before it can arrive after the person left and came back.
 */
type Revoke = { path: string; id?: string; answeredAt: number };

let kept: Kept | null = null;
let revokes: Revoke[] = [];
/** The path of the page on screen that can show a kept value: the one that made it, or its error page. */
let shownPath: string | null = null;
/** The account the server last answered this tab as, and when. */
let account: { id: string | null; at: number } = { id: null, at: 0 };
/** Answers that were kept once, so a page doesn't show one again after its value is gone. */
const keptBefore = new WeakSet<object>();
/** Counts saves, answers and page loads, to tell which came first. */
let clock = 0;
const loadBegan = new WeakMap<object, number>();
const answeredAt = new WeakMap<object, number>();
/** When the last save ended: saved, refused, or without an answer. */
let lastSaveEnded = 0;

export const oneTimeClock = () => ++clock;

const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Notes that a save ended, with its answer if it got one, so a page can tell it from older data and older answers. */
export function noteAnswer(answer?: unknown): void {
  lastSaveEnded = oneTimeClock();
  if (Object(answer) === answer) answeredAt.set(answer as object, lastSaveEnded);
  tell();
}

/** A save's answer until another save on the page ends, however that ends, so a page never says two saves' outcomes at once. */
export function useLatestAnswer<T>(answer: T): T | undefined {
  // An answer that was lost (`null`) says nothing about any save, but a form may need to know of it.
  const last = useSyncExternalStore(subscribe, () => lastSaveEnded, () => 0);
  // The page opened with this one (without JavaScript), so nothing noted it.
  if (Object(answer) === answer && !answeredAt.has(answer as object)) answeredAt.set(answer as object, last);
  return answer !== null && (answeredAt.get(answer as object) ?? 0) < last ? undefined : answer;
}

/** Whether `page` was asked for before the save behind `answer` was answered, so it may not show that save. */
export const isOlderPage = (page: object, answer: unknown) => (loadBegan.get(page) ?? Infinity) < (answeredAt.get(answer as object) ?? 0);

function set(next: Kept | null) {
  kept = next;
  tell();
}

const revokesOf = (value: Kept) => revokes.filter(({ path, id, answeredAt }) => path === value.path && (id === undefined ? value.sent < answeredAt : id === value.id));

/** Notes whose account the server answered as at `at`. A value never outlasts a change of account, made in another tab too. */
export function hearAccount(id: string | null, at = oneTimeClock()): void {
  if (at < account.at) return;
  account = { id, at };
  if (kept?.account) set(kept.account === id ? { ...kept } : null);
}

export const ACCOUNT_CHECK_MS = 2_000;

let savesUnderWay = 0;
/** When the last save got its answer, or lost it. */
let lastSaveSettled = 0;
/** When the server last said nobody is signed in, though a save may have been why. */
let doubtedAt = 0;

/** Whether a value may be on screen: no save may have ended it, and the tab is surely still its account's. */
const mayShow = (value: Kept) => revokesOf(value).length === 0 && !(value.account && doubtedAt > account.at);

/** Sends a save, noting that it is under way: it can give the tab a new session, and the old one is refused from then on. */
export async function notingSave<T>(send: () => Promise<T>): Promise<T> {
  savesUnderWay += 1;
  try {
    return await send();
  } finally {
    savesUnderWay -= 1;
    lastSaveSettled = oneTimeClock();
  }
}

/**
 * Asks the server whose account this tab is, while a value is kept or, with `anyway`, about to be: most answers don't
 * say, and another tab can have signed out or in as somebody else. No answer, or not soon, says nothing about the
 * account, so the value stays.
 *
 * A save under way can be why the tab looks signed out: a password change replaces its session. The value is then off the
 * screen until the server names its account again, and each save asks once it has settled.
 */
export async function checkAccount(anyway = false): Promise<void> {
  if (!anyway && !kept?.account) return;
  const asked = oneTimeClock();
  try {
    const me = await fetch("/api/v1/me", { signal: AbortSignal.timeout(ACCOUNT_CHECK_MS) });
    if (me.status === 401) {
      if (savesUnderWay === 0 && lastSaveSettled < asked) return hearAccount(null, asked);
      if (asked < account.at) return;
      doubtedAt = Math.max(doubtedAt, asked);
      set(kept && { ...kept });
      if (savesUnderWay === 0) await checkAccount(anyway);
    } else if (me.ok) hearAccount(((await me.json()) as { data: { id: string } }).data.id, asked);
  } catch {
    // Offline, too slow, or the server is down.
  }
}

const heardRoots = new WeakSet<object>();
/** When the app's own data was last asked for again, until it is drawn. */
let rootAsked: number | null = null;

/** Notes that the app's own data is being asked for again. */
export function noteRootAsked(): void {
  rootAsked = oneTimeClock();
}

/** For the app and its error page: notes whose account each load of the root was. */
export function useAccountInTab(): void {
  const root = useRouteLoaderData<{ userId: string | null } | undefined>("root");
  // Before the browser paints, so another account never sees the value.
  useLayoutEffect(() => {
    if (!root || heardRoots.has(root)) return;
    heardRoots.add(root);
    hearAccount(root.userId, rootAsked ?? undefined);
    rootAsked = null;
  }, [root]);
}

/**
 * Keeps what an answer brought that the person can't get again, while they stay on the page that made it. `sent` is when
 * its save was sent (`oneTimeClock`). It lives here rather than in the page, so another save that replaces the page with
 * the error page, or stops a reload, doesn't take it away. It is only in this tab's memory, and goes when they leave.
 */
export function keepOneTimeValue(path: string, answer: object, value: OneTimeValue, sent: number): void {
  keptBefore.add(answer);
  if (path !== shownPath) return;
  if (value.account) {
    // Somebody else signed in while the answer was on its way.
    if (account.id !== value.account && account.at > sent) return;
    hearAccount(value.account, sent);
  }
  set({ ...value, path, answer, sent, madeAt: oneTimeClock() });
}

/**
 * Takes a value of the page at `path` off the screen from the press of a save that may end it: the one named `id`, or
 * whichever there is. Call what it returns once the save ended. The value comes back at once only when the save surely
 * changed nothing, and is gone for good when it surely `ended` what there was at the press. Otherwise only a page load that
 * began after the save's answer, at `at`, and still lists it brings it back.
 */
export function revokeOneTimeValue(path: string, id?: string): (changedNothing: boolean, at: number, ended?: boolean) => void {
  const pressed = oneTimeClock();
  const revoke: Revoke = { path, id, answeredAt: Infinity };
  revokes.push(revoke);
  set(kept && { ...kept });
  return (changedNothing, at, ended = false) => {
    if (changedNothing) revokes = revokes.filter((other) => other !== revoke);
    revoke.answeredAt = at;
    // One that came after the press may have been made after the save, and still work.
    const gone = ended && kept !== null && kept.madeAt < pressed && revokesOf(kept).includes(revoke);
    set(gone ? null : kept && { ...kept });
  };
}

/** Takes the value off the screen for good, as when the person closes the sheet it was in. */
export function forgetOneTimeValue(): void {
  set(null);
}

/** Whether a value made at `path` is waiting to be shown, as when that page comes back after an error page. */
export function hasOneTimeValue(path: string): boolean {
  return kept?.path === path && mayShow(kept);
}

const seen = new WeakSet<object>();

/** Notes that the person has this value (`useShowsOneTimeValue`) on screen, on the error page. */
export function noteSeen(value: OneTimeValue): void {
  seen.add((value as Kept).answer);
}

/** Whether the value `answer` brought is new to the person. It says yes once. */
export function isNewToThem(answer: object): boolean {
  const fresh = !seen.has(answer);
  seen.add(answer);
  return fresh;
}

function useKept(): Kept | null {
  const { pathname } = useLocation();
  const now = useSyncExternalStore(subscribe, () => kept, () => null);
  return now?.path === pathname ? now : null;
}

/**
 * When the last save that may have ended the page's value ended, while the value is off the screen for that and only the
 * page's list can say. It is Infinity while that save is under way, or while whose account the tab is isn't sure, and
 * null when nothing is in doubt.
 */
export function useOneTimeValueInDoubt(): number | null {
  const now = useKept();
  if (!now || mayShow(now)) return null;
  const ends = revokesOf(now);
  return ends.length > 0 ? Math.max(...ends.map(({ answeredAt }) => answeredAt)) : Infinity;
}

/** Whether a save may have ended the page's value, or be ending it now, and nothing has said yet whether it did. */
export function useMayHaveEnded(): boolean {
  const now = useKept();
  return now !== null && revokesOf(now).length > 0;
}

/** For a page that shows a kept value, and for the error page in its place. The value goes once neither is on screen. */
export function useShowsOneTimeValue(shows = true): OneTimeValue | null {
  const { pathname } = useLocation();
  // A layout effect, so the page's own effects find it in place.
  useLayoutEffect(() => {
    if (!shows) return;
    shownPath = pathname;
    return () => {
      shownPath = null;
      // The error page may take over in this same commit, and says so before this runs.
      queueMicrotask(() => {
        if (shownPath !== pathname) set(null);
      });
    };
  }, [pathname, shows]);
  // Another tab can sign out, or in as somebody else: this one asks as soon as the person is back in it.
  useEffect(() => {
    const back = () => void checkAccount();
    const events = ["focus", "pageshow", "visibilitychange"];
    events.forEach((event) => window.addEventListener(event, back));
    return () => events.forEach((event) => window.removeEventListener(event, back));
  }, []);
  const value = useKept();
  return shows && value && mayShow(value) ? value : null;
}

/**
 * The answer that brought the page's one-time value, or undefined. `answer` is the form's own, for a page that opened
 * with it (without JavaScript), `valueOf` finds its value, and `listed` has the ids the page lists as working.
 */
export function useOneTimeAnswer<T extends object>(answer: T | undefined, valueOf: (answer: T) => OneTimeValue, listed: readonly string[]): T | undefined {
  const { pathname } = useLocation();
  const now = useKept();
  const own = !now && answer && !keptBefore.has(answer) && listed.includes(valueOf(answer).id) ? answer : undefined;
  useEffect(() => {
    if (own) keepOneTimeValue(pathname, own, valueOf(own), oneTimeClock());
  }, [own, pathname, valueOf]);

  if (!now) return own;
  return mayShow(now) ? (now.answer as T) : undefined;
}

/**
 * Takes the word of the page at `path` on which values work. One it doesn't list is gone for good, once the load began
 * after the value was made. One it lists outlived the saves that may have ended it, once the load began after their answers.
 */
function hearList(path: string, listed: readonly string[], began: number): void {
  if (kept?.path !== path || began < kept.madeAt) return;
  if (!listed.includes(kept.id)) return set(null);
  const ends = revokesOf(kept);
  if (ends.some((revoke) => began < revoke.answeredAt)) return;
  revokes = revokes.filter((revoke) => !ends.includes(revoke));
  set({ ...kept });
}

/**
 * Loads the data of the page at `path`, noting when the load began and whose account it was. `listedIn` finds the ids of
 * the one-time values the page lists as working.
 */
export async function notingWhenItBegan<T extends object>(load: () => Promise<T>, path: string, listedIn?: (page: T) => readonly string[]): Promise<T> {
  const began = oneTimeClock();
  const page = await load();
  loadBegan.set(page, began);
  const { viewerId } = page as { viewerId?: string };
  if (viewerId) hearAccount(viewerId, began);
  if (listedIn) hearList(path, listedIn(page), began);
  return page;
}
