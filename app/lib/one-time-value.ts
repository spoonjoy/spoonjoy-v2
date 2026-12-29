import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { useLoaderData, useLocation, useRouteLoaderData } from "react-router";

/**
 * Something Spoonjoy shows once, such as a new link. `label` names it to the person, `id` is what its page's data lists
 * it by while it works, and `account` is whose it is.
 */
export type OneTimeValue = { id: string; label: string; value: string; account?: string };
type Kept = OneTimeValue & { path: string; answer: object; sent: number; madeAt: number };
/** A save that ends one value, or every value when it has no `id`. `answeredAt` is Infinity until its answer comes. */
type Revoke = { id?: string; sentAt: number; answeredAt: number };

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

export const oneTimeClock = () => ++clock;

const listeners = new Set<() => void>();
function set(next: Kept | null) {
  kept = next;
  listeners.forEach((listener) => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

const revokesOf = (value: Kept) => revokes.filter(({ id, answeredAt }) => (id === undefined ? value.sent < answeredAt : id === value.id));

/** Notes whose account the server answered as at `at`. A value never outlasts a change of account, made in another tab too. */
export function hearAccount(id: string | null, at = oneTimeClock()): void {
  if (at < account.at) return;
  account = { id, at };
  if (kept?.account && kept.account !== id) set(null);
}

const heardRoots = new WeakSet<object>();

/** For the app and its error page: notes whose account each load of the root was. */
export function useAccountInTab(): void {
  const root = useRouteLoaderData<{ userId: string | null } | undefined>("root");
  // Before the browser paints, so another account never sees the value.
  useLayoutEffect(() => {
    if (!root || heardRoots.has(root)) return;
    heardRoots.add(root);
    hearAccount(root.userId);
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
    hearAccount(value.account);
  }
  set({ ...value, path, answer, sent, madeAt: oneTimeClock() });
}

/**
 * Takes a value off the screen while a save that ends it is under way: the one named `id`, or whichever there is. Call
 * what it returns with how the save ended. Refused, the value comes back. Saved, it is gone. When its answer is lost, or
 * the save raced the one that made the value, only a page load that began later and still lists it brings it back.
 */
export function revokeOneTimeValue(id?: string): (ended: "refused" | "saved" | "lost") => void {
  const revoke: Revoke = { id, sentAt: oneTimeClock(), answeredAt: Infinity };
  revokes.push(revoke);
  set(kept && { ...kept });
  return (ended) => {
    if (ended === "refused") revokes = revokes.filter((other) => other !== revoke);
    revoke.answeredAt = oneTimeClock();
    const gone = ended === "saved" && kept && revokesOf(kept).includes(revoke) && kept.madeAt < revoke.sentAt;
    set(gone || !kept ? null : { ...kept });
  };
}

/** Takes the value off the screen for good, as when the person closes the sheet it was in. */
export function forgetOneTimeValue(): void {
  set(null);
}

/** Whether a value made at `path` is waiting to be shown, as when that page comes back after an error page. */
export function hasOneTimeValue(path: string): boolean {
  return kept?.path === path && revokesOf(kept).length === 0;
}

function useKept(): Kept | null {
  const { pathname } = useLocation();
  const now = useSyncExternalStore(subscribe, () => kept, () => null);
  return now?.path === pathname ? now : null;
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
        if (shownPath === pathname) return;
        revokes = [];
        set(null);
      });
    };
  }, [pathname, shows]);
  const value = useKept();
  return shows && value && revokesOf(value).length === 0 ? value : null;
}

/**
 * The answer that brought the page's one-time value, or undefined. `answer` is the form's own, for a page that opened
 * with it (without JavaScript), and `valueOf` finds its value. `listed` has the ids the page lists as working: only a
 * load that began after the value was made, and after any save that may have ended it, can say it is gone.
 */
export function useOneTimeAnswer<T extends object>(answer: T | undefined, valueOf: (answer: T) => OneTimeValue, listed: readonly string[]): T | undefined {
  const page = useLoaderData<object>();
  const { pathname } = useLocation();
  const now = useKept();
  const ends = now ? revokesOf(now) : [];
  const saysSo = now !== null && (loadBegan.get(page) ?? 0) > Math.max(now.madeAt, ...ends.map(({ answeredAt }) => answeredAt));
  const isListed = now !== null && listed.includes(now.id);
  useEffect(() => {
    if (saysSo && !isListed) set(null);
    // Listed still, it outlived the saves that may have ended it.
    else if (saysSo) revokes = revokes.filter((revoke) => !revokesOf(now!).includes(revoke));
  }, [saysSo, isListed, now]);

  const own = !now && answer && !keptBefore.has(answer) && listed.includes(valueOf(answer).id) ? answer : undefined;
  useEffect(() => {
    if (own) keepOneTimeValue(pathname, own, valueOf(own), oneTimeClock());
  }, [own, pathname, valueOf]);

  if (!now) return own;
  return (saysSo ? isListed : ends.length === 0) ? (now.answer as T) : undefined;
}

/** Loads the page's data, noting when the load began (`useOneTimeAnswer`) and whose account it was. */
export async function notingWhenItBegan<T extends object>(load: () => Promise<T>): Promise<T> {
  const began = oneTimeClock();
  const page = await load();
  loadBegan.set(page, began);
  const { viewerId } = page as { viewerId?: string };
  if (viewerId) hearAccount(viewerId, began);
  return page;
}
