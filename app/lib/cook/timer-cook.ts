import { cookTimerScope, storedCookTimers } from "~/lib/cook-timers";
import { accountCookingNowStorageKey, isTimerCooksStorageKey, timerCooksStorageKey } from "~/lib/cook-session-sync";
import {
  applyLocalCookingNowWrite,
  COOKING_NOW_IDLE_MS,
  localCookingNowEntries,
  parseLocalCookingNow,
  type CookingNowEntry,
  type LocalCookingNowRows,
  type LocalCookingNowWrite,
} from "~/lib/cooking-now";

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
  totalCount: number;
}

interface TimerCook extends TimerCookNote {
  timers: TimerMarks;
  /** When its timer was last started. */
  startedAt: number;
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
  if (![value.activeStepIndex, value.stepCount, value.totalCount, value.startedAt].every(finite)) return null;
  return {
    recipe: { id: recipe.id, title: recipe.title, coverImageUrl: typeof recipe.coverImageUrl === "string" ? recipe.coverImageUrl : null },
    activeStepId: typeof value.activeStepId === "string" ? value.activeStepId : null,
    activeStepIndex: value.activeStepIndex as number,
    stepCount: value.stepCount as number,
    totalCount: value.totalCount as number,
    timers: Object.fromEntries(Object.entries(value.timers).filter((entry): entry is [string, TimerMark] => MARKS.includes(entry[1]))),
    startedAt: value.startedAt as number,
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

/** Saves one recipe's cook, or forgets it once it has no timer left to remember. */
function writeCook(userId: string | null, recipeId: string, cook: TimerCook): void {
  const before = readCooks(userId);
  const { [recipeId]: _previous, ...after } = before;
  if (Object.keys(cook.timers).length > 0) after[recipeId] = cook;
  if (JSON.stringify(after[recipeId]) === JSON.stringify(before[recipeId])) return;
  window.localStorage.setItem(timerCooksStorageKey(userId), JSON.stringify(after));
  window.dispatchEvent(new Event(TIMER_COOKS_CHANGED_EVENT));
}

/** The marks after looking at the recipe's stored timers, and when the newest start among them was. */
function markTimers(marks: TimerMarks, userId: string | null, recipeId: string, now: number): { timers: TimerMarks; startedAt: number } {
  const stored = storedCookTimers(cookTimerScope(userId, recipeId), now);
  const timers: TimerMarks = {};
  let startedAt = 0;
  for (const [timerId, mark] of Object.entries(marks)) {
    // Cancelled before it rang, a timer started nothing; one that rang did, however it was put away.
    if (!stored.has(timerId) && (mark === "rung" || mark === "counting-again")) timers[timerId] = "rung";
  }
  for (const [timerId, { endedAt }] of stored) {
    const mark = marks[timerId];
    if (endedAt !== null) {
      timers[timerId] = mark === "left-counting" || mark === "left-rung" ? "left-rung" : "rung";
      if (mark === undefined) startedAt = Math.max(startedAt, endedAt);
    } else if (mark === undefined || mark === "left-rung" || mark === "rung") {
      timers[timerId] = mark === "rung" ? "counting-again" : "counting";
      startedAt = now;
    } else {
      timers[timerId] = mark;
    }
  }
  return { timers, startedAt };
}

function readAccountRows(userId: string): LocalCookingNowRows {
  return parseLocalCookingNow(window.localStorage.getItem(accountCookingNowStorageKey(userId)));
}

function writeAccountRows(userId: string, rows: LocalCookingNowRows): void {
  const key = accountCookingNowStorageKey(userId);
  const next = JSON.stringify(rows);
  if (next === (window.localStorage.getItem(key) ?? "{}")) return;
  window.localStorage.setItem(key, next);
  window.dispatchEvent(new Event(TIMER_COOKS_CHANGED_EVENT));
}

function listed(rows: LocalCookingNowRows, recipeId: string, now: number): boolean {
  return localCookingNowEntries(rows, now).some((entry) => entry.recipe.id === recipeId);
}

/**
 * Follows what a signed-in cook does on the recipe page by the account list's own rules, so this browser can tell when
 * that list has the recipe. Progress first seen as a page opens may have left the list long ago, so it counts from the
 * next change.
 */
export function noteAccountCook(userId: string, write: LocalCookingNowWrite): void {
  try {
    const before = readAccountRows(userId);
    const after = applyLocalCookingNowWrite(before, write);
    const row = after[write.recipe.id];
    if (row && !before[write.recipe.id]) row.listed = false;
    writeAccountRows(userId, after);
  } catch {
    // Unavailable storage only costs the list.
  }
}

/** Takes the recipe off this browser's reckoning of the account's list, until the cook's next change. */
function unlistAccountCook(userId: string, recipeId: string): void {
  const rows = readAccountRows(userId);
  const row = rows[recipeId];
  if (row) writeAccountRows(userId, { ...rows, [recipeId]: { ...row, listed: false } });
}

/** Remembers which of the recipe's timers belong to the cook in progress. Call it when a timer or the cook changes. */
export function noteTimerCook(userId: string | null, note: TimerCookNote, now: number = Date.now()): void {
  try {
    const previous = readCooks(userId)[note.recipe.id];
    const marked = markTimers(previous?.timers ?? {}, userId, note.recipe.id, now);
    writeCook(userId, note.recipe.id, {
      ...note,
      timers: marked.timers,
      startedAt: Math.max(marked.startedAt, previous?.startedAt ?? 0),
    });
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
    if (userId !== null) unlistAccountCook(userId, recipeId);
    const cook = readCooks(userId)[recipeId];
    if (!cook) return () => undefined;
    const stored = storedCookTimers(cookTimerScope(userId, recipeId), now);
    writeCook(userId, recipeId, {
      ...cook,
      timers: Object.fromEntries([...stored].map(([timerId, { endedAt }]) => [timerId, endedAt === null ? "left-counting" : "left-rung"])),
    });
    return () => {
      try {
        const left = readCooks(userId)[recipeId];
        const { timers } = markTimers({ ...left?.timers, ...cook.timers }, userId, recipeId, Date.now());
        writeCook(userId, recipeId, { ...cook, timers });
      } catch {
        // As above.
      }
    };
  } catch {
    return () => undefined;
  }
}

/**
 * The account says the recipe has nothing in progress. Where this browser last saw something checked or a later step,
 * the cook was finished or cleared somewhere else, and its timers here went with it; a cook begun by its timer alone,
 * which the account never knew about, carries on.
 */
export function endTimerCookFinishedElsewhere(userId: string, recipeId: string): void {
  try {
    const row = readAccountRows(userId)[recipeId];
    if (!row || (row.checkedCount === 0 && row.activeStepIndex === 0)) return;
  } catch {
    return;
  }
  endTimerCook(userId, recipeId);
}

/** Forgets a recipe that is gone, whoever was cooking it here: its page is the only other way to take it off the list. */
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
    // Listed there by this browser's reckoning, the recipe is the account's to list; when the account doesn't, the
    // cook was finished on another device. Signed out, the list is this browser's own, and withTimerCooks settles it.
    const account = userId === null ? null : readAccountRows(userId);
    return Object.values(readCooks(userId)).flatMap((cook) => {
      // Someone signed out since: its page knows its title again once opened (clearCookProgressCache).
      if (cook.recipe.title === "") return [];
      const { timers } = markTimers(cook.timers, userId, cook.recipe.id, now);
      const cooking = Object.values(timers).some((mark) => mark === "counting" || mark === "counting-again" || mark === "rung");
      if ((account !== null && listed(account, cook.recipe.id, now)) || !cooking || cook.startedAt <= now - COOKING_NOW_IDLE_MS) return [];
      return [{
        recipe: { ...cook.recipe, href: `/recipes/${cook.recipe.id}` },
        activeStepId: cook.activeStepId,
        activeStepIndex: cook.activeStepIndex,
        stepCount: cook.stepCount,
        checkedCount: 0,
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
