import { expect, it, vi } from "vitest";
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

it("does not throw where CSS has no supports method, as in a simulated DOM", () => {
  const supports = Object.getOwnPropertyDescriptor(CSS, "supports")!;
  Object.defineProperty(CSS, "supports", { value: undefined, configurable: true });
  try {
    expect(() => bootSquircle()).not.toThrow();
  } finally {
    Object.defineProperty(CSS, "supports", supports);
  }
});
