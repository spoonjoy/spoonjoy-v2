import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "~/components/ouro/button/button";
import { commands } from "vitest/browser";
import { act } from "~/lib/ouro/testing/act";
import { contrastRatio } from "~/lib/ouro/testing/color";
import { pageCss } from "~/lib/ouro/testing/page-css";

let root: Root | undefined;
let host: HTMLElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
});

async function mount(node: React.ReactNode, glassSolid?: string) {
  host = document.createElement("div");
  if (glassSolid) host.style.setProperty("--ouro-glass-solid", glassSolid);
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  return host.querySelector<HTMLElement>('[data-ouro="button"]')!;
}

describe("Button glass", () => {
  it("is 40px tall, and a circle when it holds only an icon", async () => {
    const button = await mount(
      <Button variant="glass" aria-label="Back">
        <svg aria-hidden="true" viewBox="0 0 24 24" />
      </Button>,
    );
    const { width, height } = button.getBoundingClientRect();
    expect(height).toBe(40);
    expect(width).toBe(40);
  });

  it("is 36px tall at size sm, and a 36 circle when it holds only an icon, while the default stays 40", async () => {
    const icon = await mount(
      <Button variant="glass" size="sm" aria-label="Back">
        <svg aria-hidden="true" viewBox="0 0 24 24" />
      </Button>,
    );
    expect(icon.getBoundingClientRect().height).toBe(36);
    expect(icon.getBoundingClientRect().width).toBe(36);
    const labelled = await mount(
      <Button variant="glass" size="sm">
        Filters
      </Button>,
    );
    expect(labelled.getBoundingClientRect().height).toBe(36);
    const base = await mount(<Button variant="glass">Filters</Button>);
    expect(base.getBoundingClientRect().height).toBe(40);
  });

  it("holds its pressed layer while the popup it opened is open", async () => {
    const button = await mount(
      <Button variant="glass" aria-expanded="true">
        Filters
      </Button>,
    );
    // The state layer (ouro-base.css) washes the control itself by --ouro-state, which rests at 0%.
    await expect.poll(() => getComputedStyle(button).getPropertyValue("--ouro-state")).not.toBe("0%");
  });

  it("rests with no pressed layer while its popup is closed", async () => {
    const button = await mount(
      <Button variant="glass" aria-expanded="false">
        Filters
      </Button>,
    );
    expect(getComputedStyle(button).getPropertyValue("--ouro-state")).toBe("0%");
  });

  it("is a translucent capsule with a rim, rounded to the full height", async () => {
    const button = await mount(
      <Button variant="glass" aria-label="Back">
        <svg aria-hidden="true" viewBox="0 0 24 24" />
      </Button>,
    );
    const style = getComputedStyle(button);
    expect(style.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    expect(style.backgroundColor).not.toMatch(/^rgb\(/);
    expect(style.borderTopColor).not.toBe("rgba(0, 0, 0, 0)");
    expect(Number.parseFloat(style.borderTopLeftRadius)).toBeGreaterThanOrEqual(20);
  });

  it("draws solid and unblurred under more contrast", async () => {
    await commands.emulateMedia({ contrast: "more" });
    try {
      const button = await mount(<Button variant="glass">Filters</Button>);
      expect(getComputedStyle(button).backdropFilter).toBe("none");
    } finally {
      await commands.emulateMedia({ contrast: "no-preference" });
    }
  });

  it.each(["more contrast", "less transparency", "both"] as const)(
    "keeps its text readable on its solid surface in light and dark with %s",
    async (preference) => {
      const wasDark = document.documentElement.classList.contains("dark");
      const reduced = document.createElement("style");
      if (preference !== "more contrast") {
        const css = pageCss();
        reduced.textContent = css.replace(/@media ?\(prefers-reduced-transparency: ?reduce\)/g, "@media all");
        expect(reduced.textContent).not.toBe(css);
        document.head.append(reduced);
      }
      if (preference !== "less transparency") await commands.emulateMedia({ contrast: "more" });
      try {
        // The other tones are the app's own colours, which its theme answers for.
        const button = await mount(<Button variant="glass" tone="secondary">Filters</Button>);
        for (const dark of [false, true]) {
          document.documentElement.classList.toggle("dark", dark);
          const style = getComputedStyle(button);
          expect(contrastRatio(style.color, style.backgroundColor), dark ? "dark" : "light").toBeGreaterThanOrEqual(4.5);
          expect(style.backdropFilter).toBe("none");
        }
      } finally {
        reduced.remove();
        document.documentElement.classList.toggle("dark", wasDark);
        await commands.emulateMedia({ contrast: "no-preference" });
      }
    },
  );

  it("inherits a parent's glass solid under both accessibility preferences", async () => {
    const wasDark = document.documentElement.classList.contains("dark");
    const reduced = document.createElement("style");
    const css = pageCss();
    reduced.textContent = css.replace(/@media ?\(prefers-reduced-transparency: ?reduce\)/g, "@media all");
    expect(reduced.textContent).not.toBe(css);
    document.head.append(reduced);
    await commands.emulateMedia({ contrast: "more" });
    try {
      const button = await mount(<Button variant="glass">Filters</Button>, "rgb(12, 34, 56)");
      for (const dark of [false, true]) {
        document.documentElement.classList.toggle("dark", dark);
        expect(getComputedStyle(button).backgroundColor, dark ? "dark" : "light").toBe("rgb(12, 34, 56)");
      }
    } finally {
      reduced.remove();
      document.documentElement.classList.toggle("dark", wasDark);
      await commands.emulateMedia({ contrast: "no-preference" });
    }
  });

  it("fills while pressed with --ouro-glass-button-active-bg, and keeps its resting fill where the theme sets none", async () => {
    const button = await mount(<Button variant="glass">Filters</Button>);
    button.setAttribute("data-press-probe", "");
    const fill = () => getComputedStyle(button).backgroundColor;
    const rest = fill();
    const pressed = async (expected: string) => {
      await commands.pointerPress({ selector: "[data-press-probe]", action: "down" });
      try {
        await expect.poll(() => button.matches(":active")).toBe(true);
        await expect.poll(fill).toBe(expected);
      } finally {
        await commands.pointerPress({ action: "up" });
      }
    };
    await pressed(rest);
    host!.style.setProperty("--ouro-glass-button-active-bg", "rgb(12, 34, 56)");
    await pressed("rgb(12, 34, 56)");
  });
});
