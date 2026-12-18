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
    const sheet = document.createElement("link");
    sheet.rel = "stylesheet";
    // Appended to the body, where the head watcher cannot see it, so only the load event can bring the list.
    const load = () => {
      document.body.append(sheet);
      sheet.dispatchEvent(new Event("load"));
      sheet.remove();
    };
    afterEach(() => root.style.removeProperty("--sq-hosts"));

    it("reads the host list on a stylesheet link's load, not on an image's or the page's", async () => {
      cleanups.push(watchSquircleHosts());
      const node = host("sq-loaded");
      root.style.setProperty("--sq-hosts", ".sq-loaded");
      const readStyle = vi.spyOn(window, "getComputedStyle");
      const image = document.createElement("img");
      document.body.append(image);
      try {
        image.dispatchEvent(new Event("load"));
        document.dispatchEvent(new Event("load"));
        expect(readStyle).not.toHaveBeenCalled();
      } finally {
        image.remove();
        readStyle.mockRestore();
      }
      await frame();
      expect(node.style.getPropertyValue("--sq-m")).toBe("");
      load();
      await frame();
      expect(node.style.getPropertyValue("--sq-m")).toBe("15px");
    });

    it("skips a preload or modulepreload link's load", () => {
      cleanups.push(watchSquircleHosts());
      const readStyle = vi.spyOn(window, "getComputedStyle");
      const preload = document.createElement("link");
      preload.rel = "modulepreload";
      document.head.append(preload);
      try {
        preload.dispatchEvent(new Event("load"));
        expect(readStyle).not.toHaveBeenCalled();
      } finally {
        preload.remove();
        readStyle.mockRestore();
      }
    });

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

  it("stops observing a removed host's descendants without querying the removed subtree", async () => {
    setup();
    const outer = document.createElement("div");
    const inner = document.createElement("div");
    inner.className = "sq-host";
    outer.append(inner);
    document.body.append(outer);
    await frame();
    const query = vi.spyOn(Element.prototype, "querySelectorAll");
    const unobserve = vi.spyOn(ResizeObserver.prototype, "unobserve");
    try {
      outer.remove();
      await frame();
      expect(unobserve).toHaveBeenCalledWith(inner);
      expect(query.mock.contexts).not.toContain(outer);
    } finally {
      query.mockRestore();
      unobserve.mockRestore();
    }
  });

  it("forgets a removed host, so a later removal does not stop observing it again", async () => {
    setup();
    const host = document.createElement("div");
    host.className = "sq-host";
    const other = document.createElement("div");
    document.body.append(host, other);
    await frame();
    const unobserve = vi.spyOn(ResizeObserver.prototype, "unobserve");
    try {
      host.remove();
      await frame();
      unobserve.mockClear();
      other.remove();
      await frame();
      expect(unobserve).not.toHaveBeenCalled();
    } finally {
      unobserve.mockRestore();
    }
  });

  it("checks the hosts for removal only when nodes were removed", async () => {
    setup();
    const host = document.createElement("div");
    host.className = "sq-host";
    document.body.append(host);
    await frame();
    const connected = vi.spyOn(Node.prototype, "isConnected", "get");
    try {
      document.body.append(document.createElement("div"));
      await frame();
      expect(connected.mock.contexts).not.toContain(host);
    } finally {
      connected.mockRestore();
    }
  });

  it("reads styles for no load but a stylesheet link's while the host list is unset", async () => {
    cleanups.push(watchSquircleHosts());
    const readStyle = vi.spyOn(window, "getComputedStyle");
    const image = document.createElement("img");
    const preload = document.createElement("link");
    preload.rel = "preload";
    document.body.append(image, preload);
    try {
      image.dispatchEvent(new Event("load"));
      preload.dispatchEvent(new Event("load"));
      expect(readStyle).not.toHaveBeenCalled();
    } finally {
      readStyle.mockRestore();
    }
  });

  it("skips getComputedStyle on non-stylesheet head mutations while the host list is unset", async () => {
    cleanups.push(watchSquircleHosts());
    const readStyle = vi.spyOn(window, "getComputedStyle");
    const meta = document.createElement("meta");
    const preload = document.createElement("link");
    preload.rel = "preload";
    preload.as = "script";
    const text = document.createTextNode("");
    const style = document.createElement("style");
    const link = document.createElement("link");
    link.rel = "stylesheet";
    cleanups.push(() => {
      meta.remove();
      preload.remove();
      text.remove();
      style.remove();
      link.remove();
    });
    try {
      document.head.append(text, meta, preload);
      await Promise.resolve();
      expect(readStyle).not.toHaveBeenCalled();
      style.textContent = ":root { --sq-hosts: }";
      document.head.append(style);
      await Promise.resolve();
      expect(readStyle).toHaveBeenCalled();
      readStyle.mockClear();
      // A stylesheet link without href fires no load event, so only the head MutationObserver can pick it up.
      document.head.append(link);
      await Promise.resolve();
      expect(readStyle).toHaveBeenCalled();
    } finally {
      readStyle.mockRestore();
    }
  });

  it("trims the host list and ignores a whitespace-only value", async () => {
    let raw = "   ";
    const original = CSSStyleDeclaration.prototype.getPropertyValue;
    const readProp = vi.spyOn(CSSStyleDeclaration.prototype, "getPropertyValue").mockImplementation(function (this: CSSStyleDeclaration, name: string) {
      return name === "--sq-hosts" ? raw : original.call(this, name);
    });
    const query = vi.spyOn(document, "querySelectorAll");
    try {
      expect(() => cleanups.push(watchSquircleHosts())).not.toThrow();
      expect(query).not.toHaveBeenCalled();
      const node = document.createElement("div");
      node.className = "sq-trimmed";
      node.style.cssText = "width:60px;height:30px";
      document.body.append(node);
      raw = "  .sq-trimmed  ";
      const s1 = document.createElement("style");
      const s2 = document.createElement("style");
      cleanups.push(() => {
        s1.remove();
        s2.remove();
      });
      document.head.append(s1, s2);
      await frame();
      expect(query).toHaveBeenCalledTimes(1);
      expect(query).toHaveBeenCalledWith(".sq-trimmed");
      expect(node.style.getPropertyValue("--sq-m")).toBe("15px");
    } finally {
      readProp.mockRestore();
      query.mockRestore();
    }
  });

  it("watches the root element's children when document.head is absent, and picks up a stylesheet added there", async () => {
    const root = document.documentElement;
    const head = vi.spyOn(document, "head", "get").mockReturnValue(null as unknown as HTMLHeadElement);
    const observe = vi.spyOn(MutationObserver.prototype, "observe");
    try {
      cleanups.push(watchSquircleHosts());
      expect(observe.mock.calls).toEqual([[root, { childList: true }]]);
    } finally {
      head.mockRestore();
      observe.mockRestore();
    }
    const node = document.createElement("div");
    node.className = "sq-no-head";
    node.style.cssText = "width:60px;height:30px";
    document.body.append(node);
    const style = document.createElement("style");
    style.textContent = ":root { --sq-hosts: .sq-no-head }";
    root.append(style);
    cleanups.push(() => style.remove());
    await frame();
    expect(node.style.getPropertyValue("--sq-m")).toBe("15px");
  });
});
