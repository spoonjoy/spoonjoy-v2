import { cookTimerScope, storedCookTimers } from "~/lib/cook-timers";
import { isTimerCooksStorageKey, timerCooksStorageKey } from "~/lib/cook-session-sync";
import { COOKING_NOW_DONE_MS, COOKING_NOW_IDLE_MS, type CookingNowEntry } from "~/lib/cooking-now";

// Starting a step's timer counts as cooking. The account keeps a cook's checks and step, and the signed-out list
// (app/lib/cooking-now.ts) reads the same two, but timers live in this browser alone, so a cook whose only start is a
// timer is remembered here, in the browser that has the timer, and joins either list when it is read.

/** Sent on this window when a cook begun by its timer changes, so the lists on this page follow. */
export const TIMER_COOKS_CHANGED_EVENT = "spoonjoy:timer-cooks-changed";

/**
 * What a timer means to the cook in progress. `counting` lists the recipe until it is cancelled; `rung` lists it from
 * then on, dismissed or not; `counting-again` is a rung timer restarted. The two `left` marks are timers a finished,
 * cleared or logged cook left behind, which list nothing until they are started again.
 */
type TimerMark = "counting" | "counting-again" | "rung" | "left-counting" | "left-rung";

const MARKS: readonly unknown[] = ["counting", "counting-again", "rung", "left-counting", "left-rung"] satisfies TimerMark[];

type TimerMarks = Record<string, TimerMark>;

/** The recipe page's cook as it stands when its timers are noted. */
export interface TimerCookNote {
  recipe: { id: string; title: string; coverImageUrl: string | null };
  activeStepId: string | null;
  activeStepIndex: number;
  stepCount: number;
  checkedCount: number;
  totalCount: number;
}

/** What the cook did on this page since the last note: checked or unchecked something, or turned to another step. */
export type CookAct = "check" | "step";

/**
 * Until when the cook's own list (the account's, or the signed-out one) has the recipe for what was done in this
 * browser, and whether that is because everything is checked. Progress that arrives from elsewhere says nothing
 * about it: the list may have dropped it long ago.
 */
interface OwnListing {
  until: number;
  allChecked: boolean;
}

interface TimerCook extends TimerCookNote {
  timers: TimerMarks;
  /** Null when nothing done here put the recipe on the cook's own list. */
  own: OwnListing | null;
  /** When its timer was last started. */
  startedAt: number;
  /** When one of its timers last rang, kept because putting the bell away forgets it; 0 until then. */
  rangAt: number;
}

type TimerCooks = Record<string, TimerCook>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function parseCook(value: unknown): TimerCook | null {
  if (!isRecord(value) || !isRecord(value.recipe) || !isRecord(value.timers)) return null;
  const { recipe } = value;
  if (typeof recipe.id !== "string" || typeof recipe.title !== "string") return null;
  if (![value.activeStepIndex, value.stepCount, value.checkedCount, value.totalCount, value.startedAt, value.rangAt].every(finite)) return null;
  return {
    recipe: { id: recipe.id, title: recipe.title, coverImageUrl: typeof recipe.coverImageUrl === "string" ? recipe.coverImageUrl : null },
    activeStepId: typeof value.activeStepId === "string" ? value.activeStepId : null,
    activeStepIndex: value.activeStepIndex as number,
    stepCount: value.stepCount as number,
    checkedCount: value.checkedCount as number,
    totalCount: value.totalCount as number,
    timers: Object.fromEntries(Object.entries(value.timers).filter((entry): entry is [string, TimerMark] => MARKS.includes(entry[1]))),
    own: isRecord(value.own) && finite(value.own.until) ? { until: value.own.until, allChecked: value.own.allChecked === true } : null,
    startedAt: value.startedAt as number,
    rangAt: value.rangAt as number,
  };
}

/** The cooks this browser remembers for `userId`. Throws where storage is blocked. */
function readCooks(userId: string | null): TimerCooks {
  return parseCooks(window.localStorage.getItem(timerCooksStorageKey(userId)));
}

/** Stored cooks; anything malformed is dropped. */
function parseCooks(raw: string | null): TimerCooks {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw ?? "{}");
  } catch {
    return {};
  }
  if (!isRecord(parsed)) return {};
  return Object.fromEntries(Object.entries(parsed).flatMap(([recipeId, value]) => {
    const cook = parseCook(value);
    return cook?.recipe.id === recipeId ? [[recipeId, cook]] : [];
  }));
}

/** Saves one recipe's cook, or forgets it once it has neither a timer nor a place on the cook's own list. */
function writeCook(userId: string | null, recipeId: string, cook: TimerCook, now: number): void {
  const before = readCooks(userId);
  // The rest go too once nothing is left to say about them.
  const after = Object.fromEntries(Object.entries(before).filter(([id, { timers, own }]) =>
    id !== recipeId && (Object.keys(timers).length > 0 || (own !== null && own.until > now))));
  if (Object.keys(cook.timers).length > 0 || cook.own) after[recipeId] = cook;
  if (JSON.stringify(after[recipeId]) === JSON.stringify(before[recipeId])) return;
  window.localStorage.setItem(timerCooksStorageKey(userId), JSON.stringify(after));
  window.dispatchEvent(new Event(TIMER_COOKS_CHANGED_EVENT));
}

/** The marks after looking at the recipe's stored timers, and when the newest start and bell among them were. */
function markTimers(marks: TimerMarks, userId: string | null, recipeId: string, now: number) {
  const stored = storedCookTimers(cookTimerScope(userId, recipeId), now);
  const timers: TimerMarks = {};
  let startedAt = 0;
  let rangAt = 0;
  for (const [timerId, mark] of Object.entries(marks)) {
    // Cancelled before it rang, a timer started nothing; one that rang did, however it was put away.
    if (!stored.has(timerId) && (mark === "rung" || mark === "counting-again")) timers[timerId] = "rung";
  }
  for (const [timerId, { endedAt }] of stored) {
    const mark = marks[timerId];
    if (endedAt !== null) {
      const left = mark === "left-counting" || mark === "left-rung";
      timers[timerId] = left ? "left-rung" : "rung";
      if (!left) rangAt = Math.max(rangAt, endedAt);
      if (mark === undefined) startedAt = Math.max(startedAt, endedAt);
    } else if (mark === undefined || mark === "left-rung" || mark === "rung") {
      timers[timerId] = mark === "rung" ? "counting-again" : "counting";
      startedAt = now;
    } else {
      timers[timerId] = mark;
    }
  }
  return { timers, startedAt, rangAt };
}

/** The cook's own list after what was done here, by its rules (app/lib/cooking-now.ts). */
function ownListing(previous: OwnListing | null, act: CookAct, note: TimerCookNote, now: number): OwnListing | null {
  if (note.checkedCount > 0) {
    const allChecked = note.totalCount > 0 && note.checkedCount >= note.totalCount;
    if (allChecked && previous?.allChecked) return previous;
    return { until: now + (allChecked ? COOKING_NOW_DONE_MS : COOKING_NOW_IDLE_MS), allChecked };
  }
  return act === "step" && note.activeStepIndex > 0 ? { until: now + COOKING_NOW_IDLE_MS, allChecked: false } : null;
}

/** Remembers which of the recipe's timers belong to the cook in progress. Call it when a timer or the cook changes. */
export function noteTimerCook(userId: string | null, note: TimerCookNote, act: CookAct | null = null, now: number = Date.now()): void {
  try {
    const previous = readCooks(userId)[note.recipe.id];
    const { timers, startedAt, rangAt } = markTimers(previous?.timers ?? {}, userId, note.recipe.id, now);
    const own = act === null ? previous?.own ?? null : ownListing(previous?.own ?? null, act, note, now);
    writeCook(userId, note.recipe.id, {
      ...note,
      timers,
      // A timer started once the cook's own list had let the recipe go begins it again.
      own: own && startedAt >= own.until ? null : own,
      startedAt: Math.max(startedAt, previous?.startedAt ?? 0),
      rangAt: Math.max(rangAt, previous?.rangAt ?? 0),
    }, now);
  } catch {
    // Unavailable storage only costs the list; the timer still runs on the recipe page.
  }
}

/**
 * Ends the recipe's cook: finished, cleared, logged or deleted. A timer still counting carries on, as it does today, but
 * lists the recipe no longer. Returns what puts the cook back, for Finish cooking's Undo.
 */
export function endTimerCook(userId: string | null, recipeId: string, now: number = Date.now()): () => void {
  try {
    const cook = readCooks(userId)[recipeId];
    if (!cook) return () => undefined;
    const stored = storedCookTimers(cookTimerScope(userId, recipeId), now);
    writeCook(userId, recipeId, {
      ...cook,
      own: null,
      timers: Object.fromEntries([...stored].map(([timerId, { endedAt }]) => [timerId, endedAt === null ? "left-counting" : "left-rung"])),
    }, now);
    return () => {
      try {
        const left = readCooks(userId)[recipeId];
        const undoneAt = Date.now();
        const { timers } = markTimers({ ...left?.timers, ...cook.timers }, userId, recipeId, undoneAt);
        writeCook(userId, recipeId, { ...cook, timers }, undoneAt);
      } catch {
        // As above.
      }
    };
  } catch {
    return () => undefined;
  }
}

/** Forgets a recipe that is gone, whoever was cooking it here: only its page could take it off the list otherwise. */
export function forgetTimerCook(recipeId: string): void {
  try {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index)!;
      if (!isTimerCooksStorageKey(key)) continue;
      const { [recipeId]: gone, ...rest } = parseCooks(window.localStorage.getItem(key));
      if (gone) window.localStorage.setItem(key, JSON.stringify(rest));
    }
    window.dispatchEvent(new Event(TIMER_COOKS_CHANGED_EVENT));
  } catch {
    // Unavailable storage lists nothing to forget.
  }
}

/** The recipes `userId` is cooking in this browser by a timer alone, as Cooking now entries. */
export function readTimerCooks(userId: string | null, now: number = Date.now()): CookingNowEntry[] {
  try {
    return Object.values(readCooks(userId)).flatMap((cook) => {
      // Someone signed out since: its page knows its title again once opened (clearCookProgressCache).
      if (cook.recipe.title === "") return [];
      const { timers, rangAt } = markTimers(cook.timers, userId, cook.recipe.id, now);
      const counting = Object.values(timers).some((mark) => mark === "counting" || mark === "counting-again");
      const cooking = counting || Object.values(timers).includes("rung");
      // What was done here put the recipe on the cook's own list. While it would still be there, that list decides: when
      // it hasn't the recipe, the cook was finished on another device. Once it has let go, a timer still counts while it
      // runs, and for as long after its bell as the list keeps a cook with everything checked.
      const timed = counting || now < Math.max(rangAt, cook.rangAt) + COOKING_NOW_DONE_MS;
      if (cook.own && (now < cook.own.until || !timed)) return [];
      if (!cooking || cook.startedAt <= now - COOKING_NOW_IDLE_MS) return [];
      return [{
        recipe: { ...cook.recipe, href: `/recipes/${cook.recipe.id}` },
        activeStepId: cook.activeStepId,
        activeStepIndex: cook.activeStepIndex,
        stepCount: cook.stepCount,
        checkedCount: cook.checkedCount,
        totalCount: cook.totalCount,
        allCheckedAt: null,
        touchedAt: new Date(cook.startedAt).toISOString(),
        expiresAt: new Date(cook.startedAt + COOKING_NOW_IDLE_MS).toISOString(),
      }];
    });
  } catch {
    return [];
  }
}

/** A Cooking now list with the cooks begun by a timer added, most recently touched first. The list's own entry wins. */
export function withTimerCooks(entries: readonly CookingNowEntry[], timerCooks: readonly CookingNowEntry[]): CookingNowEntry[] {
  const listed = new Set(entries.map((entry) => entry.recipe.id));
  const added = timerCooks.filter((entry) => !listed.has(entry.recipe.id));
  if (added.length === 0) return [...entries];
  return [...entries, ...added].sort((a, b) => Date.parse(b.touchedAt) - Date.parse(a.touchedAt));
}
