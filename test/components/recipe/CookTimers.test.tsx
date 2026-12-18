import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { CookStepTimer, CookTimerTray, notifyTimeUp } from "~/components/recipe/CookTimers";
import { cookTimers } from "~/lib/cook-timers";
import { readFileSync } from "node:fs";

const NOW = 5_000_000;
const [pasta, sauce] = cookTimers("cook-timers-test", [
  { stepNum: 1, stepTitle: "Boil pasta", duration: 1 },
  { stepNum: 2, stepTitle: "Make sauce", duration: 2 },
]);

function setNotification(value: unknown) {
  Object.defineProperty(window, "Notification", { configurable: true, writable: true, value });
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
}

describe("cook-mode timers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    window.localStorage.clear();
    Reflect.deleteProperty(window, "Notification");
    Reflect.deleteProperty(document, "visibilityState");
  });

  it("rings the step's timer with Ouro UI's ring: the arc shows the time left, with the time and Pause inside", async () => {
    window.localStorage.setItem("ouro-timer:spoonjoy-cook-timer:cook-timers-test:1", JSON.stringify({
      status: "running", duration: 60, endsAt: NOW + 30_000,
    }));
    render(<CookStepTimer timer={pasta} ingredientCount={0} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    const timer = screen.getByTestId("cook-mode-timer");
    expect(timer).toHaveAttribute("data-variant", "ring");
    const arc = timer.querySelector("[data-ouro-timer-arc]")!;
    expect(Number(arc.getAttribute("stroke-dashoffset"))).toBeCloseTo(0.5, 2);
    // The time and its main button sit inside the ring.
    expect(within(timer).getByRole("button", { name: "Pause timer" })).toBeInTheDocument();
  });

  it("leaves the arc empty before the timer starts", () => {
    render(<CookStepTimer timer={pasta} ingredientCount={0} />);
    const arc = screen.getByTestId("cook-mode-timer").querySelector("[data-ouro-timer-arc]")!;
    expect(arc.getAttribute("stroke-dashoffset")).toBe("1");
  });

  it("renders nothing for a step without a timer", () => {
    const { container } = render(<CookStepTimer timer={undefined} ingredientCount={0} />);
    expect(container).toBeEmptyDOMElement();
  });

  it.each([
    ["running", { status: "running", durationSeconds: 60, endsAt: NOW + 30_000 }, "Pause timer", "0:30"],
    ["paused", { status: "paused", durationSeconds: 60, remainingMs: 45_000 }, "Resume timer", "0:45"],
    ["done", { status: "done", durationSeconds: 60, endedAt: NOW - 1_000 }, "Dismiss", "0:00"],
  ] as const)("restores an existing %s recipe timer when upgrading to native timers", async (_status, stored, action, time) => {
    window.localStorage.setItem("spoonjoy-cook-timers:v1:cook-timers-test", JSON.stringify({ "1": stored }));
    render(
      <>
        <CookStepTimer timer={pasta} ingredientCount={0} />
        <CookTimerTray timers={[pasta, sauce]} currentStepNum={1} />
      </>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const timer = screen.getByTestId("cook-mode-timer");
    expect(within(timer).getByRole("button", { name: action })).toBeInTheDocument();
    expect(within(timer).getByRole("timer")).toHaveTextContent(time);
    if (stored.status === "done") expect(timer).toHaveTextContent("Time's up");
    expect(window.localStorage.getItem("spoonjoy-cook-timers:v1:cook-timers-test")).toBeNull();
  });

  it("keeps newer native progress instead of replacing it with the legacy timer", async () => {
    window.localStorage.setItem("spoonjoy-cook-timers:v1:cook-timers-test", JSON.stringify({
      "1": { status: "paused", durationSeconds: 60, remainingMs: 45_000 },
    }));
    window.localStorage.setItem("ouro-timer:spoonjoy-cook-timer:cook-timers-test:1", JSON.stringify({
      status: "paused", duration: 60, remainingMs: 15_000,
    }));
    render(<CookStepTimer timer={pasta} ingredientCount={0} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole("timer")).toHaveTextContent("0:15");
    expect(window.localStorage.getItem("spoonjoy-cook-timers:v1:cook-timers-test")).toBeNull();
  });

  it("removes only the legacy step whose native transfer persisted", async () => {
    const otherStep = { status: "paused", durationSeconds: 120, remainingMs: 90_000 };
    window.localStorage.setItem("spoonjoy-cook-timers:v1:cook-timers-test", JSON.stringify({
      "1": { status: "paused", durationSeconds: 60, remainingMs: 45_000 },
      "99": otherStep,
    }));
    render(<CookStepTimer timer={pasta} ingredientCount={0} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole("timer")).toHaveTextContent("0:45");
    expect(JSON.parse(window.localStorage.getItem("spoonjoy-cook-timers:v1:cook-timers-test")!)).toEqual({ "99": otherStep });
  });

  it("keeps legacy data when native persistence fails while making the timer usable in memory", async () => {
    const legacy = JSON.stringify({ "1": { status: "paused", durationSeconds: 60, remainingMs: 45_000 } });
    window.localStorage.setItem("spoonjoy-cook-timers:v1:cook-timers-test", legacy);
    const write = window.localStorage.setItem;
    const blocked = vi.spyOn(window.localStorage, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key.startsWith("ouro-timer:")) throw new DOMException("Full", "QuotaExceededError");
      write.call(this, key, value);
    });
    try {
      render(<CookStepTimer timer={pasta} ingredientCount={0} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByRole("timer")).toHaveTextContent("0:45");
      expect(screen.getByRole("button", { name: "Resume timer" })).toBeInTheDocument();
      expect(window.localStorage.getItem("spoonjoy-cook-timers:v1:cook-timers-test")).toBe(legacy);
    } finally {
      blocked.mockRestore();
    }
  });

  it.each([
    [0, true, "Tap to start"],
    [1, true, "Tap to start or check it off"],
    [2, false, "Click to start or check both"],
    [3, false, "Click to start or check all 3"],
  ])("says under the idle ring how to start it, as the Apple app does: %i ingredients, coarse pointer %s", (ingredientCount, coarse, hint) => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: coarse && query === "(pointer: coarse)",
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }));
    render(<CookStepTimer timer={pasta} ingredientCount={ingredientCount} />);
    expect(within(screen.getByTestId("cook-mode-timer")).getByText(hint, { selector: "p" })).toBeInTheDocument();
  });

  it("draws the step's ring at the Apple app's size, with light tabular figures and a ▶ Start", () => {
    render(<CookStepTimer timer={pasta} ingredientCount={0} />);
    const timer = screen.getByTestId("cook-mode-timer");
    // About 45% of a phone's width (11rem of 390pt), so the step's ingredients stay above the fold.
    expect(timer).toHaveClass("sj-cook-timer", "max-w-44");
    expect(timer).toHaveAttribute("data-status", "idle");
    expect(within(timer).getByRole("button", { name: "Start" })).toHaveTextContent(/^Start$/);
    const css = readFileSync("app/styles/tailwind.css", "utf8");
    expect(css).toMatch(/\.sj-cook-timer \[role="timer"\] \{\s*font-family: var\(--font-sj-ui\);\s*font-weight: 300;\s*font-variant-numeric: tabular-nums;/);
    // The ▶ is drawn by CSS with empty alternative text, so a screen reader hears only "Start".
    expect(css).toMatch(/\.sj-cook-timer\[data-status="idle"\] \[data-ouro-part="primary"\]::after \{\s*content: "\\25B6\\FE0E" \/ "";\s*order: -1;/);
    // Plex is loaded at 300, or the light figures would fall back to 400.
    expect(readFileSync("app/styles/fonts.css", "utf8")).toMatch(/font-family: 'IBM Plex Sans Condensed';\s*font-style: normal;\s*font-weight: 300;/);
  });

  it("runs a step's timer with Spoonjoy's words, and the tray follows it on another step", () => {
    const onGoToStep = vi.fn();
    render(
      <>
        <CookStepTimer timer={pasta} ingredientCount={0} />
        <CookTimerTray timers={[pasta, sauce]} currentStepNum={2} onGoToStep={onGoToStep} />
      </>,
    );
    const step = screen.getByTestId("cook-mode-timer");
    fireEvent.click(within(step).getByRole("button", { name: "Start" }));
    expect(within(step).getByRole("button", { name: "Pause timer" })).toBeInTheDocument();
    // Once it runs, the ring's caption names the timer.
    expect(step).toHaveTextContent("Step 1 · Boil pasta · 1 min");

    const tray = screen.getByRole("region", { name: "Running timers" });
    expect(within(tray).getAllByRole("listitem")).toHaveLength(1);
    // Clicking the tray anywhere but its link does nothing; its link opens the step.
    fireEvent.click(within(tray).getByText("Step 1 · Boil pasta", { selector: "p" }));
    expect(onGoToStep).not.toHaveBeenCalled();
    fireEvent.click(within(tray).getByRole("link", { name: "Go to Step 1 · Boil pasta" }));
    expect(onGoToStep).toHaveBeenCalledWith(1);
  });

  it("lists a timer without a link on the recipe page, and says Time's up in the tab title until it is dismissed", async () => {
    document.title = "Pasta Night";
    render(
      <>
        <CookStepTimer timer={pasta} ingredientCount={0} />
        <CookTimerTray timers={[pasta]} />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const tray = screen.getByRole("region", { name: "Running timers" });
    expect(within(tray).queryByRole("link")).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000);
    });
    expect(document.title).toBe("Time's up: Step 1 · Boil pasta");

    fireEvent.click(within(screen.getByTestId("cook-mode-timer")).getByRole("button", { name: "Dismiss" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(document.title).toBe("Pasta Night");
  });

  it("keeps a step timer ringing without a tray, until that timer is dismissed", async () => {
    const vibrate = vi.fn(() => true);
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: vibrate });
    try {
      render(<CookStepTimer timer={pasta} ingredientCount={0} />);
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(65_000);
      });
      expect(vibrate).toHaveBeenCalledTimes(3);
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(vibrate).toHaveBeenCalledTimes(3);
    } finally {
      Reflect.deleteProperty(navigator, "vibrate");
    }
  });

  it("keeps ringing every 2.5 s after a timer is up, until it is dismissed", async () => {
    const vibrate = vi.fn(() => true);
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: vibrate });
    render(
      <>
        <CookStepTimer timer={pasta} ingredientCount={0} />
        <CookTimerTray timers={[pasta]} />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(vibrate).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(vibrate).toHaveBeenCalledTimes(3);

    fireEvent.click(within(screen.getByTestId("cook-mode-timer")).getByRole("button", { name: "Dismiss" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(vibrate).toHaveBeenCalledTimes(3);
    Reflect.deleteProperty(navigator, "vibrate");
  });

  it("stops ringing two minutes after a timer is up, when nobody dismisses it", async () => {
    const vibrate = vi.fn(() => true);
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: vibrate });
    const { unmount } = render(
      <>
        <CookStepTimer timer={pasta} ingredientCount={0} />
        <CookTimerTray timers={[pasta]} />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(117_500);
    });
    // At zero, then every 2.5 s through 117.5 s; the two-minute cap admits no final ring.
    expect(vibrate).toHaveBeenCalledTimes(48);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_500);
    });
    expect(vibrate).toHaveBeenCalledTimes(48);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(vibrate).toHaveBeenCalledTimes(48);

    // A page opened after the two minutes shows the timer up, and stays quiet.
    unmount();
    render(<CookTimerTray timers={[pasta]} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(document.title).toBe("Time's up: Step 1 · Boil pasta");
    expect(vibrate).toHaveBeenCalledTimes(48);
    Reflect.deleteProperty(navigator, "vibrate");
  });

  it("alerts from the tray when no step timer shows the timer", async () => {
    const vibrate = vi.fn(() => true);
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: vibrate });
    const { unmount } = render(<CookStepTimer timer={sauce} ingredientCount={0} />);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    unmount();
    render(<CookTimerTray timers={[sauce]} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(121_000);
    });
    expect(vibrate).toHaveBeenCalledTimes(1);
    Reflect.deleteProperty(navigator, "vibrate");
  });

  it("keeps sounding after the cook moves from the running timer to another step", async () => {
    const vibrate = vi.fn(() => true);
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: vibrate });
    try {
      const { rerender } = render(
        <>
          <CookStepTimer timer={pasta} ingredientCount={0} />
          <CookTimerTray timers={[pasta, sauce]} currentStepNum={1} />
        </>,
      );
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      rerender(
        <>
          <CookStepTimer timer={sauce} ingredientCount={0} />
          <CookTimerTray timers={[pasta, sauce]} currentStepNum={2} />
        </>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(65_000);
      });
      expect(screen.getByTestId("cook-timer-tray")).toHaveTextContent("Time's up");
      expect(vibrate).toHaveBeenCalledTimes(3);
      fireEvent.click(within(screen.getByTestId("cook-timer-tray")).getByRole("button", { name: /^Dismiss/ }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(vibrate).toHaveBeenCalledTimes(3);
    } finally {
      Reflect.deleteProperty(navigator, "vibrate");
    }
  });

  it("keeps a finished timer ringing when the cook moves to another step", async () => {
    const vibrate = vi.fn(() => true);
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: vibrate });
    try {
      const { rerender } = render(
        <>
          <CookStepTimer timer={pasta} ingredientCount={0} />
          <CookTimerTray timers={[pasta, sauce]} currentStepNum={1} />
        </>,
      );
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(vibrate).toHaveBeenCalledTimes(1);

      rerender(
        <>
          <CookStepTimer timer={sauce} ingredientCount={0} />
          <CookTimerTray timers={[pasta, sauce]} currentStepNum={2} />
        </>,
      );
      expect(screen.getByTestId("cook-timer-tray")).toHaveTextContent("Time's up");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(vibrate).toHaveBeenCalledTimes(3);

      fireEvent.click(within(screen.getByTestId("cook-timer-tray")).getByRole("button", { name: /^Dismiss/ }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(vibrate).toHaveBeenCalledTimes(3);
    } finally {
      Reflect.deleteProperty(navigator, "vibrate");
    }
  });

  it.each(["step", "tray"] as const)("sends one fresh background notification from the %s when a timer finishes", async (view) => {
    const Notification = Object.assign(vi.fn(), { permission: "granted" });
    setNotification(Notification);
    setVisibility("hidden");
    const { rerender } = render(
      <>
        <CookStepTimer timer={pasta} ingredientCount={0} />
        <CookTimerTray timers={[pasta, sauce]} currentStepNum={1} />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    if (view === "tray") {
      rerender(
        <>
          <CookStepTimer timer={sauce} ingredientCount={0} />
          <CookTimerTray timers={[pasta, sauce]} currentStepNum={2} />
        </>,
      );
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(65_000);
    });
    expect(Notification).toHaveBeenCalledExactlyOnceWith("Time's up", {
      body: "Step 1 · Boil pasta",
      tag: "spoonjoy-cook-timer",
    });
  });

  it("notifies a cook who allowed notifications while the tab is in the background, once and only while fresh", () => {
    const Notification = Object.assign(vi.fn(), { permission: "granted" });
    setNotification(Notification);
    setVisibility("hidden");

    notifyTimeUp("Step 2", { first: true, endedAt: NOW });
    expect(Notification).toHaveBeenCalledWith("Time's up", { body: "Step 2", tag: "spoonjoy-cook-timer" });

    notifyTimeUp("Step 2", { first: false, endedAt: NOW });
    notifyTimeUp("Step 2", { first: true, endedAt: NOW - 61_000 });
    setVisibility("visible");
    notifyTimeUp("Step 2", { first: true, endedAt: NOW });
    setVisibility("hidden");
    Notification.permission = "default";
    notifyTimeUp("Step 2", { first: true, endedAt: NOW });
    setNotification(undefined);
    notifyTimeUp("Step 2", { first: true, endedAt: NOW });
    expect(Notification).toHaveBeenCalledTimes(1);
  });

  it("tolerates a notification constructor that throws", () => {
    setNotification(Object.assign(vi.fn(function Throws() {
      throw new TypeError("Illegal constructor");
    }), { permission: "granted" }));
    setVisibility("hidden");
    expect(() => notifyTimeUp("Step 1", { first: true, endedAt: NOW })).not.toThrow();
  });
});
