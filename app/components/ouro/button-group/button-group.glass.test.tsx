import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { commands } from "vitest/browser";
import { Button } from "~/components/ouro/button/button";
import { ButtonGroup } from "~/components/ouro/button-group/button-group";
import { act } from "~/lib/ouro/testing/act";
import { contrastRatio } from "~/lib/ouro/testing/color";

let root: Root | undefined;
let host: HTMLElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
});

async function mount(glass: boolean | "sm" = true) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <ButtonGroup label="History" glass={glass}>
        <Button variant="plain" aria-label="Back">
          B
        </Button>
        <Button variant="plain" aria-label="Forward">
          F
        </Button>
      </ButtonGroup>,
    ),
  );
  const group = host.querySelector<HTMLElement>('[data-ouro="button-group"]')!;
  return { group, buttons: [...group.querySelectorAll<HTMLElement>('[data-ouro="button"]')] };
}

describe("ButtonGroup glass", () => {
  it("is one capsule 40px tall with a rim, and its buttons sit flat inside it", async () => {
    const { group, buttons } = await mount();
    const style = getComputedStyle(group);
    expect(group.getBoundingClientRect().height).toBe(40);
    expect(parseFloat(style.borderTopLeftRadius)).toBeGreaterThanOrEqual(20);
    expect(parseFloat(style.borderTopWidth)).toBe(1);
    expect(style.backdropFilter).toContain("blur");
    expect(style.boxShadow).not.toBe("none");
    expect(style.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    for (const button of buttons) {
      const own = getComputedStyle(button);
      const lengths = own.boxShadow.replace(/rgba?\([^)]*\)/g, "").match(/-?\d+(?:\.\d+)?px/g) ?? [];
      expect(lengths.every((length) => parseFloat(length) === 0)).toBe(true);
      expect(own.backdropFilter).toBe("none");
      expect(button.getBoundingClientRect().height).toBeCloseTo(38, 0);
    }
    expect(parseFloat(getComputedStyle(buttons[0]!).borderStartStartRadius)).toBeGreaterThanOrEqual(19);
    expect(parseFloat(getComputedStyle(buttons[1]!).borderEndEndRadius)).toBeGreaterThanOrEqual(19);
    expect(parseFloat(getComputedStyle(buttons[0]!).borderEndEndRadius)).toBe(0);
  });

  it("is 36px tall for glass sm, and its buttons fit inside its rim", async () => {
    const { group } = await mount("sm");
    const box = group.getBoundingClientRect();
    expect(box.height).toBe(36);
    // A button's fill (a hover or a press) never shows past the capsule's rim.
    for (const button of group.querySelectorAll("button")) {
      const own = button.getBoundingClientRect();
      expect(own.height).toBeCloseTo(34, 0);
      expect(own.top).toBeGreaterThanOrEqual(box.top + 1 - 0.01);
      expect(own.bottom).toBeLessThanOrEqual(box.bottom - 1 + 0.01);
    }
  });

  it("draws a divider between the buttons", async () => {
    const { buttons } = await mount();
    expect(getComputedStyle(buttons[1]!, "::after").width).toBe("1px");
  });

  it("is solid and unblurred under more contrast", async () => {
    await commands.emulateMedia({ contrast: "more" });
    try {
      const { group } = await mount();
      expect(getComputedStyle(group).backdropFilter).toBe("none");
      expect(getComputedStyle(group).backgroundColor).toMatch(/^rgb\(/);
    } finally {
      await commands.emulateMedia({ contrast: "no-preference" });
    }
  });

  it("keeps its glass Button text readable on the group surface in light and dark", async () => {
    const wasDark = document.documentElement.classList.contains("dark");
    await commands.emulateMedia({ contrast: "more" });
    try {
      const { group } = await mount();
      await act(async () => root!.render(
        <ButtonGroup label="History" glass>
          <Button variant="glass" tone="secondary">Back</Button>
          <Button variant="glass" tone="secondary">Forward</Button>
        </ButtonGroup>,
      ));
      const buttons = [...group.querySelectorAll<HTMLElement>('[data-ouro="button"]')];
      for (const dark of [false, true]) {
        document.documentElement.classList.toggle("dark", dark);
        const groupStyle = getComputedStyle(group);
        const buttonStyle = getComputedStyle(buttons[0]!);
        expect(buttonStyle.backgroundColor).toBe("rgba(0, 0, 0, 0)");
        expect(contrastRatio(buttonStyle.color, groupStyle.backgroundColor), dark ? "dark" : "light").toBeGreaterThanOrEqual(4.5);
      }
    } finally {
      document.documentElement.classList.toggle("dark", wasDark);
      await commands.emulateMedia({ contrast: "no-preference" });
    }
  });
});
