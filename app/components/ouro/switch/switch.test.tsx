import { useState, type ReactNode } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { Button } from "~/components/ouro/button/button";
import { Switch, type SwitchProps } from "~/components/ouro/switch/switch";
import { Form, type FormErrors } from "~/components/ouro/form/form";
import { act } from "~/lib/ouro/testing/act";
import { audit, describeFindings } from "~/lib/ouro/testing/axe";
import { pageCss } from "~/lib/ouro/testing/page-css";

const roots: Root[] = [];
let mounted: Element[] = [];

async function render(node: ReactNode) {
  const host = document.createElement("div");
  host.style.padding = "24px";
  host.style.maxWidth = "420px";
  document.body.append(host);
  mounted.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return {
    host,
    rerender: (next: ReactNode) => act(async () => root.render(next)),
    get root() {
      return host.querySelector<HTMLElement>('[data-ouro="switch"]')!;
    },
    get track() {
      return host.querySelector<HTMLElement>('[role="switch"]')!;
    },
    get thumb() {
      return host.querySelector<HTMLElement>("[data-ouro-switch-thumb]")!;
    },
    get input() {
      return host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    },
    get label() {
      return host.querySelector<HTMLLabelElement>("label")!;
    },
  };
}

const describedBy = (element: Element) => (element.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);

/** A theme variable as the browser computes it, so the test holds under any shadcn theme. */
function themeColor(variable: string): string {
  const probe = document.createElement("div");
  probe.style.color = `var(${variable})`;
  document.body.append(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color;
}

/** A color as sRGB 0-255 channels, composited over `under` when it is translucent. */
function rgb(color: string, under = "white"): [number, number, number] {
  const context = document.createElement("canvas").getContext("2d")!;
  context.fillStyle = under;
  context.fillRect(0, 0, 1, 1);
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
  return [r!, g!, b!];
}

/** The WCAG contrast ratio of two opaque sRGB colors. */
function contrast(a: [number, number, number], b: [number, number, number]): number {
  const luminance = (channels: [number, number, number]) => {
    const [r, g, b] = channels.map((channel) => {
      const c = channel / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

/** Waits until the thumb's running transitions settle, so its box is final. */
const settled = (element: Element) => Promise.all(element.getAnimations().map((animation) => animation.finished.catch(() => {})));

/** A Form whose errors arrive when "Fail" is clicked, as a server action's result does. */
function Arriving({ errors, children }: { errors: FormErrors; children: ReactNode }) {
  const [shown, setShown] = useState<FormErrors | undefined>();
  return (
    <Form errors={shown}>
      <button type="button" onClick={() => setShown(errors)}>
        Fail
      </button>
      {children}
    </Form>
  );
}
const fail = () => userEvent.click(page.getByRole("button", { name: "Fail" }));

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  // Each test starts after a press, so no key a test before it pressed lands its thumb at once.
  document.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "mouse" }));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  for (const node of mounted) node.remove();
  mounted = [];
  await page.viewport(414, 896);
  await commands.emulateMedia({ reducedMotion: "no-preference" });
});

describe("Switch", () => {
  it("is a switch named by its label, with the label to its right", async () => {
    const { root, track, label } = await render(<Switch label="Wi-Fi" />);
    expect(root).not.toBeNull();
    await expect.element(page.getByRole("switch", { name: "Wi-Fi" })).not.toBeChecked();
    expect(label.getBoundingClientRect().left).toBeGreaterThan(track.getBoundingClientRect().right);
  });

  it("toggles with Space, and with a click on the track or the label", async () => {
    const onCheckedChange = vi.fn();
    const { track, label } = await render(<Switch label="Wi-Fi" onCheckedChange={onCheckedChange} />);
    track.focus();
    await userEvent.keyboard(" ");
    expect(track.getAttribute("aria-checked")).toBe("true");
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);
    await userEvent.click(label);
    expect(track.getAttribute("aria-checked")).toBe("false");
    await userEvent.click(track);
    expect(track.getAttribute("aria-checked")).toBe("true");
    expect(onCheckedChange).toHaveBeenCalledTimes(3);
  });

  it("is the one element its exact label finds, as Testing Library and Playwright look it up, and a click on that label flips it", async () => {
    const { track, input } = await render(<Switch label="Email me about new features" name="news" defaultChecked />);
    // Playwright's getByLabel("…", { exact: true }), which Vitest's getByLabelText shares.
    const found = page.getByLabelText("Email me about new features", { exact: true });
    expect(found.elements()).toEqual([track]);
    expect(track.getAttribute("role")).toBe("switch");
    await userEvent.click(page.getByText("Email me about new features"));
    expect(track.getAttribute("aria-checked")).toBe("false");
    expect(input.checked).toBe(false);
  });

  it("takes focus on a press, in WebKit too, so Space flips it next", async () => {
    const { track } = await render(<Switch label="Wi-Fi" />);
    await userEvent.click(track);
    expect(document.activeElement).toBe(track);
    await userEvent.keyboard(" ");
    expect(track.getAttribute("aria-checked")).toBe("false");
  });

  it("follows a controlled checked value", async () => {
    function Controlled() {
      const [on, setOn] = useState(true);
      return (
        <>
          <Switch label="Wi-Fi" checked={on} onCheckedChange={setOn} />
          <output>{String(on)}</output>
        </>
      );
    }
    const { track, host } = await render(<Controlled />);
    await userEvent.click(track);
    expect(host.querySelector("output")!.textContent).toBe("false");
  });

  it("submits name=value with its form when on", async () => {
    const { host, track } = await render(
      <form>
        <Switch label="Wi-Fi" name="wifi" />
        <Switch label="Bluetooth" name="bluetooth" value="yes" defaultChecked />
      </form>,
    );
    const form = host.querySelector("form")!;
    expect([...new FormData(form)]).toEqual([["bluetooth", "yes"]]);
    await userEvent.click(track);
    expect([...new FormData(form)]).toEqual([
      ["wifi", "on"],
      ["bluetooth", "yes"],
    ]);
  });

  it("describes the switch with its description and error, and marks it invalid", async () => {
    const { track } = await render(<Switch label="Backups" description="Every night." error="Turn on backups to continue." required />);
    expect(describedBy(track).map((id) => document.getElementById(id)!.textContent)).toEqual(["Every night.", "Turn on backups to continue."]);
    expect(track.getAttribute("aria-invalid")).toBe("true");
    expect(track.getAttribute("aria-required")).toBe("true");
  });

  it("disables the switch and fades it", async () => {
    const onCheckedChange = vi.fn();
    const { track, input } = await render(<Switch label="Wi-Fi" disabled onCheckedChange={onCheckedChange} />);
    expect(input.disabled).toBe(true);
    expect(getComputedStyle(track).opacity).toBe("0.5");
    await userEvent.click(track, { force: true });
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  it("forwards ref to the track", async () => {
    let element: HTMLElement | null = null;
    const { track } = await render(<Switch label="Wi-Fi" ref={(node) => void (element = node)} />);
    expect(element).toBe(track);
  });
});

describe("Switch right to left", () => {
  afterEach(() => document.documentElement.removeAttribute("dir"));

  it("keeps its thumb inside the track, at the start when off and the end when on, in a right-to-left page", async () => {
    document.documentElement.dir = "rtl";
    await commands.emulateMedia({ reducedMotion: "reduce" });
    try {
      const view = await render(<Switch label="Notifications" />);
      const inside = () => {
        const track = view.track.getBoundingClientRect();
        const thumb = view.thumb.getBoundingClientRect();
        return thumb.left >= track.left - 0.5 && thumb.right <= track.right + 0.5;
      };
      expect(inside()).toBe(true);
      const offRight = view.thumb.getBoundingClientRect().right;
      expect(offRight).toBeGreaterThan(view.track.getBoundingClientRect().right - view.thumb.getBoundingClientRect().width - 4);
      await userEvent.click(view.track);
      await expect.poll(() => view.track.getAttribute("aria-checked")).toBe("true");
      await expect.poll(inside).toBe(true);
      expect(view.thumb.getBoundingClientRect().left).toBeLessThan(view.track.getBoundingClientRect().left + 4);
    } finally {
      await commands.emulateMedia({ reducedMotion: "no-preference" });
    }
  });
});

describe("Switch in a Form", () => {
  it("shows a Form error for its name without blocking the form, and drops it once flipped", async () => {
    const { host, track } = await render(
      <Form errors={{ backups: "Backups must be on." }}>
        <Switch label="Nightly backups" name="backups" />
      </Form>,
    );
    expect(track.getAttribute("aria-invalid")).toBe("true");
    expect(describedBy(track).map((id) => document.getElementById(id)?.textContent)).toEqual(["Backups must be on."]);
    expect(host.querySelector("form")!.checkValidity()).toBe(true);
    await userEvent.click(track);
    await expect.poll(() => track.getAttribute("aria-invalid")).toBeNull();
    expect(describedBy(track)).toEqual([]);
  });
});

describe("Switch focus when Form errors arrive", () => {
  it("takes focus, unless it is disabled", async () => {
    const { host } = await render(
      <Arriving errors={{ offline: "Not available.", backups: "Backups must be on." }}>
        <Switch label="Offline mode" name="offline" disabled />
        <Switch label="Nightly backups" name="backups" />
      </Arriving>,
    );
    await fail();
    const [offline, backups] = [...host.querySelectorAll<HTMLElement>('[role="switch"]')];
    expect(offline!.getAttribute("aria-invalid")).toBe("true");
    await expect.poll(() => document.activeElement).toBe(backups);
  });
});

describe("Switch look and motion", () => {
  it("tells on from off without hue, with a 1px off hairline at 3:1 against the page, in light and dark", async () => {
    const measured: Record<string, number[]> = {};
    for (const scheme of ["light", "dark"] as const) {
      document.documentElement.classList.toggle("dark", scheme === "dark");
      try {
        const { host } = await render(
          <>
            <Switch label="Off" />
            <Switch label="On" defaultChecked />
          </>,
        );
        const [off, on] = [...host.querySelectorAll<HTMLElement>('[role="switch"]')];
        const [offThumb, onThumb] = [...host.querySelectorAll<HTMLElement>("[data-ouro-switch-thumb]")];
        await Promise.all([settled(off!), settled(on!), settled(offThumb!), settled(onThumb!)]);
        const page = rgb(themeColor("--background"));
        const over = `rgb(${page.join(",")})`;
        const offStyle = getComputedStyle(off!);
        // Off is the muted surface in a hairline: the hairline is the boundary WCAG 1.4.11 asks to stand out.
        for (const side of ["Top", "Right", "Bottom", "Left"] as const) {
          expect(offStyle.getPropertyValue(`border-${side.toLowerCase()}-width`)).toBe("1px");
          expect(contrast(rgb(offStyle.getPropertyValue(`border-${side.toLowerCase()}-color`), over), page)).toBeGreaterThanOrEqual(3);
        }
        expect(offStyle.backgroundColor).toBe(themeColor("--muted"));
        // On is a solid fill that differs from the off fill by lightness, not only hue.
        const offFill = rgb(offStyle.backgroundColor, over);
        const onFill = rgb(getComputedStyle(on!).backgroundColor, over);
        expect(contrast(onFill, offFill)).toBeGreaterThanOrEqual(3);
        expect(contrast(rgb(getComputedStyle(offThumb!).backgroundColor), offFill)).toBeGreaterThanOrEqual(3);
        expect(contrast(rgb(getComputedStyle(onThumb!).backgroundColor), onFill)).toBeGreaterThanOrEqual(3);
        if (scheme === "light") {
          expect(getComputedStyle(offThumb!).backgroundColor).toBe(themeColor("--muted-foreground"));
          expect(getComputedStyle(onThumb!).backgroundColor).toBe(themeColor("--primary-foreground"));
        }
        expect(getComputedStyle(offThumb!).boxShadow).not.toBe("none");
        measured[scheme] = page;
      } finally {
        document.documentElement.classList.remove("dark");
      }
      await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    }
    // The dark run measured the dark theme, not the light one twice.
    expect(measured.dark).not.toEqual(measured.light);
  });

  it("keeps the thumb distinct from its track in both states, themes and contrast preferences", async () => {
    const wasDark = document.documentElement.classList.contains("dark");
    try {
      for (const preference of ["no-preference", "more"] as const) {
        await commands.emulateMedia({ contrast: preference });
        for (const dark of [false, true]) {
          document.documentElement.classList.toggle("dark", dark);
          const view = await render(<Switch label="Alerts" checked={false} readOnly />);
          for (const checked of [false, true]) {
            await view.rerender(<Switch label="Alerts" checked={checked} readOnly />);
            await Promise.all([settled(view.track), settled(view.thumb)]);
            const track = getComputedStyle(view.track).backgroundColor;
            const thumb = getComputedStyle(view.thumb).backgroundColor;
            expect(contrast(rgb(thumb, track), rgb(track)), `${preference} ${dark ? "dark" : "light"} ${checked ? "on" : "off"}`).toBeGreaterThanOrEqual(3);
          }
        }
      }
    } finally {
      await commands.emulateMedia({ contrast: "no-preference" });
      document.documentElement.classList.toggle("dark", wasDark);
    }
  });

  it("keeps both dark-mode thumbs raised and contrasting on dark and bright tracks", async () => {
    const wasDark = document.documentElement.classList.contains("dark");
    document.documentElement.classList.add("dark");
    try {
      const { host } = await render(
        <>
          <Switch label="Off" />
          <Switch label="On" defaultChecked />
        </>,
      );
      const tracks = [...host.querySelectorAll<HTMLElement>('[role="switch"]')];
      const thumbs = [...host.querySelectorAll<HTMLElement>("[data-ouro-switch-thumb]")];
      for (const { trackColor, foreground, brighter } of [
        { trackColor: "rgb(24 24 24)", foreground: "white", brighter: true },
        { trackColor: "rgb(232 232 232)", foreground: "black", brighter: false },
      ]) {
        host.style.setProperty("--muted", trackColor);
        host.style.setProperty("--primary", trackColor);
        host.style.setProperty("--muted-foreground", foreground);
        host.style.setProperty("--primary-foreground", foreground);
        for (let index = 0; index < tracks.length; index++) {
          await Promise.all([settled(tracks[index]!), settled(thumbs[index]!)]);
          const track = rgb(getComputedStyle(tracks[index]!).backgroundColor);
          const thumb = rgb(getComputedStyle(thumbs[index]!).backgroundColor);
          const brightness = ([r, g, b]: [number, number, number]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
          expect(brightness(thumb) > brightness(track), `${trackColor} ${index === 0 ? "off" : "on"}`).toBe(brighter);
          expect(contrast(thumb, track)).toBeGreaterThanOrEqual(3);
          expect(getComputedStyle(thumbs[index]!).boxShadow).not.toBe("none");
        }
      }
    } finally {
      document.documentElement.classList.toggle("dark", wasDark);
    }
  });

  it("keeps a checked thumb distinct from the dark page on a bright primary track", async () => {
    const wasDark = document.documentElement.classList.contains("dark");
    document.documentElement.classList.add("dark");
    try {
      const view = await render(<Switch label="Alerts" defaultChecked />);
      view.host.style.setProperty("--primary", "rgb(149 140 255)");
      view.host.style.setProperty("--primary-foreground", "black");
      const track = rgb(getComputedStyle(view.track).backgroundColor);
      const thumb = rgb(getComputedStyle(view.thumb).backgroundColor);
      expect(contrast(thumb, track)).toBeGreaterThanOrEqual(3);
      expect(contrast(thumb, rgb(themeColor("--background")))).toBeGreaterThanOrEqual(1.5);
    } finally {
      document.documentElement.classList.toggle("dark", wasDark);
    }
  });

  it("keeps a dark-theme checked thumb at 3:1 across the primary lightness range", async () => {
    const wasDark = document.documentElement.classList.contains("dark");
    document.documentElement.classList.add("dark");
    try {
      const view = await render(<Switch label="Alerts" defaultChecked />);
      const colors: [number, number, number][] = Array.from({ length: 256 }, (_, channel) => [channel, channel, channel]);
      for (const r of [0, 51, 102, 153, 204, 255]) {
        for (const g of [0, 51, 102, 153, 204, 255]) {
          for (const b of [0, 51, 102, 153, 204, 255]) colors.push([r, g, b]);
        }
      }
      for (const color of colors) {
        const foreground = contrast(color, [255, 255, 255]) >= contrast(color, [0, 0, 0]) ? "white" : "black";
        view.host.style.setProperty("--primary", `rgb(${color.join(" ")})`);
        view.host.style.setProperty("--primary-foreground", foreground);
        const track = rgb(getComputedStyle(view.track).backgroundColor);
        const thumb = rgb(getComputedStyle(view.thumb).backgroundColor);
        expect(contrast(thumb, track), `primary ${color.join(" ")}`).toBeGreaterThanOrEqual(3);
      }
    } finally {
      document.documentElement.classList.toggle("dark", wasDark);
    }
  });

  it("keeps the thumb distinct from its track on the first frame of either change", async () => {
    const wasDark = document.documentElement.classList.contains("dark");
    try {
      for (const dark of [false, true]) {
        document.documentElement.classList.toggle("dark", dark);
        for (const checked of [false, true]) {
          const view = await render(<Switch label="Alerts" checked={!checked} readOnly />);
          await settled(view.track);
          await view.rerender(<Switch label="Alerts" checked={checked} readOnly />);
          for (const animation of view.track.getAnimations()) {
            animation.pause();
            animation.currentTime = 0;
          }
          const track = getComputedStyle(view.track).backgroundColor;
          const thumb = getComputedStyle(view.thumb).backgroundColor;
          expect(contrast(rgb(thumb, track), rgb(track)), `${dark ? "dark" : "light"} ${checked ? "on" : "off"}`).toBeGreaterThanOrEqual(3);
        }
      }
    } finally {
      document.documentElement.classList.toggle("dark", wasDark);
    }
  });

  it("draws the off hairline 1px, and 2px with more contrast, with the thumb in the same place", async () => {
    const { track, thumb } = await render(<Switch label="Wi-Fi" />);
    await settled(thumb);
    const place = () => {
      const trackBox = track.getBoundingClientRect();
      const thumbBox = thumb.getBoundingClientRect();
      return [thumbBox.left - trackBox.left, thumbBox.top - trackBox.top, trackBox.width, trackBox.height];
    };
    expect(getComputedStyle(track).borderTopWidth).toBe("1px");
    const rest = place();
    try {
      await commands.emulateMedia({ contrast: "more" });
      // WebKit hasn't always applied the emulated media by the next statement (#3518): poll instead of reading once.
      await expect.poll(() => getComputedStyle(track).borderTopWidth).toBe("2px");
      expect(place()).toEqual(rest);
    } finally {
      await commands.emulateMedia({ contrast: "no-preference" });
    }
    await expect.poll(() => getComputedStyle(track).borderTopWidth).toBe("1px");
  });

  it("fills the track with the primary color and moves the thumb to the end when on", async () => {
    const { track, thumb } = await render(<Switch label="Wi-Fi" />);
    const offLeft = thumb.getBoundingClientRect().left - track.getBoundingClientRect().left;
    await userEvent.click(track);
    await settled(thumb);
    expect(getComputedStyle(track).backgroundColor).toBe(themeColor("--primary"));
    const trackBox = track.getBoundingClientRect();
    const thumbBox = thumb.getBoundingClientRect();
    expect(thumbBox.left - trackBox.left).toBeGreaterThan(offLeft);
    expect(trackBox.right - thumbBox.right).toBeCloseTo(offLeft, 0);
  });

  it("draws its thumb with no backdrop filter, which slowed every large repaint in WebKit without a GPU", async () => {
    const { track, thumb } = await render(<Switch label="Wi-Fi" />);
    const backdrop = () => getComputedStyle(thumb).getPropertyValue("backdrop-filter") || getComputedStyle(thumb).getPropertyValue("-webkit-backdrop-filter");
    expect(backdrop()).toBe("none");
    expect(getComputedStyle(thumb).backgroundImage).toBe("none");
    await userEvent.click(track);
    await settled(thumb);
    expect(backdrop()).toBe("none");
    expect(getComputedStyle(thumb).backgroundImage).toBe("none");
  });

  it("widens the thumb toward its travel while the pointer is down", async () => {
    const { track, thumb } = await render(<Switch label="Wi-Fi" />);
    await settled(thumb);
    const rest = thumb.getBoundingClientRect();
    await commands.pointerPress({ selector: '[role="switch"]', action: "down" });
    await settled(thumb);
    const pressed = thumb.getBoundingClientRect();
    expect(pressed.width).toBeGreaterThan(rest.width);
    // Off, it travels right: the left edge stays and the thumb grows to the right.
    expect(pressed.left).toBeCloseTo(rest.left, 0);
    await commands.pointerPress({ selector: '[role="switch"]', action: "up" });
    await settled(thumb);
    expect(track.getAttribute("aria-checked")).toBe("true");

    // On, it travels left: the right edge stays and the thumb grows to the left.
    const on = thumb.getBoundingClientRect();
    expect(on.width).toBeCloseTo(rest.width, 0);
    await commands.pointerPress({ selector: '[role="switch"]', action: "down" });
    await settled(thumb);
    const pressedOn = thumb.getBoundingClientRect();
    expect(pressedOn.width).toBeGreaterThan(on.width);
    expect(pressedOn.right).toBeCloseTo(on.right, 0);
    await commands.pointerPress({ selector: '[role="switch"]', action: "up" });
  });

  it("stretches by scaling and slides on translate, never by animating its width, with one timing for both", async () => {
    const { thumb } = await render(<Switch label="Wi-Fi" />);
    const style = getComputedStyle(thumb);
    expect(style.transitionProperty).toBe("translate, scale");
    expect(style.transitionDuration).toBe("0.16s, 0.16s");
    expect(style.transitionTimingFunction).toBe("cubic-bezier(0.23, 1, 0.32, 1), cubic-bezier(0.23, 1, 0.32, 1)");
    const width = style.width;
    await commands.pointerPress({ selector: '[role="switch"]', action: "down" });
    try {
      await expect.poll(() => Number.parseFloat(getComputedStyle(thumb).scale)).toBeCloseTo(1.2, 2);
      expect(getComputedStyle(thumb).width).toBe(width);
    } finally {
      await commands.pointerPress({ selector: '[role="switch"]', action: "up" });
    }
  });

  it.each([
    ["on", false],
    ["off", true],
  ] as const)("moves the thumb only toward where it is going, and stays inside the track, when a pointer turns the switch %s", async (_name, startChecked) => {
    const { track, thumb } = await render(<Switch label="Wi-Fi" defaultChecked={startChecked} />);
    await settled(thumb);
    // Both measured against the track's inner edge, in the same frame: anything that moves the whole switch on the page
    // moves track and thumb together, and is no motion of the thumb's.
    const origin = () => {
      const box = track.getBoundingClientRect();
      const style = getComputedStyle(track);
      const left = Number.parseFloat(style.borderLeftWidth);
      return { at: box.left + left, width: box.width - left - Number.parseFloat(style.borderRightWidth) };
    };
    const edges = () => {
      const box = thumb.getBoundingClientRect();
      const { at } = origin();
      // What the thumb's style says beside where it is drawn, so a failure tells a stale read from a real move.
      const style = getComputedStyle(thumb);
      const animations = thumb.getAnimations();
      const running = animations.map((a) => `${a instanceof CSSTransition ? a.transitionProperty : "animation"}@${Math.round(Number(a.currentTime ?? -1))}`);
      // Whether every transition still running ends within its last 2 ms, where the curve has all but arrived.
      const ending = animations.length > 0 && animations.every((a) => Number(a.effect?.getComputedTiming().endTime) - Number(a.currentTime ?? 0) <= 2);
      return { left: box.left - at, right: box.right - at, at, ending, style: `${style.translate}/${style.scale}${running.length ? ` [${running.join(" ")}]` : ""}` };
    };
    const direction = startChecked ? -1 : 1;
    const samples: ReturnType<typeof edges>[] = [];
    await commands.pointerPress({ selector: '[role="switch"]', action: "down" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const pressed = edges();
    let sampling = true;
    const sample = () => {
      samples.push(edges());
      if (sampling) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    await commands.pointerPress({ selector: '[role="switch"]', action: "up" });
    await new Promise((resolve) => setTimeout(resolve, 400));
    sampling = false;
    await settled(thumb);
    const read = [pressed, ...samples, edges()];
    // In WebKit the frame a transition finishes in (at 159 ms of 160) now and then reports the style of a moment early in
    // the slide, and the next frame is at rest. Within its last 2 ms the ease-out curve is within a tenth of a pixel of
    // where it is going, so leaving those frames out loses no motion, and the frames at rest are still checked.
    const stale = (frame: (typeof read)[number]) => frame.ending;
    const frames = read.filter((frame) => !stale(frame));
    const bounds = { left: 0, right: origin().width };
    for (const frame of frames) {
      expect(frame.left).toBeGreaterThanOrEqual(bounds.left - 0.5);
      expect(frame.right).toBeLessThanOrEqual(bounds.right + 0.5);
    }
    // Neither edge ever moves against the direction of travel by more than a pixel.
    // The frames, with where the track was on the page, so a failure says whether the thumb or the page moved.
    const seen = read.map((f) => `${f.left.toFixed(1)}..${f.right.toFixed(1)} at ${f.at.toFixed(1)} (${f.style})${stale(f) ? " left out" : ""}`).join(", ");
    for (let index = 1; index < frames.length; index++) {
      expect((frames[index]!.left - frames[index - 1]!.left) * direction, seen).toBeGreaterThanOrEqual(-1);
      expect((frames[index]!.right - frames[index - 1]!.right) * direction, seen).toBeGreaterThanOrEqual(-1);
    }
    expect(track.getAttribute("aria-checked")).toBe(String(!startChecked));
  });

  it("does not stretch or slide with reduced motion", async () => {
    await commands.emulateMedia({ reducedMotion: "reduce" });
    const { thumb } = await render(<Switch label="Wi-Fi" />);
    const rest = thumb.getBoundingClientRect();
    expect(getComputedStyle(thumb).transitionProperty).not.toMatch(/translate|width/);
    await commands.pointerPress({ selector: '[role="switch"]', action: "down" });
    expect(thumb.getBoundingClientRect().width).toBe(rest.width);
    await commands.pointerPress({ selector: '[role="switch"]', action: "up" });
  });

  it("does not stretch while disabled", async () => {
    const { thumb } = await render(<Switch label="Wi-Fi" disabled />);
    const rest = thumb.getBoundingClientRect();
    await commands.pointerPress({ selector: '[role="switch"]', action: "down" });
    await settled(thumb);
    expect(thumb.getBoundingClientRect().width).toBe(rest.width);
    await commands.pointerPress({ selector: '[role="switch"]', action: "up" });
  });

  it("keeps its fixed sizes at a compact --spacing: the 36 by 20 track, the 16px thumb and its 16px travel", async () => {
    await page.viewport(1280, 800);
    const { host, track, thumb } = await render(<Switch label="Wi-Fi" defaultChecked />);
    const sizes = () => {
      const trackStyle = getComputedStyle(track);
      return [trackStyle.width, trackStyle.height, getComputedStyle(thumb).width].map((px) => parseFloat(px));
    };
    expect(sizes()).toEqual([expect.closeTo(36), expect.closeTo(20), expect.closeTo(16)]);
    host.style.setProperty("--spacing", "0.2rem");
    expect(sizes()).toEqual([expect.closeTo(36), expect.closeTo(20), expect.closeTo(16)]);
    await expect.poll(() => thumb.getAnimations().length).toBe(0);
    expect(parseFloat(getComputedStyle(thumb).translate)).toBeCloseTo(16);
  });

  it("steps down to desktop size with a fine pointer from sm, centered on the label's first line", async () => {
    await page.viewport(1280, 800);
    const { track, label } = await render(<Switch label="Wi-Fi" />);
    expect(track.getBoundingClientRect().height).toBe(20);
    expect(getComputedStyle(label).fontSize).toBe("14px");
    const center = track.getBoundingClientRect().top + 10 - label.closest("[data-ouro-label]")!.getBoundingClientRect().top;
    expect(center).toBeCloseTo(parseFloat(getComputedStyle(label).lineHeight) / 2, 0);
  });

  it("fills the track under forced colours so an on switch stays visible, telling it apart from off in light and dark", async () => {
    const fills: Record<string, { on: string; off: string }> = {};
    for (const scheme of ["light", "dark"] as const) {
      document.documentElement.classList.toggle("dark", scheme === "dark");
      await commands.emulateMedia({ forcedColors: "active" });
      try {
        const { track: off, thumb: offThumb } = await render(<Switch label="Off" />);
        const { track: on, thumb: onThumb } = await render(<Switch label="On" defaultChecked />);
        const offStyle = getComputedStyle(off);
        const onStyle = getComputedStyle(on);
        // Forced colours would otherwise drop the on track's fill to Canvas, matching the off track.
        expect(onStyle.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
        expect(onStyle.backgroundColor).not.toBe(offStyle.backgroundColor);
        expect(contrast(rgb(getComputedStyle(offThumb).backgroundColor, offStyle.backgroundColor), rgb(offStyle.backgroundColor))).toBeGreaterThanOrEqual(3);
        expect(contrast(rgb(getComputedStyle(onThumb).backgroundColor, onStyle.backgroundColor), rgb(onStyle.backgroundColor))).toBeGreaterThanOrEqual(3);
        fills[scheme] = { on: onStyle.backgroundColor, off: offStyle.backgroundColor };
      } finally {
        await commands.emulateMedia({ forcedColors: "none" });
        document.documentElement.classList.remove("dark");
      }
      await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    }
    expect(fills.light).toBeDefined();
    expect(fills.dark).toBeDefined();
  });

  it("keeps the off switch visible when Canvas and button colours use different pairs", async () => {
    const wasDark = document.documentElement.classList.contains("dark");
    const sheet = document.createElement("style");
    try {
      await commands.emulateMedia({ forcedColors: "active" });
      const palette: Record<string, string> = {
        canvas: "rgb(255, 255, 255)",
        canvastext: "rgb(0, 0, 0)",
        buttonface: "rgb(0, 0, 0)",
        buttontext: "rgb(255, 255, 255)",
      };
      const css = pageCss();
      const simulated = css.replace(/:\s*(CanvasText|Canvas|ButtonText|ButtonFace)(?=\s*[;}])/gi, (_match, name: string) => `: ${palette[name.toLowerCase()]}`);
      expect(simulated).not.toBe(css);
      sheet.textContent = simulated;
      document.head.append(sheet);
      for (const dark of [false, true]) {
        document.documentElement.classList.toggle("dark", dark);
        const { host, track, thumb } = await render(<Switch label="Off" />);
        host.style.forcedColorAdjust = "none";
        const fill = rgb(getComputedStyle(track).backgroundColor);
        expect(contrast(fill, rgb(getComputedStyle(track).borderTopColor))).toBeGreaterThanOrEqual(3);
        expect(contrast(fill, rgb(getComputedStyle(thumb).backgroundColor))).toBeGreaterThanOrEqual(3);
      }
    } finally {
      sheet.remove();
      document.documentElement.classList.toggle("dark", wasDark);
      await commands.emulateMedia({ forcedColors: "none" });
    }
  });
});

/** The properties of the thumb's transitions, as each starts. */
function watchSlides(thumb: Element): string[] {
  const slides: string[] = [];
  thumb.addEventListener("transitionrun", (event) => slides.push((event as TransitionEvent).propertyName));
  return slides;
}
/** Two frames, by which a transition the last change started has run. */
const frames = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
/** Where the thumb's left edge is drawn, from the track's. */
const place = (track: Element, thumb: Element) => thumb.getBoundingClientRect().left - track.getBoundingClientRect().left;
/**
 * Where the thumb is drawn at each change of the switch's state, read as the change lands and before any frame: a thumb
 * that slides is still where it started, and one that lands is where it is going.
 */
function watchLandings(track: Element, thumb: Element): number[] {
  const places: number[] = [];
  const observer = new MutationObserver(() => places.push(place(track, thumb)));
  observer.observe(track, { attributeFilter: ["aria-checked"] });
  return places;
}
/** Where the thumb rests off and on, read from settled switches. */
async function restingPlaces(): Promise<{ off: number; on: number }> {
  const [off, on] = [await render(<Switch label="Off" />), await render(<Switch label="On" defaultChecked />)];
  await Promise.all([settled(off.thumb), settled(on.thumb)]);
  return { off: place(off.track, off.thumb), on: place(on.track, on.thumb) };
}

/** A switch whose change arrives 100 ms after it is asked for, as a setting saved to a server does. */
function Delayed() {
  const [on, setOn] = useState(false);
  return <Switch label="Wi-Fi" checked={on} onCheckedChange={(next) => setTimeout(() => setOn(next), 100)} />;
}

/** A switch beside a button that flips it, whose pointer press stops on its way up the page. */
function FlippedElsewhere() {
  const [on, setOn] = useState(false);
  return (
    <>
      <Switch label="Wi-Fi" checked={on} onCheckedChange={setOn} />
      <button type="button" onPointerDown={(event) => event.stopPropagation()} onClick={() => setOn((was) => !was)}>
        Flip
      </button>
    </>
  );
}

describe("Switch turned by a key", () => {
  it.each([
    ["Space", "no-preference", " "],
    ["Enter", "no-preference", "{Enter}"],
    ["Space", "reduce", " "],
  ] as const)("lands the thumb on the frame %s turns it, with nothing sliding (%s motion)", async (_name, reducedMotion, key) => {
    await commands.emulateMedia({ reducedMotion });
    const rest = await restingPlaces();
    const { track, thumb } = await render(<Switch label="Wi-Fi" />);
    await settled(thumb);
    const slides = watchSlides(thumb);
    const landings = watchLandings(track, thumb);
    track.focus();
    await userEvent.keyboard(key);
    await frames();
    expect(track.getAttribute("aria-checked")).toBe("true");
    expect(landings).toHaveLength(1);
    expect(landings[0]).toBeCloseTo(rest.on, 0);
    expect(place(track, thumb)).toBeCloseTo(rest.on, 0);
    // A held Space stretches the thumb as press feedback; it never slides.
    expect(slides).not.toContain("translate");
    expect(thumb.getAnimations()).toEqual([]);
  });

  it("lands at once both ways when keys turn it on and straight back off", async () => {
    const rest = await restingPlaces();
    const { track, thumb } = await render(<Switch label="Wi-Fi" />);
    await settled(thumb);
    const slides = watchSlides(thumb);
    const landings = watchLandings(track, thumb);
    track.focus();
    await userEvent.keyboard("  ");
    await frames();
    expect(track.getAttribute("aria-checked")).toBe("false");
    expect(landings.map(Math.round)).toEqual([rest.on, rest.off].map(Math.round));
    expect(slides).not.toContain("translate");
  });

  it("lands at once when the change a key asked for arrives later, as a saved setting's does", async () => {
    const rest = await restingPlaces();
    const { track, thumb } = await render(<Delayed />);
    await settled(thumb);
    const slides = watchSlides(thumb);
    const landings = watchLandings(track, thumb);
    track.focus();
    await userEvent.keyboard(" ");
    await expect.poll(() => track.getAttribute("aria-checked")).toBe("true");
    await frames();
    expect(landings).toHaveLength(1);
    expect(landings[0]).toBeCloseTo(rest.on, 0);
    expect(slides).not.toContain("translate");
  });

  it("slides again for a pointer after a key has turned it, on the track and on its label", async () => {
    const { track, thumb, label } = await render(<Switch label="Wi-Fi" />);
    await settled(thumb);
    track.focus();
    await userEvent.keyboard(" ");
    const slides = watchSlides(thumb);
    await userEvent.click(track);
    await frames();
    expect(track.getAttribute("aria-checked")).toBe("false");
    expect(slides).toContain("translate");
    await settled(thumb);
    track.focus();
    await userEvent.keyboard(" ");
    await frames();
    slides.length = 0;
    await userEvent.click(label);
    await frames();
    expect(track.getAttribute("aria-checked")).toBe("false");
    expect(slides).toContain("translate");
  });

  it("slides again after a key once a pointer presses elsewhere, even where the press stops on its way up", async () => {
    const { host, track, thumb } = await render(<FlippedElsewhere />);
    await settled(thumb);
    track.focus();
    await userEvent.keyboard(" ");
    expect(track.getAttribute("aria-checked")).toBe("true");
    const slides = watchSlides(thumb);
    await userEvent.click(host.querySelector("button:not([role])")!);
    await frames();
    expect(track.getAttribute("aria-checked")).toBe("false");
    expect(slides).toContain("translate");
  });

  it("lands a key's turn though the mouse moves between Space going down and coming up", async () => {
    const rest = await restingPlaces();
    const { track, thumb, label } = await render(<Switch label="Wi-Fi" />);
    await settled(thumb);
    const slides = watchSlides(thumb);
    const landings = watchLandings(track, thumb);
    track.focus();
    await userEvent.keyboard("[Space>]");
    await userEvent.hover(label);
    await userEvent.hover(track);
    await userEvent.keyboard("[/Space]");
    await frames();
    expect(track.getAttribute("aria-checked")).toBe("true");
    expect(landings).toHaveLength(1);
    expect(landings[0]).toBeCloseTo(rest.on, 0);
    expect(slides).not.toContain("translate");
  });

  it("lands the change a key asked for though the mouse moves before it arrives", async () => {
    const rest = await restingPlaces();
    const { track, thumb, label } = await render(<Delayed />);
    await settled(thumb);
    const slides = watchSlides(thumb);
    const landings = watchLandings(track, thumb);
    track.focus();
    await userEvent.keyboard(" ");
    await userEvent.hover(label);
    await userEvent.hover(track);
    await expect.poll(() => track.getAttribute("aria-checked")).toBe("true");
    await frames();
    expect(landings).toHaveLength(1);
    expect(landings[0]).toBeCloseTo(rest.on, 0);
    expect(slides).not.toContain("translate");
  });

  it("lands a change from elsewhere at once after any key, though the mouse moves, and slides it again once a pointer presses", async () => {
    const view = await render(<Switch label="Wi-Fi" checked={false} onCheckedChange={() => {}} />);
    await settled(view.thumb);
    const rest = await restingPlaces();
    const slides = watchSlides(view.thumb);
    const landings = watchLandings(view.track, view.thumb);
    view.track.focus();
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.hover(view.track);
    await userEvent.hover(view.label);
    await view.rerender(<Switch label="Wi-Fi" checked onCheckedChange={() => {}} />);
    await frames();
    expect(landings).toHaveLength(1);
    expect(landings[0]).toBeCloseTo(rest.on, 0);
    expect(slides).not.toContain("translate");
    await userEvent.click(view.label);
    await view.rerender(<Switch label="Wi-Fi" checked={false} onCheckedChange={() => {}} />);
    await frames();
    expect(slides).toContain("translate");
  });

  it("adds no listener of its own however often a key turns it, so none is left when it goes", async () => {
    const { track, thumb } = await render(<Switch label="Wi-Fi" />);
    await settled(thumb);
    const added = vi.spyOn(track.ownerDocument, "addEventListener");
    track.focus();
    await userEvent.keyboard("   ");
    expect(track.getAttribute("aria-checked")).toBe("true");
    await act(async () => roots.at(-1)!.unmount());
    // What a switch would listen for to tell a key's turn from a pointer's.
    expect(added.mock.calls.map(([type]) => type).filter((type) => /^(pointer|key|mouse)/.test(type))).toEqual([]);
  });
});

describe("Switch development messages", () => {
  const messages = () => warn.mock.calls.map((call: unknown[]) => String(call[0]));

  it("names the real prop for guessed ones", async () => {
    const guesses = {
      onChange: () => {},
      isChecked: true,
      defaultValue: true,
      errorMessage: "Required.",
      isDisabled: true,
    } as unknown as Partial<SwitchProps>;
    await render(<Switch label="Wi-Fi" {...guesses} />);
    expect(messages()).toEqual([
      '[ouro-ui] Switch: errorMessage is not a prop. Fix: <Switch error="Required.">.',
      "[ouro-ui] Switch: isDisabled is not a prop. Fix: <Switch disabled>.",
      "[ouro-ui] Switch: onChange is not a prop; onCheckedChange gets the new state. Fix: <Switch onCheckedChange={(checked) => setOn(checked)}>.",
      "[ouro-ui] Switch: isChecked is not a prop. Fix: <Switch checked={true}>.",
      "[ouro-ui] Switch: defaultValue is not a prop; a switch starts on with defaultChecked. Fix: <Switch defaultChecked>.",
    ]);
  });

  it("names Switch for a missing label", async () => {
    const { root } = await render(<Switch {...({} as SwitchProps)} />);
    expect(root.getAttribute("data-ouro")).toBe("switch");
    expect(messages()).toContain('[ouro-ui] Switch: label is missing, so the control has no name. Fix: <Switch label="Email" hideLabel> to hide a label you still need.');
  });

  it("warns when checked has no onCheckedChange", async () => {
    await render(<Switch label="Wi-Fi" checked />);
    expect(messages()).toEqual([
      "[ouro-ui] Switch: checked without onCheckedChange never changes. Fix: <Switch checked={on} onCheckedChange={setOn}>, or defaultChecked.",
    ]);
  });

  it("has no messages for valid props", async () => {
    await render(<Switch label="Wi-Fi" name="wifi" value="on" description="Faster." error="Required." required defaultChecked readOnly className="mt-4" />);
    expect(messages()).toEqual([]);
  });
});

describe("Switch on the server", () => {
  const node = <Switch label="Backups" name="backups" description="Every night." error="Turn on backups." defaultChecked />;

  it("renders the name, description, error and state in the server HTML", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const doc = new DOMParser().parseFromString(renderToString(node), "text/html");
    const track = doc.querySelector('[role="switch"]')!;
    expect(describedBy(track).map((id) => doc.getElementById(id)!.textContent)).toEqual(["Every night.", "Turn on backups."]);
    expect(doc.getElementById(track.getAttribute("aria-labelledby")!)!.textContent).toBe("Backups");
    expect(track.getAttribute("aria-checked")).toBe("true");
    expect(track.getAttribute("aria-invalid")).toBe("true");
    // The label's `for` names the track, not the hidden input, so the label finds one control.
    expect(doc.querySelector(`label[for="${track.id}"]`)!.textContent).toBe("Backups");
    expect(doc.querySelector<HTMLInputElement>('input[name="backups"]')!.id).toBe("");
    expect(error).not.toHaveBeenCalled();
  });

  it("hydrates with the same ids and no hydration warning", async () => {
    const host = document.createElement("div");
    host.innerHTML = renderToString(node);
    document.body.append(host);
    mounted.push(host);
    const snapshot = () =>
      [...host.querySelectorAll("*")].map((el) => [
        el.tagName,
        el.id,
        el.getAttribute("for"),
        el.getAttribute("aria-labelledby"),
        el.getAttribute("aria-hidden") === "true" ? null : el.getAttribute("aria-describedby"),
      ]);
    const before = snapshot();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const recoverable = vi.fn();
    let root!: Root;
    await act(async () => {
      root = hydrateRoot(host, node, { onRecoverableError: recoverable });
    });
    roots.push(root);
    expect(snapshot()).toEqual(before);
    expect(recoverable).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    const track = host.querySelector<HTMLElement>('[role="switch"]')!;
    await userEvent.click(track);
    expect(track.getAttribute("aria-checked")).toBe("false");
  });
});

describe("Switch under a parent's spacing", () => {
  it("keeps the 16px that space-y-4 puts between the Switch and the button below it", async () => {
    // The parent's rule has zero specificity, so a margin class on the root would beat it.
    const { host } = await render(
      <div className="space-y-4">
        <Switch label="Wi-Fi" />
        <Button>Save</Button>
      </div>,
    );
    const root = host.querySelector<HTMLElement>('[data-ouro="switch"]')!;
    const button = host.querySelector<HTMLElement>('[data-ouro="button"]')!;
    expect(getComputedStyle(root).marginBottom).toBe("16px");
    expect(Math.abs(button.getBoundingClientRect().top - root.getBoundingClientRect().bottom - 16)).toBeLessThanOrEqual(1);
  });
});

describe("Switch corners under the squircle polyfill's bridge", () => {
  it("keeps a round track and thumb when an unlayered bridge reads --corner-shape, as the polyfill's does", async () => {
    // The polyfill's stylesheet is unlayered, so it beats a layered corner-shape; the shape has to come through --corner-shape.
    const bridge = document.createElement("style");
    bridge.textContent = ":where(*){corner-shape:var(--corner-shape,round)}";
    document.head.append(bridge);
    try {
      const { track, thumb } = await render(<Switch label="Wi-Fi" />);
      expect(getComputedStyle(track).getPropertyValue("--corner-shape")).toBe("round");
      expect(getComputedStyle(thumb).getPropertyValue("--corner-shape")).toBe("round");
      expect(getComputedStyle(track).getPropertyValue("corner-shape")).toBe("superellipse(1)");
      expect(getComputedStyle(thumb).getPropertyValue("corner-shape")).toBe("superellipse(1)");
    } finally {
      bridge.remove();
    }
  });

});

describe("Switch in a row", () => {
  it("with a hidden label is as wide as its track, so it lines up with the end of a row", async () => {
    const { root, track } = await render(<div style={{ display: "flex", justifyContent: "flex-end" }}><Switch label="Wi-Fi" hideLabel /></div>);
    expect(root.getBoundingClientRect().width).toBeCloseTo(track.getBoundingClientRect().width, 1);
  });

  it("merges a given aria-describedby with its own description, each id once, and passes an accessibility audit", async () => {
    const { host, track } = await render(
      <>
        <p id="hint">Applies at once.</p>
        <Switch label="Wi-Fi" description="Uses the router." aria-describedby="hint hint" />
      </>,
    );
    const ids = describedBy(track);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(ids).toContain("hint");
    expect(host.querySelector(`#${CSS.escape(ids.find((id) => id !== "hint")!)}`)!.textContent).toBe("Uses the router.");
    expect(describeFindings(await audit({ include: [host] }))).toBe("");
  });

  it("reads ids split by any whitespace, and adds no id when none is given", async () => {
    const { track } = await render(
      <>
        <p id="a">A</p>
        <p id="b">B</p>
        <p id="c">C</p>
        <Switch label="Wi-Fi" aria-describedby={" a\tb\n c  a "} />
      </>,
    );
    expect(describedBy(track)).toEqual(["a", "b", "c"]);
    expect(track.getAttribute("aria-describedby")).toBe("a b c");
    const none = await render(<Switch label="Bluetooth" />);
    expect(none.track.hasAttribute("aria-describedby")).toBe(false);
  });
});
