import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearCookProgressCache, clearOtherUsersCookProgressCache, timerCooksStorageKey } from "~/lib/cook-session-sync";
import { cookTimerIdPrefix, cookTimerScope } from "~/lib/cook-timers";
import { COOKING_NOW_DONE_MS, COOKING_NOW_IDLE_MS, type CookingNowEntry } from "~/lib/cooking-now";
import {
  endTimerCook,
  forgetTimerCook,
  noteTimerCook,
  readTimerCooks,
  TIMER_COOKS_CHANGED_EVENT,
  withTimerCooks,
  type CookAct,
  type TimerCookNote,
} from "~/lib/cook/timer-cook";

const COOK = "cook-1";
const T0 = 1_800_000_000_000;
const MINUTE = 60_000;
const NOTE: TimerCookNote = {
  recipe: { id: "rice", title: "Lemon Herb Rice", coverImageUrl: "/photos/rice.jpg" },
  activeStepId: "s1",
  activeStepIndex: 0,
  stepCount: 3,
  checkedCount: 0,
  totalCount: 5,
};

const timerKey = (stepNum = 1, userId: string | null = COOK, recipeId = "rice") =>
  `ouro-timer:${cookTimerIdPrefix(cookTimerScope(userId, recipeId))}${stepNum}`;
const run = (endsAt: number, key = timerKey()) =>
  window.localStorage.setItem(key, JSON.stringify({ status: "running", duration: 900, endsAt }));
const rang = (endedAt: number, key = timerKey()) =>
  window.localStorage.setItem(key, JSON.stringify({ status: "done", duration: 900, endedAt }));
const putAway = (key = timerKey()) => window.localStorage.removeItem(key);
const note = (now: number, change: Partial<TimerCookNote> = {}, userId: string | null = COOK) => noteTimerCook(userId, { ...NOTE, ...change }, null, now);
/** Something the cook did on the recipe page, and what is checked after it. */
const did = (act: CookAct, now: number, checkedCount: number, activeStepIndex = 0) =>
  noteTimerCook(COOK, { ...NOTE, activeStepId: `s${activeStepIndex + 1}`, activeStepIndex, checkedCount }, act, now);
const cooking = (now: number, userId: string | null = COOK) => readTimerCooks(userId, now).map((entry) => entry.recipe.id);

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  window.localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a cook begun by its timer alone", () => {
  it("counts as cooking on its current step", () => {
    run(T0 + 15 * MINUTE);
    note(T0);
    expect(readTimerCooks(COOK, T0 + MINUTE)).toEqual([{
      recipe: { ...NOTE.recipe, href: "/recipes/rice" },
      activeStepId: "s1",
      activeStepIndex: 0,
      stepCount: 3,
      checkedCount: 0,
      totalCount: 5,
      allCheckedAt: null,
      touchedAt: new Date(T0).toISOString(),
      expiresAt: new Date(T0 + COOKING_NOW_IDLE_MS).toISOString(),
    }]);
  });

  it("keeps its first start when noted again, tells the page only of changes, and stays while paused", () => {
    const heard = vi.fn();
    window.addEventListener(TIMER_COOKS_CHANGED_EVENT, heard);
    run(T0 + 15 * MINUTE);
    note(T0);
    note(T0 + MINUTE);
    expect(heard).toHaveBeenCalledTimes(1);
    window.localStorage.setItem(timerKey(), JSON.stringify({ status: "paused", duration: 900, remainingMs: MINUTE }));
    note(T0 + 2 * MINUTE);
    expect(readTimerCooks(COOK, T0 + 2 * MINUTE)[0].touchedAt).toBe(new Date(T0).toISOString());
    window.removeEventListener(TIMER_COOKS_CHANGED_EVENT, heard);
  });

  it("stops once the timer is cancelled before it ends, noted or not", () => {
    run(T0 + 15 * MINUTE);
    note(T0);
    putAway();
    expect(cooking(T0 + MINUTE)).toEqual([]);
    note(T0 + MINUTE);
    expect(cooking(T0 + MINUTE)).toEqual([]);
    expect(window.localStorage.getItem(timerCooksStorageKey(COOK))).toBe("{}");
  });

  it("carries on when one of two timers is cancelled", () => {
    run(T0 + 15 * MINUTE);
    run(T0 + 20 * MINUTE, timerKey(2));
    note(T0);
    putAway();
    note(T0 + MINUTE);
    expect(cooking(T0 + MINUTE)).toEqual(["rice"]);
  });

  it("carries on once its timer has rung, in view or not, and after the bell is put away", () => {
    run(T0 + MINUTE);
    note(T0);
    // It rang with no page of the recipe open, so its stored state still says it runs.
    expect(cooking(T0 + 2 * MINUTE)).toEqual(["rice"]);
    rang(T0 + MINUTE);
    note(T0 + 2 * MINUTE);
    putAway();
    note(T0 + 3 * MINUTE);
    note(T0 + 4 * MINUTE);
    expect(cooking(T0 + 4 * MINUTE)).toEqual(["rice"]);
  });

  it("carries on when a timer that rang is started again and then cancelled, and counts the new start as the last touch", () => {
    rang(T0);
    note(T0);
    run(T0 + 20 * MINUTE);
    note(T0 + 5 * MINUTE);
    note(T0 + 6 * MINUTE);
    expect(readTimerCooks(COOK, T0 + 6 * MINUTE)[0].touchedAt).toBe(new Date(T0 + 5 * MINUTE).toISOString());
    putAway();
    note(T0 + 7 * MINUTE);
    expect(cooking(T0 + 7 * MINUTE)).toEqual(["rice"]);
  });

  it("leaves the recipe to the cook's own list while that has it, and takes it back once nothing is checked", () => {
    run(T0 + 15 * MINUTE);
    note(T0);
    did("check", T0, 1, 1);
    // The account decides now: without the recipe there, it was finished on another device.
    expect(cooking(T0)).toEqual([]);
    did("check", T0 + MINUTE, 0, 1);
    expect(cooking(T0 + MINUTE)).toEqual(["rice"]);
    did("step", T0 + MINUTE, 0, 2);
    expect(cooking(T0 + MINUTE)).toEqual([]);
    did("step", T0 + 2 * MINUTE, 0, 0);
    expect(cooking(T0 + 2 * MINUTE)).toEqual(["rice"]);
  });

  it("counts, and says what is checked, where progress came from elsewhere or long ago", () => {
    note(T0, { checkedCount: 1, activeStepIndex: 1 });
    run(T0 + 15 * MINUTE);
    note(T0, { checkedCount: 1, activeStepIndex: 1 });
    expect(readTimerCooks(COOK, T0)).toEqual([expect.objectContaining({ checkedCount: 1, activeStepIndex: 1 })]);
  });

  it("goes with the list half an hour after everything is checked, or after its bell when that is later", () => {
    run(T0 + COOKING_NOW_DONE_MS + 15 * MINUTE);
    note(T0);
    did("check", T0, 5);
    // Turning a page with everything checked doesn't start the half hour again.
    did("step", T0 + MINUTE, 5, 1);
    const dropped = T0 + COOKING_NOW_DONE_MS;
    expect(cooking(dropped - 1)).toEqual([]);
    expect(cooking(dropped)).toEqual(["rice"]);
    const bell = dropped + 15 * MINUTE;
    expect(cooking(bell)).toEqual(["rice"]);
    note(bell);
    putAway();
    note(bell);
    expect(cooking(bell + COOKING_NOW_DONE_MS - 1)).toEqual(["rice"]);
    expect(cooking(bell + COOKING_NOW_DONE_MS)).toEqual([]);
  });

  it("begins again with a timer started once the list let the recipe go, and stays after that one rings", () => {
    const dropped = T0 + COOKING_NOW_DONE_MS;
    did("check", T0, 5);
    run(dropped + 15 * MINUTE);
    note(dropped, { checkedCount: 5 });
    expect(cooking(dropped)).toEqual(["rice"]);
    expect(cooking(dropped + 16 * MINUTE)).toEqual(["rice"]);
  });

  it("counts a new timer after the cook was logged or cleared on a later step", () => {
    run(T0 + 15 * MINUTE);
    note(T0);
    did("check", T0, 1, 1);
    endTimerCook(COOK, "rice", T0);
    note(T0, { activeStepIndex: 1 });
    expect(cooking(T0)).toEqual([]);
    run(T0 + 20 * MINUTE, timerKey(2));
    note(T0, { activeStepIndex: 1 });
    expect(cooking(T0)).toEqual(["rice"]);
  });

  it("forgets a cook with no timer once its own list would have", () => {
    did("check", T0, 1);
    const later = T0 + COOKING_NOW_IDLE_MS;
    run(later + 15 * MINUTE, timerKey(1, COOK, "soup"));
    note(later, { recipe: { ...NOTE.recipe, id: "soup" } });
    expect(Object.keys(JSON.parse(window.localStorage.getItem(timerCooksStorageKey(COOK))!))).toEqual(["soup"]);
  });

  it("leaves the list after three days, and comes back if its timer is started again", () => {
    rang(T0);
    note(T0);
    const later = T0 + COOKING_NOW_IDLE_MS;
    expect(cooking(later - 1)).toEqual(["rice"]);
    expect(cooking(later)).toEqual([]);
    run(later + MINUTE);
    note(later);
    expect(cooking(later)).toEqual(["rice"]);
  });

  it("dates a bell first seen long after it rang by when it rang", () => {
    rang(T0 - COOKING_NOW_IDLE_MS);
    note(T0);
    expect(cooking(T0)).toEqual([]);
  });

  it("belongs to one cook, and is hidden when they sign out", () => {
    run(T0 + 15 * MINUTE);
    run(T0 + 15 * MINUTE, timerKey(1, null));
    note(T0);
    note(T0, {}, null);
    expect(cooking(T0, "cook-2")).toEqual([]);
    clearOtherUsersCookProgressCache(COOK);
    expect(cooking(T0)).toEqual(["rice"]);
    clearOtherUsersCookProgressCache("cook-2");
    expect(cooking(T0)).toEqual([]);
    expect(cooking(T0, null)).toEqual(["rice"]);
    clearCookProgressCache();
    expect(cooking(T0, null)).toEqual([]);
    expect(window.localStorage.getItem(timerCooksStorageKey(null))).not.toContain(NOTE.recipe.title);
    // Back on its page, the timer still counts as the cook it began.
    note(T0, {}, null);
    expect(cooking(T0, null)).toEqual(["rice"]);
  });

  it("leaves a finished cook finished after signing out and in, whatever its timer does", () => {
    run(T0 + 15 * MINUTE);
    note(T0);
    endTimerCook(COOK, "rice", T0);
    clearCookProgressCache();
    note(T0 + MINUTE);
    expect(cooking(T0 + MINUTE)).toEqual([]);
    note(T0 + 16 * MINUTE);
    expect(cooking(T0 + 16 * MINUTE)).toEqual([]);
  });

  it("counts a timer started after signing out and in, though something had been checked before", () => {
    did("check", T0, 1);
    clearCookProgressCache();
    run(T0 + 15 * MINUTE);
    note(T0 + MINUTE);
    expect(cooking(T0 + MINUTE)).toEqual(["rice"]);
  });

  it("drops what it can't read when they sign out", () => {
    window.localStorage.setItem(timerCooksStorageKey(COOK), "{not json");
    clearCookProgressCache();
    expect(window.localStorage.getItem(timerCooksStorageKey(COOK))).toBeNull();
  });
});

describe("ending the cook", () => {
  it("takes the recipe off though its timer still counts, even once that rings, until it is started again", () => {
    run(T0 + 15 * MINUTE);
    note(T0);
    endTimerCook(COOK, "rice", T0 + MINUTE);
    note(T0 + MINUTE);
    expect(cooking(T0 + MINUTE)).toEqual([]);
    rang(T0 + 15 * MINUTE);
    note(T0 + 16 * MINUTE);
    note(T0 + 17 * MINUTE);
    expect(cooking(T0 + 17 * MINUTE)).toEqual([]);
    run(T0 + 40 * MINUTE);
    note(T0 + 20 * MINUTE);
    expect(cooking(T0 + 20 * MINUTE)).toEqual(["rice"]);
  });

  it("forgets a bell that was put away, and a left timer once it is", () => {
    rang(T0);
    note(T0);
    putAway();
    note(T0);
    endTimerCook(COOK, "rice", T0);
    expect(cooking(T0)).toEqual([]);

    rang(T0);
    note(T0);
    endTimerCook(COOK, "rice", T0);
    putAway();
    note(T0);
    run(T0 + MINUTE);
    note(T0);
    expect(cooking(T0)).toEqual(["rice"]);
  });

  it("puts the cook back on Undo, with a timer started since", () => {
    run(T0 + 15 * MINUTE);
    note(T0);
    const undo = endTimerCook(COOK, "rice", T0);
    run(T0 + 20 * MINUTE, timerKey(2));
    note(T0);
    undo();
    expect(cooking(T0)).toEqual(["rice"]);
    putAway();
    expect(cooking(T0)).toEqual(["rice"]);
  });

  it("puts back a cook whose bell had been put away", () => {
    rang(T0);
    note(T0);
    putAway();
    note(T0);
    endTimerCook(COOK, "rice")();
    expect(cooking(T0)).toEqual(["rice"]);
  });

  it("has nothing to end or put back where there was no such cook", () => {
    endTimerCook(COOK, "rice", T0)();
    expect(window.localStorage.getItem(timerCooksStorageKey(COOK))).toBeNull();
  });
});

describe("a recipe that is gone", () => {
  it("is forgotten for whoever was cooking it here, and no other is", () => {
    for (const userId of [COOK, null]) {
      run(T0 + 15 * MINUTE, timerKey(1, userId));
      run(T0 + 15 * MINUTE, timerKey(1, userId, "soup"));
      note(T0, {}, userId);
      note(T0, { recipe: { ...NOTE.recipe, id: "soup" } }, userId);
    }
    forgetTimerCook("rice");
    forgetTimerCook("rice");
    expect(cooking(T0)).toEqual(["soup"]);
    expect(cooking(T0, null)).toEqual(["soup"]);
  });
});

describe("what storage may hold", () => {
  it("drops anything malformed", () => {
    run(T0 + 15 * MINUTE);
    note(T0, { recipe: { ...NOTE.recipe, coverImageUrl: null }, activeStepId: null });
    const key = timerCooksStorageKey(COOK);
    const good = (JSON.parse(window.localStorage.getItem(key)!) as { rice: Record<string, unknown> }).rice;
    const store = (value: unknown) => window.localStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));

    store({ rice: good });
    expect(cooking(T0)).toEqual(["rice"]);
    for (const bad of [
      "{not json",
      "[]",
      { rice: null },
      { rice: { ...good, recipe: null } },
      { rice: { ...good, timers: null } },
      { rice: { ...good, recipe: { id: 1, title: "x" } } },
      { rice: { ...good, recipe: { id: "rice" } } },
      { rice: { ...good, startedAt: "soon" } },
      { other: good },
    ]) {
      store(bad);
      expect(cooking(T0), JSON.stringify(bad)).toEqual([]);
    }
    store({ rice: { ...good, timers: { ...(good.timers as object), other: "nonsense" } } });
    expect(cooking(T0)).toEqual(["rice"]);
  });

  it("costs only the list where storage is blocked", () => {
    run(T0 + 15 * MINUTE);
    note(T0);
    const undo = endTimerCook(COOK, "rice", T0);
    const blocked = vi.spyOn(window.localStorage, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => {
      undo();
      note(T0);
      endTimerCook(COOK, "rice", T0)();
    }).not.toThrow();
    expect(readTimerCooks(COOK, T0)).toEqual([]);
    blocked.mockRestore();
    const hidden = vi.spyOn(window.localStorage, "key").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => forgetTimerCook("rice")).not.toThrow();
    hidden.mockRestore();
  });

  it("reads the clock itself when not told the time", () => {
    run(Date.now() + MINUTE);
    noteTimerCook(COOK, NOTE);
    expect(readTimerCooks(COOK)).toHaveLength(1);
    endTimerCook(COOK, "rice");
    expect(readTimerCooks(COOK)).toHaveLength(0);
  });
});

describe("withTimerCooks", () => {
  const entry = (id: string, touchedAt: number, checkedCount = 0) =>
    ({ recipe: { id }, touchedAt: new Date(touchedAt).toISOString(), checkedCount }) as CookingNowEntry;

  it("adds them by last touch, and keeps the list's own entry for a recipe both have", () => {
    const list = [entry("a", T0 + 2), entry("b", T0)];
    expect(withTimerCooks(list, [])).toEqual(list);
    expect(withTimerCooks(list, [entry("a", T0 + 9, 7), entry("c", T0 + 1)])).toEqual([list[0], entry("c", T0 + 1), list[1]]);
  });
});
