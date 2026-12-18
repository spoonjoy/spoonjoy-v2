import { expect, it, onTestFinished, vi } from "vitest";
import { bootSquircle } from "~/lib/ouro/squircle-boot";

it("loads nothing where corner-shape is supported", async () => {
  const style = document.createElement("style");
  style.textContent = ":root { --sq-hosts: .sq-probe }";
  document.head.append(style);
  const host = document.body.appendChild(document.createElement("div"));
  host.className = "sq-probe";
  host.style.cssText = "width:80px;height:20px";
  const supports = vi.spyOn(CSS, "supports").mockReturnValue(true);
  bootSquircle();
  supports.mockRestore();
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  expect(host.style.getPropertyValue("--sq-m")).toBe("");
  style.remove();
  host.remove();
});

it("does nothing where there is no CSS object, as on a server", () => {
  vi.stubGlobal("CSS", undefined);
  try {
    expect(() => bootSquircle()).not.toThrow();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("loads the squircle size watcher when the boot module loads, only where corner-shape is missing", async () => {
  const style = document.createElement("style");
  style.textContent = ":root { --sq-hosts: .sq-probe }";
  document.head.append(style);
  const host = document.body.appendChild(document.createElement("div"));
  host.className = "sq-probe";
  host.style.cssText = "width:80px;height:20px";
  const supports = vi.spyOn(CSS, "supports").mockReturnValue(false);
  bootSquircle();
  supports.mockRestore();
  await expect.poll(() => host.style.getPropertyValue("--sq-m")).toBe("10px");
  style.remove();
  host.remove();
});

it("runs the check by itself when the module loads", async () => {
  const style = document.createElement("style");
  style.textContent = ":root { --sq-hosts: .sq-probe }";
  document.head.append(style);
  const host = document.body.appendChild(document.createElement("div"));
  host.className = "sq-probe";
  host.style.cssText = "width:80px;height:20px";
  const supports = vi.spyOn(CSS, "supports").mockReturnValue(false);
  // A distinct query makes the browser evaluate the module again; the variable keeps the registry from reading it as a file.
  const fresh = "?loaded";
  await import(/* @vite-ignore */ `./squircle-boot${fresh}`);
  expect(supports).toHaveBeenCalledWith("corner-shape", "squircle");
  supports.mockRestore();
  await expect.poll(() => host.style.getPropertyValue("--sq-m")).toBe("10px");
  style.remove();
  host.remove();
});

it("reads the hosts' size only after the first frames have laid out, so the start-up read forces no style pass", async () => {
  const style = document.createElement("style");
  style.textContent = ":root { --sq-hosts: .sq-probe }";
  document.head.append(style);
  const host = document.body.appendChild(document.createElement("div"));
  host.className = "sq-probe";
  host.style.cssText = "width:80px;height:20px";
  // Watchers the earlier tests started react to the nodes added above; let them settle before reads are counted.
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const frames: FrameRequestCallback[] = [];
  const request = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => frames.push(callback));
  const supports = vi.spyOn(CSS, "supports").mockReturnValue(false);
  const read = vi.spyOn(window, "getComputedStyle");
  onTestFinished(() => {
    request.mockRestore();
    supports.mockRestore();
    read.mockRestore();
    style.remove();
    host.remove();
  });
  bootSquircle();
  supports.mockRestore();
  await import("~/lib/ouro/squircle-size");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(read.mock.calls.filter(([element]) => element === document.documentElement)).toHaveLength(0);
  request.mockRestore();
  read.mockRestore();
  while (frames.length > 0) frames.shift()!(performance.now());
  await expect.poll(() => host.style.getPropertyValue("--sq-m")).toBe("10px");
});

it("stops observing the root once its first size report has started the watcher", async () => {
  const supports = vi.spyOn(CSS, "supports").mockReturnValue(false);
  const disconnect = vi.spyOn(ResizeObserver.prototype, "disconnect");
  onTestFinished(() => {
    supports.mockRestore();
    disconnect.mockRestore();
  });
  bootSquircle();
  supports.mockRestore();
  await expect.poll(() => disconnect.mock.calls.length).toBeGreaterThan(0);
});

it("does not throw where CSS has no supports method, as in a simulated DOM", () => {
  const supports = Object.getOwnPropertyDescriptor(CSS, "supports")!;
  Object.defineProperty(CSS, "supports", { value: undefined, configurable: true });
  try {
    expect(() => bootSquircle()).not.toThrow();
  } finally {
    Object.defineProperty(CSS, "supports", supports);
  }
});
