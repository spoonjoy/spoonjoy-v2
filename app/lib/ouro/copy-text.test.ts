import { afterEach, describe, expect, it, vi } from "vitest";
import { browserCopyEnv, copyText, type CopyEnv } from "~/lib/ouro/copy-text";

function env(over: Partial<CopyEnv> = {}): CopyEnv & { written: string[]; selected: string[] } {
  const written: string[] = [];
  const selected: string[] = [];
  return {
    written,
    selected,
    writeText: async (text) => void written.push(text),
    write: async (blob) => void written.push(await (await blob).text()),
    select: (text) => (selected.push(text), true),
    ...over,
  };
}

describe("copyText", () => {
  it("writes a string with writeText, then falls back to the selection when the browser refuses", async () => {
    const accepting = env();
    expect(await copyText("hi", accepting)).toEqual({ ok: true, value: "hi" });
    expect(accepting.written).toEqual(["hi"]);
    const refusing = env({ writeText: async () => Promise.reject(new Error("no")) });
    expect(await copyText("hi", refusing)).toEqual({ ok: true, value: "hi" });
    expect(refusing.selected).toEqual(["hi"]);
    expect(await copyText("hi", env({ writeText: undefined, select: () => false }))).toEqual({ ok: false, reason: "blocked" });
  });

  it("runs a function value now and hands a promised value to the clipboard before it resolves", async () => {
    let resolve!: (text: string) => void;
    const promised = new Promise<string>((done) => (resolve = done));
    let registered = false;
    const e = env({
      write: async (blob) => {
        registered = true;
        e.written.push(await (await blob).text());
      },
    });
    const pending = copyText(() => promised, e);
    expect(registered).toBe(true);
    resolve("later");
    expect(await pending).toEqual({ ok: true, value: "later" });
    expect(e.written).toEqual(["later"]);
  });

  it("reports a value that throws or rejects as the value's failure, copying nothing", async () => {
    const e = env();
    const thrown = new Error("thrown");
    expect(await copyText(() => { throw thrown; }, e)).toEqual({ ok: false, reason: "value", error: thrown });
    const rejected = new Error("rejected");
    expect(await copyText(() => Promise.reject(rejected), e)).toEqual({ ok: false, reason: "value", error: rejected });
    expect(e.written).toEqual([]);
  });

  it("copies a string a function returns at once as it copies a string, the selection included", async () => {
    const e = env({ writeText: async () => Promise.reject(new Error("no")) });
    expect(await copyText(() => "now", e)).toEqual({ ok: true, value: "now" });
    expect(e.selected).toEqual(["now"]);
  });

  it("says blocked when the browser has neither a clipboard nor a selection", async () => {
    expect(await copyText("hi", { writeText: async () => Promise.reject(new Error("no")) })).toEqual({ ok: false, reason: "blocked" });
  });

  it("hands the clipboard a plain-text blob, and says blocked when it refuses a value that resolved", async () => {
    let type = "";
    const accepting = env({ write: async (blob) => void (type = (await blob).type) });
    expect(await copyText(() => Promise.resolve("later"), accepting)).toEqual({ ok: true, value: "later" });
    expect(type).toBe("text/plain");
    const refusing = env({ write: async (blob) => (await blob, Promise.reject(new Error("no"))) });
    expect(await copyText(() => Promise.resolve("later"), refusing)).toEqual({ ok: false, reason: "blocked" });
  });

  it("writes a promised value as text without a ClipboardItem, never through the selection", async () => {
    const accepting = env({ write: undefined });
    expect(await copyText(() => Promise.resolve("later"), accepting)).toEqual({ ok: true, value: "later" });
    expect(accepting.written).toEqual(["later"]);
    const refusing = env({ write: undefined, writeText: async () => Promise.reject(new Error("no")) });
    expect(await copyText(() => Promise.resolve("later"), refusing)).toEqual({ ok: false, reason: "blocked" });
    expect(refusing.selected).toEqual([]);
    const rejected = new Error("rejected");
    expect(await copyText(() => Promise.reject(rejected), env({ write: undefined }))).toEqual({ ok: false, reason: "value", error: rejected });
  });
});

describe("browserCopyEnv", () => {
  afterEach(() => vi.unstubAllGlobals());

  const select = () => true;

  it("writes through the page's clipboard, a promised value as a plain-text ClipboardItem", async () => {
    const calls: unknown[] = [];
    class FakeItem {
      constructor(readonly items: Record<string, Promise<Blob>>) {}
    }
    vi.stubGlobal("ClipboardItem", FakeItem);
    vi.stubGlobal("navigator", { clipboard: { writeText: async (text: string) => void calls.push(text), write: async (items: unknown[]) => void calls.push(items) } });
    const e = browserCopyEnv(select);
    expect(e.select).toBe(select);
    await e.writeText!("hi");
    const blob = Promise.resolve(new Blob(["later"]));
    await e.write!(blob);
    expect(calls[0]).toBe("hi");
    expect(calls[1]).toEqual([new FakeItem({ "text/plain": blob })]);
    expect((calls[1] as FakeItem[])[0]!.items["text/plain"]).toBe(blob);
  });

  it("has no write without ClipboardItem, and no clipboard without a navigator", () => {
    vi.stubGlobal("ClipboardItem", undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText: async () => {}, write: async () => {} } });
    const without = browserCopyEnv(select);
    expect([typeof without.writeText, without.write]).toEqual(["function", undefined]);
    vi.stubGlobal("navigator", undefined);
    expect(browserCopyEnv(select)).toEqual({ writeText: undefined, write: undefined, select });
  });
});
