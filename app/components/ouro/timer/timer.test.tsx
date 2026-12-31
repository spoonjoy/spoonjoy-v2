import { type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Timer } from "~/components/ouro/timer/timer";
import { act } from "~/lib/ouro/testing/act";
import { watchAnnouncements } from "~/lib/ouro/testing/announcements";

const roots: Root[] = [];
let mounted: Element[] = [];
let tones = 0;
let contexts = 0;
const vibrations: unknown[] = [];

// Every timer on the page shares one audio context, made on the first Start; this one counts tones.
const scope = globalThis as unknown as { AudioContext: unknown };
const realAudio = scope.AudioContext;
class FakeAudio {
  constructor() {
    contexts += 1;
  }
  state = "running";
  currentTime = 0;
  destination = {};
  resume = async () => {};
  close = async () => {};
  createGain = () => ({ gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} });
  createOscillator = () => {
    tones += 1;
    return { frequency: {}, connect() {}, start() {}, stop() {}, onended: null };
  };
}
beforeAll(() => {
  scope.AudioContext = FakeAudio;
});
afterAll(() => {
  scope.AudioContext = realAudio;
});

async function render(node: ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  mounted.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  const timer = () => host.querySelector<HTMLElement>('[data-ouro="timer"]')!;
  return {
    host,
    root,
    timer,
    time: () => host.querySelector<HTMLElement>('[role="timer"]')!,
    caption: () => timer().querySelector<HTMLElement>('p:not([role="timer"])')!,
    primary: () => host.querySelector<HTMLButtonElement>('[data-ouro-part="primary"]')!,
    secondary: () => host.querySelector<HTMLButtonElement>('[data-ouro-part="secondary"]'),
  };
}

const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const press = (button: HTMLButtonElement) =>
  act(async () => {
    button.focus();
    button.click();
  });
const probe = (color: string) => {
  const element = document.createElement("span");
  element.style.color = color;
  document.body.append(element);
  mounted.push(element);
  return getComputedStyle(element).color;
};

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  localStorage.clear();
  tones = 0;
  vibrations.length = 0;
  Object.defineProperty(navigator, "vibrate", { configurable: true, value: (pattern: unknown) => (vibrations.push(pattern), true) });
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"], now: new Date("2026-01-01T12:00:00Z") });
});
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  for (const node of mounted) node.remove();
  mounted = [];
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (navigator as { vibrate?: unknown }).vibrate;
  localStorage.clear();
});

describe("Timer", () => {
  it("lets a ring's long caption flow without balancing its lines", async () => {
    const { caption } = await render(<Timer label="Rice" duration={900} variant="ring" hint="Start the timer when the water begins to boil" />);
    expect(getComputedStyle(caption()).getPropertyValue("text-wrap-style")).not.toBe("balance");
  });

  it("keeps its fixed sizes at a compact --spacing", async () => {
    const { timer } = await render(<Timer label="Pasta" duration={600} variant="ring" />);
    const dial = () => getComputedStyle(timer().querySelector<HTMLElement>("[data-ouro-timer-ring]")!.parentElement!);
    expect(dial().maxWidth).toBe("320px");
    timer().style.setProperty("--spacing", "0.2rem");
    expect(dial().maxWidth).toBe("320px");
  });
  it("is a group named by its label, with the length beside the label, the time as a timer region and Start", async () => {
    const { timer, time, caption, primary, secondary } = await render(<Timer label="Pasta" duration={600} />);
    expect(timer().getAttribute("role")).toBe("group");
    expect(timer().getAttribute("aria-label")).toBe("Pasta");
    expect(timer().getAttribute("data-status")).toBe("idle");
    expect(caption().textContent).toBe("Pasta · 10 min");
    expect(time().textContent).toBe("10:00");
    expect(getComputedStyle(time()).fontVariantNumeric).toBe("tabular-nums");
    expect(primary().textContent).toBe("Start");
    expect(primary().getAttribute("data-ouro-control")).toBe("timer");
    expect(secondary()).toBeNull();
    expect(getComputedStyle(caption()).color).toBe(probe("var(--muted-foreground)"));
  });

  it.each([
    [45, "45 s"],
    [60, "1 min"],
    [5400, "1 h 30 min"],
    [7200, "2 h"],
    [3569, "59 min"],
    [3570, "1 h"],
    [7170, "2 h"],
  ])("says a length of %s seconds as %s", async (duration, text) => {
    const { caption } = await render(<Timer label="Tea" duration={duration} />);
    expect(caption().textContent).toBe(`Tea · ${text}`);
  });

  it("starts, pauses, resumes and cancels with focus staying on its controls", async () => {
    const { time, primary, secondary, timer } = await render(<Timer label="Pasta" duration={600} />);
    await press(primary());
    expect(timer().getAttribute("data-status")).toBe("running");
    expect(document.activeElement).toBe(primary());
    expect(primary().textContent).toBe("Pause");
    expect(secondary()!.textContent).toBe("Cancel");
    await advance(61_000);
    expect(time().textContent).toBe("8:59");
    await press(primary());
    expect(primary().textContent).toBe("Resume");
    expect(time().textContent).toBe("8:59Paused");
    await advance(30_000);
    expect(time().textContent).toBe("8:59Paused");
    await press(primary());
    expect(primary().textContent).toBe("Pause");
    await press(secondary()!);
    expect(timer().getAttribute("data-status")).toBe("idle");
    expect(secondary()).toBeNull();
    expect(document.activeElement).toBe(primary());
    expect(time().textContent).toBe("10:00");
  });

  it("says, chimes and buzzes once at zero, shows Time's up, then dismisses or restarts", async () => {
    const announced = watchAnnouncements();
    const onDone = vi.fn();
    try {
      const { time, caption, primary, secondary, timer } = await render(<Timer label="Eggs" duration={3} onDone={onDone} />);
      await press(primary());
      await advance(3000);
      await advance(200);
      expect(timer().getAttribute("data-status")).toBe("done");
      expect(caption().textContent).toBe("Time's up");
      expect(time().textContent).toBe("0:00");
      const up = probe("color-mix(in oklab, var(--destructive) 80%, var(--foreground))");
      expect(getComputedStyle(caption()).color).toBe(up);
      expect(getComputedStyle(time()).color).toBe(up);
      expect(announced.count("Eggs: Time's up")).toBe(1);
      expect(tones).toBe(3);
      expect(vibrations).toHaveLength(1);
      expect(onDone).toHaveBeenCalledExactlyOnceWith({ endedAt: Date.now() - 200, first: true });
      expect(primary().textContent).toBe("Dismiss");
      expect(secondary()!.textContent).toBe("Restart");
      await press(secondary()!);
      expect(timer().getAttribute("data-status")).toBe("running");
      await advance(3000);
      await press(primary());
      expect(timer().getAttribute("data-status")).toBe("idle");
      expect(document.activeElement).toBe(primary());
    } finally {
      announced.stop();
    }
  });

  it("sounds once by default, and never again while Time's up shows", async () => {
    const { primary, timer } = await render(<Timer label="Eggs" duration={1} />);
    await press(primary());
    await advance(1200);
    expect(timer().getAttribute("data-status")).toBe("done");
    expect([tones, vibrations.length]).toEqual([3, 1]);
    await advance(30_000);
    expect([tones, vibrations.length]).toEqual([3, 1]);
  });

  it("chimes and buzzes again every 2.5 seconds with alert=repeat, says it once, and stops on Dismiss", async () => {
    const announced = watchAnnouncements();
    try {
      const { primary, timer } = await render(<Timer label="Roast" duration={1} alert="repeat" />);
      await press(primary());
      await advance(1000);
      expect(timer().getAttribute("data-status")).toBe("done");
      expect([tones, vibrations.length]).toEqual([3, 1]);
      const made = contexts;
      await advance(2499);
      expect([tones, vibrations.length]).toEqual([3, 1]);
      await advance(1);
      expect([tones, vibrations.length]).toEqual([6, 2]);
      await advance(5000);
      expect([tones, vibrations.length]).toEqual([12, 4]);
      // Each chime again plays in the page's one audio context, made on Start.
      expect(contexts).toBe(made);
      expect(announced.count("Roast: Time's up")).toBe(1);
      await press(primary());
      expect(timer().getAttribute("data-status")).toBe("idle");
      await advance(10_000);
      expect([tones, vibrations.length]).toEqual([12, 4]);
    } finally {
      announced.stop();
    }
  });

  it("keeps a repeating alert going for two minutes by default", async () => {
    const { primary } = await render(<Timer label="Roast" duration={1} alert="repeat" />);
    await press(primary());
    await advance(1000);
    // At zero, then every 2.5 s while less than 120 s have passed: 47 more.
    await advance(120_000);
    expect(vibrations).toHaveLength(48);
    await advance(30_000);
    expect(vibrations).toHaveLength(48);
  });

  it("stops a repeating alert on Restart, when a timer without a timerId goes, and when its repeatFor has passed", async () => {
    const short = await render(<Timer label="Tea" duration={1} alert="repeat" repeatFor={10} />);
    await press(short.primary());
    await advance(1000);
    // At zero, 2.5, 5 and 7.5 s; at 10 s its time is over.
    await advance(20_000);
    expect(vibrations).toHaveLength(4);
    expect(short.timer().getAttribute("data-status")).toBe("done");
    vibrations.length = 0;
    const restarted = await render(<Timer label="Pie" duration={10} alert="repeat" />);
    await press(restarted.primary());
    await advance(10_000);
    await advance(2500);
    expect(vibrations).toHaveLength(2);
    await press(restarted.secondary()!);
    expect(restarted.timer().getAttribute("data-status")).toBe("running");
    await advance(9000);
    expect(vibrations).toHaveLength(2);
    await act(async () => restarted.root.unmount());
    vibrations.length = 0;
    const gone = await render(<Timer label="Rice" duration={1} alert="repeat" />);
    await press(gone.primary());
    await advance(1000);
    expect(vibrations).toHaveLength(1);
    await act(async () => gone.root.unmount());
    await advance(10_000);
    expect(vibrations).toHaveLength(1);
  });

  it("stops a repeating alert when the last view of its timer goes", async () => {
    const lone = await render(<Timer label="Roast" duration={1} timerId="roast" alert="repeat" />);
    await press(lone.primary());
    await advance(1000);
    await advance(2500);
    expect(vibrations).toHaveLength(2);
    await act(async () => lone.root.unmount());
    await advance(10_000);
    expect(vibrations).toHaveLength(2);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, 0])("takes a repeatFor that is not finite and above 0 as two minutes (%s)", async (repeatFor) => {
    const { primary } = await render(<Timer label="Roast" duration={1} alert="repeat" repeatFor={repeatFor} />);
    await press(primary());
    await advance(1000);
    await advance(120_000);
    expect(vibrations).toHaveLength(48);
    await advance(30_000);
    expect(vibrations).toHaveLength(48);
  });

  it("keeps a repeating alert with a timerId going when one of its views goes, until another dismisses it", async () => {
    const a = await render(<Timer label="Stock" duration={1} timerId="stock" alert="repeat" />);
    const b = await render(<Timer label="Stock" duration={1} timerId="stock" />);
    await press(a.primary());
    await advance(1000);
    expect(vibrations).toHaveLength(1);
    await act(async () => a.root.unmount());
    await advance(2500);
    expect(vibrations).toHaveLength(2);
    await press(b.primary());
    expect(b.timer().getAttribute("data-status")).toBe("idle");
    await advance(10_000);
    expect(vibrations).toHaveLength(2);
  });

  it("only says the time is up when silent, even with alert=repeat", async () => {
    const announced = watchAnnouncements();
    try {
      const { primary } = await render(<Timer label="Hush" duration={1} silent alert="repeat" />);
      await press(primary());
      await advance(1000);
      await advance(10_000);
      expect(announced.count("Hush: Time's up")).toBe(1);
      expect([tones, vibrations.length]).toEqual([0, 0]);
    } finally {
      announced.stop();
    }
  });

  it("only says the time is up when silent", async () => {
    const announced = watchAnnouncements();
    try {
      const { primary, secondary } = await render(<Timer label="Quiet" duration={1} silent />);
      await press(primary());
      await advance(1000);
      await advance(200);
      expect(announced.count("Quiet: Time's up")).toBe(1);
      await press(secondary()!);
      await advance(1000);
      expect(tones).toBe(0);
      expect(vibrations).toHaveLength(0);
    } finally {
      announced.stop();
    }
  });

  it("keeps its time through a reload with a timerId, and stays quiet about a timer that ended long ago", async () => {
    localStorage.setItem("ouro-timer:bread", JSON.stringify({ status: "running", duration: 3600, endsAt: Date.now() - 5 * 60_000 }));
    localStorage.setItem("ouro-timer:soup", JSON.stringify({ status: "running", duration: 1200, endsAt: Date.now() + 90_000 }));
    const announced = watchAnnouncements();
    try {
      const bread = await render(<Timer label="Bread" duration={3600} timerId="bread" />);
      const soup = await render(<Timer label="Soup" duration={1200} timerId="soup" />);
      expect(bread.caption().textContent).toBe("Time's up");
      expect(soup.time().textContent).toBe("1:30");
      await advance(200);
      expect(announced.count("Bread: Time's up")).toBe(1);
      expect(tones).toBe(0);
    } finally {
      announced.stop();
    }
  });

  it("alerts once when two Timers show the same timer", async () => {
    const announced = watchAnnouncements();
    try {
      const a = await render(<Timer label="Rice" duration={2} timerId="rice" />);
      const b = await render(<Timer label="Rice" duration={2} timerId="rice" />);
      await press(a.primary());
      expect(b.primary().textContent).toBe("Pause");
      await advance(2000);
      await advance(200);
      expect(announced.count("Rice: Time's up")).toBe(1);
      expect(tones).toBe(3);
    } finally {
      announced.stop();
    }
  });

  it("passes id to the element, and keeps and shares the timer only by timerId", async () => {
    const { timer, primary } = await render(<Timer label="Tea" duration={60} id="tea-timer" />);
    expect(timer().id).toBe("tea-timer");
    await press(primary());
    expect(localStorage.length).toBe(0);
    const kept = await render(<Timer label="Tea" duration={60} id="tea-timer-2" timerId="tea" />);
    await press(kept.primary());
    expect(kept.timer().id).toBe("tea-timer-2");
    expect(JSON.parse(localStorage.getItem("ouro-timer:tea")!)).toMatchObject({ status: "running", duration: 60 });
  });

  it("takes the words the app gives and keeps the rest", async () => {
    const { primary, caption } = await render(<Timer label="Pâtes" duration={60} labels={{ start: "Démarrer", pause: undefined }} />);
    expect(primary().textContent).toBe("Démarrer");
    await press(primary());
    expect(primary().textContent).toBe("Pause");
    expect(caption().textContent).toBe("Pâtes · 1 min");
  });

  it("sets a larger time with size lg", async () => {
    const md = await render(<Timer label="A" duration={60} />);
    const lg = await render(<Timer label="B" duration={60} size="lg" />);
    expect(parseFloat(getComputedStyle(lg.time()).fontSize)).toBeGreaterThan(parseFloat(getComputedStyle(md.time()).fontSize));
  });

  it("forwards a ref, passes attributes through, and lets layout classes win", async () => {
    let element: HTMLDivElement | null = null;
    const { timer } = await render(<Timer label="R" duration={5} className="mt-6" data-step="2" ref={(node) => void (element = node)} />);
    expect(element).toBe(timer());
    expect(timer().getAttribute("data-step")).toBe("2");
    expect(getComputedStyle(timer()).marginTop).toBe("24px");
  });

  it("shows hint while idle in plain and ring variants, keeps label as the accessible name and done alert, and restores label once started", async () => {
    const announced = watchAnnouncements();
    try {
      for (const variant of ["plain", "ring"] as const) {
        const label = variant === "plain" ? "Pasta" : "Rice";
        const hint = "Tap to start or check both";
        const { timer, caption, primary, secondary, root } = await render(<Timer label={label} duration={3} variant={variant} hint={hint} silent />);
        expect(timer().getAttribute("aria-label")).toBe(label);
        expect(timer().hasAttribute("hint")).toBe(false);
        expect(caption().textContent).toBe(hint);
        expect(getComputedStyle(caption()).color).toBe(probe("var(--muted-foreground)"));

        // Running restores the label caption.
        await press(primary());
        expect(timer().getAttribute("data-status")).toBe("running");
        expect(caption().textContent).toBe(`${label} · 3 s`);

        // Paused keeps the label caption.
        await press(primary());
        expect(timer().getAttribute("data-status")).toBe("paused");
        expect(caption().textContent).toBe(`${label} · 3 s`);

        // Cancel returns to idle and shows the hint again.
        await press(secondary()!);
        expect(timer().getAttribute("data-status")).toBe("idle");
        expect(caption().textContent).toBe(hint);

        // Reaching zero shows Time's up and announces label, never hint.
        await press(primary());
        await advance(3000);
        await advance(200);
        expect(timer().getAttribute("data-status")).toBe("done");
        expect(caption().textContent).toBe("Time's up");
        expect(timer().getAttribute("aria-label")).toBe(label);
        expect(announced.count(`${label}: Time's up`)).toBe(1);

        // Dismiss returns to idle and shows the hint again.
        await press(primary());
        expect(timer().getAttribute("data-status")).toBe("idle");
        expect(caption().textContent).toBe(hint);

        await act(async () => root.unmount());
      }
    } finally {
      announced.stop();
    }
  });

  it("wraps a caption wider than the timer, so its words stay on screen", async () => {
    vi.useRealTimers();
    for (const variant of ["plain", "ring"] as const) {
      const { host, caption } = await render(<Timer label="Rice" duration={600} variant={variant} hint="Tap to start or check both" />);
      host.style.width = "144px";
      const line = parseFloat(getComputedStyle(caption()).lineHeight);
      const words = document.createRange();
      words.selectNodeContents(caption());
      const [text, frame] = [words.getBoundingClientRect(), host.getBoundingClientRect()];
      expect(text.left).toBeGreaterThanOrEqual(frame.left);
      expect(text.right).toBeLessThanOrEqual(frame.right);
      expect(caption().clientHeight).toBeGreaterThanOrEqual(line * 2);
      // Under the ring the lines are centred; the plain timer's start at its edge.
      for (const row of words.getClientRects()) {
        if (variant === "ring") expect(Math.abs((row.left + row.right) / 2 - (frame.left + frame.right) / 2)).toBeLessThan(1);
        else expect(Math.abs(row.left - frame.left)).toBeLessThan(1);
      }
    }
  });

  it("keeps its buttons where they are when a caption of two lines becomes one, or one becomes two", async () => {
    for (const variant of ["plain", "ring"] as const) {
      for (const texts of [
        { label: "Rice", hint: "Tap to start or check both" },
        { label: "Simmer the tomato and basil sauce", hint: "Start" },
        { label: "Rice", labels: { done: "Take the rice off the heat now" } },
      ]) {
        const { host, primary, secondary, caption } = await render(<Timer duration={2} variant={variant} {...texts} />);
        host.style.width = "144px";
        // Measured against the timer itself, which keeps its height too.
        const at = (button: HTMLButtonElement) => button.getBoundingClientRect().top - host.getBoundingClientRect().top;
        const start = at(primary());
        const lines = new Set([caption().textContent]);
        await press(primary());
        lines.add(caption().textContent);
        expect(at(primary())).toBe(start);
        const cancel = at(secondary()!);
        await advance(2_000);
        lines.add(caption().textContent);
        expect(lines.size).toBeGreaterThan(1);
        expect(at(primary())).toBe(start);
        expect(at(secondary()!)).toBe(cancel);
      }
    }
  });

  it("holds its caption's longest line without adding words to the page, beside the plain timer's time", async () => {
    for (const variant of ["plain", "ring"] as const) {
      const { host, caption } = await render(<Timer label="Rice" duration={600} variant={variant} hint="Start" labels={{ done: "Take the rice off the heat now" }} />);
      host.style.width = "144px";
      const place = caption().parentElement!.getBoundingClientRect();
      const box = caption().getBoundingClientRect();
      expect(place.height).toBeGreaterThan(box.height + 10);
      // The spare room is away from the time: above a plain timer's caption, below the ring's.
      if (variant === "plain") expect(Math.abs(place.bottom - box.bottom)).toBeLessThan(1);
      else expect(Math.abs(place.top - box.top)).toBeLessThan(1);
      expect(host.textContent).not.toContain("Take the rice");
      for (const line of host.querySelectorAll("[data-ouro-timer-line]")) {
        expect(line.getAttribute("aria-hidden")).toBe("true");
        expect(getComputedStyle(line).visibility).toBe("hidden");
      }
    }
  });

  it("falls back to the label caption while idle when hint is omitted or empty", async () => {
    for (const variant of ["plain", "ring"] as const) {
      const omitted = await render(<Timer label="Rice" duration={600} variant={variant} />);
      expect(omitted.caption().textContent).toBe("Rice · 10 min");
      const empty = await render(<Timer label="Rice" duration={600} variant={variant} hint="" />);
      expect(empty.caption().textContent).toBe("Rice · 10 min");
    }
  });
});

describe("Timer ring", () => {
  const arc = (host: HTMLElement) => host.querySelector<SVGCircleElement>('[data-ouro-timer-arc]')!;

  it("draws the time and its main button inside a ring whose arc is the time left, and Cancel under it", async () => {
    const { host, timer, time, primary, secondary } = await render(<Timer label="Rice" duration={600} variant="ring" />);
    const ring = host.querySelector<SVGElement>('[data-ouro-timer-ring]')!;
    expect(ring.getAttribute("aria-hidden")).toBe("true");
    expect(timer().getAttribute("data-variant")).toBe("ring");
    // The time and Start sit inside the ring's box, centred on it.
    const box = ring.getBoundingClientRect();
    for (const inner of [time(), primary()]) {
      const r = inner.getBoundingClientRect();
      expect(r.left).toBeGreaterThan(box.left);
      expect(r.right).toBeLessThan(box.right);
      expect(r.top).toBeGreaterThan(box.top);
      expect(r.bottom).toBeLessThan(box.bottom);
      expect(Math.abs((r.left + r.right) / 2 - (box.left + box.right) / 2)).toBeLessThan(1);
    }
    expect(Number(getComputedStyle(time()).fontWeight)).toBe(300);
    expect(getComputedStyle(time()).fontVariantNumeric).toBe("tabular-nums");
    expect(time().textContent).toBe("10:00");
    expect(primary().textContent).toBe("Start");
    expect(host.textContent).toContain("Rice · 10 min");
    // Idle: no arc.
    expect(arc(host).getAttribute("opacity")).toBe("0");
    await press(primary());
    expect(arc(host).getAttribute("opacity")).toBe("1");
    expect(Number(arc(host).getAttribute("stroke-dashoffset"))).toBe(0);
    await advance(150_000);
    expect(Number(arc(host).getAttribute("stroke-dashoffset"))).toBeCloseTo(0.25, 2);
    expect(primary().textContent).toBe("Pause");
    expect(host.textContent).not.toContain("Paused");
    expect(secondary()!.textContent).toBe("Cancel");
    expect(secondary()!.getBoundingClientRect().top).toBeGreaterThanOrEqual(box.bottom);
    await press(primary());
    expect(primary().textContent).toBe("Resume");
    expect(host.textContent).toContain("Paused");
    expect(time().textContent).toBe("7:30");
    // Paused, the arc stays where the time stopped.
    expect(arc(host).getAttribute("opacity")).toBe("1");
    expect(Number(arc(host).getAttribute("stroke-dashoffset"))).toBeCloseTo(0.25, 2);
    expect(getComputedStyle(arc(host)).stroke).toBe(probe("var(--primary)"));
  });

  it("shows Time's up and Dismiss at zero, with the ring in the done colour and no arc", async () => {
    const { host, timer, primary, secondary } = await render(<Timer label="Egg" duration={2} variant="ring" silent />);
    await press(primary());
    await advance(2000);
    expect(timer().getAttribute("data-status")).toBe("done");
    expect(primary().textContent).toBe("Dismiss");
    expect(secondary()!.textContent).toBe("Restart");
    expect(host.textContent).toContain("Time's up");
    expect(arc(host).getAttribute("opacity")).toBe("0");
    // Dismiss takes the done colour; Start, Pause and Resume do not.
    const ready = await render(<Timer label="Tea" duration={60} variant="ring" />);
    expect(getComputedStyle(primary()).color).not.toBe(getComputedStyle(ready.primary()).color);
    expect(getComputedStyle(arc(host)).stroke).toBe(probe("var(--destructive)"));
  });

  it("is plain by default and for a variant that is not one", async () => {
    const plain = await render(<Timer label="A" duration={60} />);
    expect(plain.host.querySelector('[data-ouro-timer-ring]')).toBeNull();
    const odd = await render(<Timer {...({ label: "B", duration: 60, variant: "dial" } as unknown as Parameters<typeof Timer>[0])} />);
    expect(odd.host.querySelector('[data-ouro-timer-ring]')).toBeNull();
    expect(odd.timer().hasAttribute("data-variant")).toBe(false);
  });
});

describe("Timer development messages", () => {
  it.each([
    ["size", { size: "xl" }, 'size="xl" is not a size; use "md" or "lg"', '<Timer size="lg" />'],
    ["variant", { variant: "dial" }, 'variant="dial" is not a variant; use "plain" or "ring"', '<Timer variant="ring" />'],
    ["duration", { duration: 0 }, "duration={0} is not a length; it is in seconds and above 0", "<Timer duration={600} />"],
    ["duration", { duration: Number.NaN }, "duration={NaN} is not a length; it is in seconds and above 0", "<Timer duration={600} />"],
    ["seconds", { seconds: 90 }, "seconds is not a prop", "<Timer duration={90} />"],
    ["seconds", { seconds: "90" }, "seconds is not a prop", "<Timer duration={600} />"],
    ["minutes", { minutes: 5 }, "minutes is not a prop", "<Timer duration={5 * 60} />"],
    ["minutes", { minutes: "5" }, "minutes is not a prop", "<Timer duration={10 * 60} />"],
    ["onComplete", { onComplete: () => {} }, "onComplete is not a prop", "<Timer onDone={() => {}} />"],
    ["onEnd", { onEnd: () => {} }, "onEnd is not a prop", "<Timer onDone={() => {}} />"],
    ["sound", { sound: false }, "sound is not a prop", "<Timer silent />"],
    ["autoSaveId", { autoSaveId: "pasta" }, "autoSaveId is not a prop", '<Timer timerId="pasta" />'],
    ["storageKey", { storageKey: "pasta" }, "storageKey is not a prop", '<Timer timerId="pasta" />'],
    ["alert", { alert: "loop" }, 'alert="loop" is not an alert; use "once" or "repeat"', '<Timer alert="repeat" />'],
    ["repeatFor", { alert: "repeat", repeatFor: 0 }, "repeatFor={0} is not a length; it is in seconds and above 0", '<Timer alert="repeat" repeatFor={120} />'],
    ["repeatFor NaN", { alert: "repeat", repeatFor: Number.NaN }, "repeatFor={NaN} is not a length; it is in seconds and above 0", '<Timer alert="repeat" repeatFor={120} />'],
  ])("explains %s with the fix", async (_name, extra, problem, fix) => {
    const props = { label: "T", duration: 60, ...extra } as unknown as Parameters<typeof Timer>[0];
    const { timer } = await render(<Timer {...props} />);
    expect(warn).toHaveBeenCalledWith(`[ouro-ui] Timer: ${problem}. Fix: ${fix}.`);
    for (const name of ["seconds", "minutes", "sound", "autosaveid", "storagekey"]) expect(timer().hasAttribute(name)).toBe(false);
  });

  it("sounds once for an alert that is not one", async () => {
    const { primary } = await render(<Timer {...({ label: "T", duration: 1, alert: "loop" } as unknown as Parameters<typeof Timer>[0])} />);
    await press(primary());
    await advance(1000);
    await advance(10_000);
    expect(vibrations).toHaveLength(1);
  });

  it.each([
    ["text-red-500", 'remove "text-red-500"; use size="lg" for a larger time'],
    ["mt-2", ""],
  ])("checks the className %s", async (className, fix) => {
    await render(<Timer label="T" duration={60} className={className} />);
    if (fix) expect(warn).toHaveBeenCalledWith(`[ouro-ui] Timer: "${className}" sets appearance, and className is for layout only. Fix: ${fix}.`);
    else expect(warn).not.toHaveBeenCalled();
  });

  it("renders to a string at the full duration", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = renderToString(<Timer label="Pasta" duration={600} timerId="pasta" />);
    expect(html).toContain('data-ouro="timer"');
    expect(html).toContain("10:00");
    const withHint = renderToString(<Timer label="Pasta" duration={600} hint="Click to start" />);
    expect(withHint).toContain("Click to start");
    expect(withHint).toContain('aria-label="Pasta"');
    expect(withHint).not.toContain('hint="');
    expect(error).not.toHaveBeenCalled();
  });
});
