import { afterEach, describe, expect, it, vi } from "vitest";
import { pageThemeColor, scheduleThemeColor, syncThemeColor } from "~/lib/ouro/theme-color";

const root = document.documentElement;
let added: Element[] = [];

function addMeta(attributes: Record<string, string>): HTMLMetaElement {
  const meta = document.createElement("meta");
  for (const [key, value] of Object.entries(attributes)) meta.setAttribute(key, value);
  document.head.append(meta);
  added.push(meta);
  return meta;
}

function addStyle(css: string): HTMLStyleElement {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  added.push(style);
  return style;
}

const managedMeta = () => document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"][data-ouro-theme-color]');

afterEach(() => {
  vi.restoreAllMocks();
  for (const element of added) element.remove();
  added = [];
  for (const meta of document.head.querySelectorAll('meta[name="theme-color"]')) meta.remove();
  root.style.removeProperty("--background");
  root.style.removeProperty("--paper");
  document.body.style.removeProperty("background-color");
});

describe("syncThemeColor", () => {
  it("sets a managed theme-color meta from --background and disables static metas", () => {
    const light = addMeta({ name: "theme-color", content: "#fdfcf9", media: "(prefers-color-scheme: light)" });
    const dark = addMeta({ name: "theme-color", content: "#0d0d10", media: "(prefers-color-scheme: dark)" });
    document.body.style.backgroundColor = "rgb(1, 2, 3)";
    root.style.setProperty("--background", "#ABC");
    expect(syncThemeColor()).toBe("#aabbcc");
    const managed = managedMeta();
    expect(managed).not.toBeNull();
    expect(managed!.getAttribute("data-ouro-theme-color")).toBe("");
    expect(managed!.getAttribute("media")).toBeNull();
    expect(managed!.content).toBe("#aabbcc");
    expect(light.getAttribute("media")).toBe("not all");
    expect(dark.getAttribute("media")).toBe("not all");

    // Reuses the same managed meta on subsequent updates.
    root.style.setProperty("--background", "#123456");
    expect(syncThemeColor()).toBe("#123456");
    expect(document.head.querySelectorAll('meta[name="theme-color"][data-ouro-theme-color]')).toHaveLength(1);
    expect(managedMeta()).toBe(managed);
    expect(managed!.getAttribute("media")).toBeNull();
    expect(managed!.content).toBe("#123456");
  });

  it("parses rgb(), rgba(), clamping and modern CSS color functions into #rrggbb", () => {
    // Keep body's own background distinct so --background resolution is verified directly.
    document.body.style.backgroundColor = "rgb(1, 2, 3)";

    root.style.setProperty("--background", "rgb(10, 20, 30)");
    expect(syncThemeColor()).toBe("#0a141e");

    root.style.setProperty("--background", "rgba(300, 12.6, 0, 0.8)");
    expect(syncThemeColor()).toBe("#ff0d00");

    root.style.setProperty("--background", "oklch(0.145 0 0)");
    expect(syncThemeColor()).toBe("#0a0a0a");
    expect(document.head.querySelector("span")).toBeNull();

    root.style.setProperty("--paper", "rgb(230, 246, 244)");
    root.style.setProperty("--background", "var(--paper)");
    expect(syncThemeColor()).toBe("#e6f6f4");

    root.style.setProperty("--background", "color-mix(in srgb, #ffffff 50%, #000000)");
    expect(syncThemeColor()).toBe("#808080");
  });

  it("resolves sRGB hex and rgb() tokens directly without canvas or probe resolution (jsdom safe)", () => {
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    document.body.style.backgroundColor = "transparent";

    // Simulate an environment where probe getComputedStyle cannot resolve var(--background).
    let token = "  #ABC  ";
    vi.spyOn(window, "getComputedStyle").mockImplementation((el) => {
      if (el === root) return { getPropertyValue: () => token } as unknown as CSSStyleDeclaration;
      return { backgroundColor: "" } as unknown as CSSStyleDeclaration;
    });
    expect(syncThemeColor()).toBe("#aabbcc");

    token = "#123456";
    expect(syncThemeColor()).toBe("#123456");

    token = "RGB(10,20,30)";
    expect(syncThemeColor()).toBe("#0a141e");

    token = "rgba(300, 12.6, 0, 0.5)";
    expect(syncThemeColor()).toBe("#ff0d00");

    token = "rgba(10, 20, 30, 0)";
    expect(syncThemeColor()).toBeNull();
    expect(getContext).not.toHaveBeenCalled();

    token = "rgb(10, foo, 30)";
    expect(syncThemeColor()).toBeNull();

    token = "rgb(10, 20)";
    expect(syncThemeColor()).toBeNull();

    token = "not #123456";
    expect(syncThemeColor()).toBeNull();

    token = "#1234567";
    expect(syncThemeColor()).toBeNull();

    token = "x rgb(1, 2, 3)";
    expect(syncThemeColor()).toBeNull();

    token = "rgb(1, 2, 3) x";
    expect(syncThemeColor()).toBeNull();
  });

  it("falls back to body backgroundColor when --background is unset or transparent", () => {
    addStyle(":root { --background: ; }");
    document.body.style.backgroundColor = "rgb(18, 52, 86)";
    const createElement = vi.spyOn(document, "createElement");
    expect(syncThemeColor()).toBe("#123456");
    expect(createElement).not.toHaveBeenCalledWith("span");
    createElement.mockRestore();

    root.style.setProperty("--background", "rgba(0, 0, 0, 0)");
    expect(syncThemeColor()).toBe("#123456");

    root.style.setProperty("--background", "transparent");
    expect(syncThemeColor()).toBe("#123456");
  });

  it("returns null without crashing or removing static metas when no opaque background resolves", () => {
    const staticMeta = addMeta({ name: "theme-color", content: "#fdfcf9", media: "(prefers-color-scheme: light)" });
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
    vi.spyOn(window, "getComputedStyle").mockReturnValue({
      getPropertyValue: () => "",
      backgroundColor: "",
    } as unknown as CSSStyleDeclaration);
    expect(syncThemeColor()).toBeNull();
    expect(getContext).not.toHaveBeenCalled();
    expect(managedMeta()).toBeNull();
    expect(staticMeta.getAttribute("media")).toBe("(prefers-color-scheme: light)");

    vi.restoreAllMocks();
    vi.spyOn(document, "body", "get").mockReturnValue(null as unknown as HTMLElement);
    root.style.setProperty("--background", "transparent");
    expect(syncThemeColor()).toBeNull();

    vi.restoreAllMocks();
    vi.spyOn(document, "head", "get").mockReturnValue(null as unknown as HTMLHeadElement);
    expect(syncThemeColor()).toBeNull();

    vi.restoreAllMocks();
    const originalGetComputedStyle = window.getComputedStyle;
    vi.stubGlobal("getComputedStyle", undefined);
    try {
      expect(syncThemeColor()).toBeNull();
    } finally {
      vi.stubGlobal("getComputedStyle", originalGetComputedStyle);
    }
  });

  it("returns null safely when canvas 2d is unavailable or throws for non-sRGB colors", () => {
    root.style.setProperty("--background", "oklch(0.5 0.1 200)");
    document.body.style.backgroundColor = "transparent";
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    expect(syncThemeColor()).toBeNull();

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => {
      throw new Error("no canvas");
    });
    expect(syncThemeColor()).toBeNull();
  });

  it("rejects invalid color tokens that paint transparent pixels", () => {
    root.style.setProperty("--background", "not-a-color");
    document.body.style.backgroundColor = "transparent";
    const original = window.getComputedStyle;
    vi.spyOn(window, "getComputedStyle").mockImplementation((el) => {
      const style = original(el);
      if (el instanceof HTMLSpanElement) {
        return { backgroundColor: "not-a-color" } as CSSStyleDeclaration;
      }
      return style;
    });
    expect(syncThemeColor()).toBeNull();
  });
});

const flushFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

describe("pageThemeColor", () => {
  it("keeps the page's colour first beside the theme's own until it is let go, and follows nothing after", async () => {
    root.style.setProperty("--background", "#112233");
    const fixed = addMeta({ name: "theme-color", content: "#fdfcf9" });
    const bar = document.createElement("header");
    bar.style.backgroundColor = "var(--background)";
    document.body.append(bar);
    added.push(bar);
    const release = pageThemeColor(bar, undefined);
    const own = document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!;
    expect(own.content).toBe("#112233");
    root.style.setProperty("--background", "#445566");
    await expect.poll(() => own.content).toBe("#445566");
    own.content = "#000000";
    expect(syncThemeColor()).toBe("#445566");
    expect(own.content).toBe("#000000");
    expect(own.getAttribute("media")).toBeNull();
    expect(fixed.getAttribute("media")).toBe("not all");
    expect(document.head.querySelectorAll('meta[name="theme-color"]')).toHaveLength(3);
    release();
    expect(own.isConnected).toBe(false);
    root.style.setProperty("--background", "#778899");
    await flushFrame();
    expect(own.content).toBe("#000000");
  });
});

describe("scheduleThemeColor", () => {
  it("syncs on the next animation frame and cancels when cleaned up", async () => {
    root.style.setProperty("--background", "#112233");
    const cancel = scheduleThemeColor();
    expect(managedMeta()).toBeNull();
    cancel();
    await flushFrame();
    expect(managedMeta()).toBeNull();

    const cleanup = scheduleThemeColor();
    await flushFrame();
    expect(managedMeta()?.content).toBe("#112233");
    cleanup();
  });
});
