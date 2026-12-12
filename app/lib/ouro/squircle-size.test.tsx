import { afterEach, describe, expect, it, vi } from "vitest";
import { watchSquircleHosts } from "~/lib/ouro/squircle-size";

const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));

describe("watchSquircleHosts", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    cleanups.splice(0).forEach((cleanup) => cleanup());
    document.body.replaceChildren();
  });

  function setup() {
    const style = document.createElement("style");
    style.textContent = ":root { --sq-hosts: .sq-host }";
    document.head.append(style);
    cleanups.push(() => style.remove());
    const errors: string[] = [];
    const onError = (event: ErrorEvent) => errors.push(event.message);
    addEventListener("error", onError);
    cleanups.push(() => removeEventListener("error", onError));
    cleanups.push(watchSquircleHosts());
    return errors;
  }

  it("writes half the shorter side to hosts present and hosts mounted later, without a resize loop", async () => {
    const errors = setup();
    const first = document.createElement("div");
    first.className = "sq-host";
    first.style.cssText = "width:120px;height:24px";
    document.body.append(first);
    const wrapper = document.createElement("div");
    wrapper.innerHTML = '<section><div class="sq-host" style="width:30px;height:90px"></div></section>';
    document.body.append(wrapper);
    await frame();
    expect(first.style.getPropertyValue("--sq-m")).toBe("12px");
    expect(wrapper.querySelector<HTMLElement>(".sq-host")!.style.getPropertyValue("--sq-m")).toBe("15px");
    first.style.height = "40px";
    await frame();
    expect(first.style.getPropertyValue("--sq-m")).toBe("20px");
    expect(errors.filter((message) => message.includes("ResizeObserver loop"))).toEqual([]);
  });

  it("writes --sq-m only when the rounded value changes", async () => {
    setup();
    const host = document.createElement("div");
    host.className = "sq-host";
    host.style.cssText = "width:120px;height:24px";
    document.body.append(host);
    await frame();
    const write = vi.spyOn(CSSStyleDeclaration.prototype, "setProperty");
    try {
      host.style.width = "200px";
      await frame();
      expect(write.mock.calls.filter(([name]) => name === "--sq-m")).toEqual([]);
      host.style.height = "40px";
      await frame();
      expect(write.mock.calls.filter(([name]) => name === "--sq-m")).toEqual([["--sq-m", "20px"]]);
    } finally {
      write.mockRestore();
    }
  });

  it("leaves a box that no fallback rule clips alone", async () => {
    setup();
    const plain = document.createElement("div");
    plain.style.cssText = "width:50px;height:20px";
    document.body.append(plain);
    await frame();
    expect(plain.style.getPropertyValue("--sq-m")).toBe("");
  });

  it("throws for a host list this engine cannot parse, so a bad selector never hides", () => {
    const style = document.createElement("style");
    style.textContent = ":root { --sq-hosts: .sq-bad:ouro-not-a-class(x) }";
    document.head.append(style);
    cleanups.push(() => style.remove());
    expect(() => watchSquircleHosts()).toThrow();
  });

  it("stays quiet when no list exists, even as nodes arrive", async () => {
    const errors: string[] = [];
    const onError = (event: ErrorEvent) => errors.push(event.message);
    addEventListener("error", onError);
    cleanups.push(() => removeEventListener("error", onError));
    cleanups.push(watchSquircleHosts());
    const node = document.createElement("div");
    document.body.append(node);
    cleanups.push(() => node.remove());
    await frame();
    expect(errors).toEqual([]);
  });

  it("picks up a list that arrives after it started watching", async () => {
    cleanups.push(watchSquircleHosts());
    const style = document.createElement("style");
    style.textContent = ":root { --sq-hosts: .sq-late }";
    document.head.append(style);
    cleanups.push(() => style.remove());
    const node = document.createElement("div");
    node.className = "sq-late";
    node.style.cssText = "width:60px;height:30px";
    document.body.append(node);
    await frame();
    expect(node.style.getPropertyValue("--sq-m")).toBe("15px");
  });

  it("reads the host list once and skips text nodes among what is added", async () => {
    const style = document.createElement("style");
    style.textContent = ":root { --sq-hosts: .sq-first }";
    document.head.append(style);
    cleanups.push(() => style.remove());
    cleanups.push(watchSquircleHosts());
    style.textContent = ":root { --sq-hosts: .sq-second }";
    const first = document.createElement("div");
    const second = document.createElement("div");
    first.className = "sq-first";
    second.className = "sq-second";
    for (const node of [first, second]) node.style.cssText = "width:60px;height:30px";
    document.body.append("text", first, second);
    await frame();
    expect(first.style.getPropertyValue("--sq-m")).toBe("15px");
    expect(second.style.getPropertyValue("--sq-m")).toBe("");
    first.remove();
    second.remove();
  });

  it("stops writing and watching once its disposer runs", async () => {
    const style = document.createElement("style");
    style.textContent = ":root { --sq-hosts: .sq-stop }";
    document.head.append(style);
    cleanups.push(() => style.remove());
    const stop = watchSquircleHosts();
    const before = document.createElement("div");
    before.className = "sq-stop";
    before.style.cssText = "width:60px;height:30px";
    document.body.append(before);
    await frame();
    stop();
    before.style.height = "50px";
    const after = document.createElement("div");
    after.className = "sq-stop";
    after.style.cssText = "width:60px;height:30px";
    document.body.append(after);
    await frame();
    expect(before.style.getPropertyValue("--sq-m")).toBe("15px");
    expect(after.style.getPropertyValue("--sq-m")).toBe("");
  });

  it("watches no part of the document while the host list is unset, only the head", async () => {
    const observed: Node[] = [];
    const observe = vi.spyOn(MutationObserver.prototype, "observe").mockImplementation((target) => {
      observed.push(target);
    });
    try {
      cleanups.push(watchSquircleHosts());
    } finally {
      observe.mockRestore();
    }
    expect(observed).toEqual([document.head]);
  });

  it("picks up a host list that arrives in a stylesheet link once it loads", async () => {
    cleanups.push(watchSquircleHosts());
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = `data:text/css,${encodeURIComponent(":root { --sq-hosts: .sq-linked }")}`;
    const loaded = new Promise((done) => link.addEventListener("load", done, { once: true }));
    document.head.append(link);
    cleanups.push(() => link.remove());
    await loaded;
    const node = document.createElement("div");
    node.className = "sq-linked";
    node.style.cssText = "width:60px;height:30px";
    document.body.append(node);
    await frame();
    expect(node.style.getPropertyValue("--sq-m")).toBe("15px");
  });

  describe("a stylesheet's load, which does not bubble", () => {
    const root = document.documentElement;
    const host = (name: string) => {
      const node = document.createElement("div");
      node.className = name;
      node.style.cssText = "width:60px;height:30px";
      document.body.append(node);
      return node;
    };
    const load = () => document.head.dispatchEvent(new Event("load"));
    afterEach(() => root.style.removeProperty("--sq-hosts"));

    it("reads the host list again, until a list is read", async () => {
      cleanups.push(watchSquircleHosts());
      const first = host("sq-one");
      root.style.setProperty("--sq-hosts", ".sq-one");
      load();
      await frame();
      expect(first.style.getPropertyValue("--sq-m")).toBe("15px");
      const second = host("sq-two");
      root.style.setProperty("--sq-hosts", ".sq-two");
      load();
      await frame();
      expect(second.style.getPropertyValue("--sq-m")).toBe("");
    });

    it("stops listening when its disposer runs", async () => {
      const stop = watchSquircleHosts();
      const node = host("sq-three");
      root.style.setProperty("--sq-hosts", ".sq-three");
      stop();
      load();
      await frame();
      expect(node.style.getPropertyValue("--sq-m")).toBe("");
    });
  });

  it("stops observing a host that leaves the document", async () => {
    setup();
    const host = document.createElement("div");
    host.className = "sq-host";
    host.style.cssText = "width:60px;height:30px";
    document.body.append(host);
    await frame();
    const unobserve = vi.spyOn(ResizeObserver.prototype, "unobserve");
    try {
      host.remove();
      await frame();
      expect(unobserve).toHaveBeenCalledWith(host);
    } finally {
      unobserve.mockRestore();
    }
  });
});
