import { useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { act } from "~/lib/ouro/testing/act";
import { useKeyboardScrollable } from "~/lib/ouro/use-keyboard-scrollable";

const roots: Root[] = [];
const hosts: HTMLElement[] = [];

afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  for (const host of hosts.splice(0)) host.remove();
});

async function render(node: ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  hosts.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return {
    host,
    rerender: (next: ReactNode) => act(async () => root.render(next)),
  };
}

const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

function Scroller({ lines, enabled = true }: { lines: number; enabled?: boolean }) {
  const ref = useKeyboardScrollable<HTMLDivElement>(enabled);
  return (
    <div ref={ref} data-scroller="" style={{ height: 100, overflowY: "auto" }}>
      {Array.from({ length: lines }, (_, index) => (
        <p key={index} style={{ height: 40, margin: 0 }}>
          Line {index + 1}
        </p>
      ))}
    </div>
  );
}

const scroller = (host: HTMLElement) => host.querySelector<HTMLElement>("[data-scroller]")!;

it("makes an overflowing scroll container a tab stop, so a keyboard can scroll it", async () => {
  const { host } = await render(<Scroller lines={10} />);
  await frames();
  expect(scroller(host).getAttribute("tabindex")).toBe("0");
});

it("reads nothing while it attaches, so a commit forces no layout; the observer's first report reads", async () => {
  const read = vi.spyOn(Element.prototype, "scrollHeight", "get");
  const host = document.createElement("div");
  document.body.append(host);
  hosts.push(host);
  const root = createRoot(host);
  roots.push(root);
  flushSync(() => root.render(<Scroller lines={10} />));
  expect(read).not.toHaveBeenCalled();
  await frames();
  expect(read).toHaveBeenCalled();
  expect(scroller(host).getAttribute("tabindex")).toBe("0");
  read.mockRestore();
});

it("makes a container a tab stop when its content overflows across, unless it clips across", async () => {
  const Across = ({ overflowX }: { overflowX: "auto" | "scroll" | "hidden" }) => {
    const ref = useKeyboardScrollable<HTMLDivElement>(true);
    return (
      <div ref={ref} data-scroller="" style={{ width: 200, overflowX, overflowY: "auto" }}>
        <div style={{ width: 600, height: 20 }} />
      </div>
    );
  };
  for (const overflowX of ["auto", "scroll"] as const) {
    const { host } = await render(<Across overflowX={overflowX} />);
    await frames();
    expect(scroller(host).getAttribute("tabindex")).toBe("0");
  }
  const clipped = await render(<Across overflowX="hidden" />);
  await frames();
  expect(scroller(clipped.host).hasAttribute("tabindex")).toBe(false);
});

it("adds no tab stop while the content fits", async () => {
  const { host } = await render(<Scroller lines={2} />);
  expect(scroller(host).hasAttribute("tabindex")).toBe(false);
});

it("follows the content as it grows and shrinks", async () => {
  const { host, rerender } = await render(<Scroller lines={2} />);
  await rerender(<Scroller lines={10} />);
  await frames();
  expect(scroller(host).getAttribute("tabindex")).toBe("0");
  await rerender(<Scroller lines={1} />);
  await frames();
  expect(scroller(host).hasAttribute("tabindex")).toBe(false);
});

it("follows content whose padding alone grows until it scrolls, and shrinks back (#5845)", async () => {
  // As MessageList makes room under its last message for a floating composer: the content's own box keeps its size.
  const Padded = ({ padding }: { padding: number }) => {
    const ref = useKeyboardScrollable<HTMLDivElement>(true);
    return (
      <div ref={ref} data-scroller="" style={{ height: 100, overflowY: "auto" }}>
        <div style={{ boxSizing: "content-box", height: 60, paddingBottom: padding }} />
      </div>
    );
  };
  const { host, rerender } = await render(<Padded padding={0} />);
  await frames();
  expect(scroller(host).hasAttribute("tabindex")).toBe(false);
  await rerender(<Padded padding={120} />);
  await expect.poll(() => scroller(host).getAttribute("tabindex")).toBe("0");
  await rerender(<Padded padding={0} />);
  await expect.poll(() => scroller(host).hasAttribute("tabindex")).toBe(false);
});

it("follows a lone text child as its text grows (React sets nodeValue)", async () => {
  function TextScroller({ words }: { words: number }) {
    const ref = useKeyboardScrollable<HTMLDivElement>(true);
    return (
      <div ref={ref} data-scroller="" style={{ height: 100, width: 200, overflowY: "auto", scrollbarWidth: "none" }}>
        {"word ".repeat(words)}
      </div>
    );
  }
  const { host, rerender } = await render(<TextScroller words={1} />);
  // Let the ResizeObserver deliver its first notification, so only the text change remains.
  await frames();
  expect(scroller(host).hasAttribute("tabindex")).toBe(false);
  await rerender(<TextScroller words={200} />);
  await frames();
  expect(scroller(host).getAttribute("tabindex")).toBe("0");
});

it("reads the sizes after the browser's layout, not when the content changes", async () => {
  const { host } = await render(<Scroller lines={2} />);
  await frames();
  await frames();
  const read = vi.spyOn(Element.prototype, "scrollHeight", "get");
  scroller(host).insertAdjacentHTML("beforeend", '<p style="height: 400px; margin: 0">Long</p>');
  // The mutation's callback has run (a microtask), and read nothing: a read there forces a layout.
  await Promise.resolve();
  expect(read).not.toHaveBeenCalled();
  await frames();
  expect(read).toHaveBeenCalled();
  expect(scroller(host).getAttribute("tabindex")).toBe("0");
  read.mockRestore();
});

it("keeps the tab stop while the body has focus, and drops it on blur once the content fits", async () => {
  const { host, rerender } = await render(<Scroller lines={10} />);
  await frames();
  scroller(host).focus();
  expect(document.activeElement).toBe(scroller(host));
  await rerender(<Scroller lines={1} />);
  await frames();
  expect(document.activeElement).toBe(scroller(host));
  expect(scroller(host).getAttribute("tabindex")).toBe("0");
  scroller(host).blur();
  expect(scroller(host).hasAttribute("tabindex")).toBe(false);
});

it("follows the container as it resizes", async () => {
  function Resizable() {
    const [tall, setTall] = useState(false);
    const ref = useKeyboardScrollable<HTMLDivElement>(true);
    return (
      <>
        <button onClick={() => setTall(true)}>Grow</button>
        <div ref={ref} data-scroller="" style={{ height: tall ? 1000 : 100, overflowY: "auto" }}>
          <p style={{ height: 400, margin: 0 }}>Body</p>
        </div>
      </>
    );
  }
  const { host } = await render(<Resizable />);
  await frames();
  expect(scroller(host).getAttribute("tabindex")).toBe("0");
  await act(async () => host.querySelector("button")!.click());
  await frames();
  expect(scroller(host).hasAttribute("tabindex")).toBe(false);
});

it("leaves the element alone when disabled (the app set its own tabIndex)", async () => {
  const { host } = await render(<Scroller lines={10} enabled={false} />);
  expect(scroller(host).hasAttribute("tabindex")).toBe(false);
});

it.each([true, false])("draws Ouro's scroll thumb beside the container while it overflows, with or without the tab stop (%s)", async (enabled) => {
  const { host, rerender } = await render(<Scroller lines={1} enabled={enabled} />);
  await frames();
  const thumb = () => host.querySelector<HTMLElement>('[data-ouro-scroll-affordance="y"]');
  expect(thumb()!.hidden).toBe(true);
  await rerender(<Scroller lines={10} enabled={enabled} />);
  await expect.poll(() => thumb()!.hidden).toBe(false);
  await rerender(<p>Gone</p>);
  expect(thumb()).toBeNull();
});

it("observes new children in the next frame, once for a burst of mutations, and not after unmount", async () => {
  // The hook's own frames: the scroll thumbs beside the container ask for frames of theirs too.
  const request = window.requestAnimationFrame;
  const frame = vi.fn();
  const spied = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    if (!new Error().stack?.includes("scroll-thumb")) frame(callback);
    return request.call(window, callback);
  });
  const { host } = await render(<Scroller lines={10} />);
  await frames();
  const body = scroller(host);
  frame.mockClear();
  for (let index = 0; index < 5; index += 1) body.append(document.createElement("p"));
  await Promise.resolve();
  expect(frame).toHaveBeenCalledTimes(1);
  const cancel = vi.spyOn(window, "cancelAnimationFrame");
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  expect(cancel).toHaveBeenCalled();
  spied.mockRestore();
  cancel.mockRestore();
});

it("raises no ResizeObserver loop error when a child changes inside another observer's callback", async () => {
  const errors: string[] = [];
  const listen = (event: ErrorEvent) => errors.push(event.message);
  window.addEventListener("error", listen);
  const { host } = await render(<Scroller lines={3} />);
  await frames();
  const box = scroller(host);
  let grown = 0;
  const other = new ResizeObserver(() => {
    if (grown++ < 3) box.append(document.createElement("p"));
  });
  other.observe(box);
  other.observe(box.firstElementChild!);
  (box.firstElementChild as HTMLElement).style.height = "70px";
  await frames();
  await frames();
  other.disconnect();
  window.removeEventListener("error", listen);
  expect(grown).toBeGreaterThan(0);
  expect(errors.filter((message) => /ResizeObserver loop/.test(message))).toEqual([]);
});

function Typing() {
  const ref = useKeyboardScrollable<HTMLDivElement>(true);
  return (
    <div ref={ref} data-scroller="" style={{ height: 100, overflowY: "auto" }}>
      <div>
        <p data-plain="">plain</p>
        <div data-editable="" contentEditable suppressContentEditableWarning>
          typed
        </div>
      </div>
    </div>
  );
}

it("does not observe afresh when text changes inside an editable control, but does for any other text", async () => {
  const { host } = await render(<Typing />);
  await frames();
  const observe = vi.spyOn(ResizeObserver.prototype, "observe");
  const text = (selector: string) => host.querySelector(selector)!.firstChild as Text;
  text("[data-editable]").data = "typed more";
  await frames();
  expect(observe).not.toHaveBeenCalled();
  text("[data-plain]").data = "plain, changed";
  await frames();
  expect(observe).toHaveBeenCalled();
  observe.mockClear();
  text("[data-editable]").data = "typed again";
  host.querySelector("[data-scroller]")!.append(document.createElement("i"));
  await frames();
  expect(observe).toHaveBeenCalled();
});

it("observes afresh when typing and other text change in the same batch", async () => {
  const { host } = await render(<Typing />);
  await frames();
  const observe = vi.spyOn(ResizeObserver.prototype, "observe");
  const text = (selector: string) => host.querySelector(selector)!.firstChild as Text;
  await frames();
  observe.mockClear();
  text("[data-editable]").data = "typed in a batch";
  text("[data-editable]").data = "typed again in a batch";
  text("[data-plain]").data = "plain, in a batch";
  await frames();
  await frames();
  expect(observe).toHaveBeenCalledTimes(2);
});

function Nested({ marker, self = false }: { marker: "data-scroll-viewport" | "data-ouro-message-list-scroller"; self?: boolean }) {
  const ref = useKeyboardScrollable<HTMLDivElement>(true);
  return (
    <div ref={ref} data-scroller="" {...(self ? { [marker]: "" } : {})} style={{ height: 100, overflowY: "auto" }}>
      <p data-plain="">plain</p>
      <div {...{ [marker]: "" }} data-inner="" style={{ height: 60, overflowY: "auto" }}>
        <p data-inner-text="">inside</p>
      </div>
    </div>
  );
}

it.each(["data-scroll-viewport", "data-ouro-message-list-scroller"] as const)("does not observe afresh for changes inside a scroller of its own (%s), but does for its own content", async (marker) => {
  expect(await textChange(<Nested marker={marker} />, (host) => {
    host.querySelector("[data-inner]")!.append(document.createElement("p"));
    firstText(host, "[data-inner-text]").data = "inside, changed";
  })).toBe(0);
  expect(await textChange(<Nested marker={marker} />, (host) => {
    firstText(host, "[data-plain]").data = "plain, changed";
  })).toBeGreaterThan(0);
  // A container inside a scroller around it still follows its own content.
  expect(await textChange(<div {...{ [marker]: "" }}><Nested marker={marker} /></div>, (host) => {
    firstText(host, "[data-plain]").data = "plain, changed";
  })).toBeGreaterThan(0);
  // The container that is itself the scroller still follows its content.
  expect(await textChange(<Nested marker={marker} self />, (host) => {
    host.querySelector("[data-scroller]")!.append(document.createElement("p"));
  })).toBeGreaterThan(0);
});

it("still follows a scroller of its own whose growth makes the container overflow", async () => {
  const { host } = await render(<Nested marker="data-scroll-viewport" />);
  await frames();
  expect(scroller(host).getAttribute("tabindex")).toBeNull();
  await act(async () => {
    (host.querySelector("[data-inner]") as HTMLElement).style.height = "300px";
  });
  await frames();
  expect(scroller(host).getAttribute("tabindex")).toBe("0");
});

function Controls({ outer = false, self = false }: { outer?: boolean; self?: boolean }) {
  const ref = useKeyboardScrollable<HTMLDivElement>(true);
  const inner = (
    <div
      ref={ref}
      data-scroller=""
      style={{ height: 100, overflowY: "auto" }}
      contentEditable={self ? true : undefined}
      suppressContentEditableWarning
    >
      <div>
        <textarea data-area="" defaultValue="typed" />
        <label data-input-label="">label</label>
        <div contentEditable={false} suppressContentEditableWarning data-off="">
          <span data-off-text="">off</span>
        </div>
        <div contentEditable suppressContentEditableWarning data-on="">
          <i data-nested="" />
        </div>
      </div>
    </div>
  );
  return outer ? <div contentEditable suppressContentEditableWarning>{inner}</div> : inner;
}

async function textChange(ui: React.ReactElement, change: (host: HTMLElement) => void) {
  const { host } = await render(ui);
  await frames();
  await frames();
  const observe = vi.spyOn(ResizeObserver.prototype, "observe");
  observe.mockClear();
  change(host);
  await frames();
  await frames();
  return observe.mock.calls.length;
}

const firstText = (host: HTMLElement, selector: string) => host.querySelector(selector)!.firstChild as Text;

it("skips typing in a textarea, but not a change to a child list inside an editable control", async () => {
  expect(await textChange(<Controls />, (host) => {
    firstText(host, "[data-area]").data = "typed more";
  })).toBe(0);
  expect(await textChange(<Controls />, (host) => {
    host.querySelector("[data-nested]")!.append(document.createElement("b"));
  })).toBeGreaterThan(0);
});

it("observes afresh for text in a non-editable island", async () => {
  expect(await textChange(<Controls />, (host) => {
    firstText(host, "[data-off-text]").data = "off, changed";
  })).toBeGreaterThan(0);
});

it("observes afresh for text when the container itself, or an ancestor of it, is editable", async () => {
  expect(await textChange(<Controls self />, (host) => {
    firstText(host, "[data-input-label]").data = "label, changed";
  })).toBeGreaterThan(0);
  expect(await textChange(<Controls outer />, (host) => {
    firstText(host, "[data-input-label]").data = "label, changed";
  })).toBeGreaterThan(0);
});

it("observes afresh when text changes and is then removed before the batch is delivered", async () => {
  const { host } = await render(<Typing />);
  await frames();
  const observe = vi.spyOn(ResizeObserver.prototype, "observe");
  const text = host.querySelector("[data-plain]")!.firstChild as Text;
  text.data = "gone";
  text.remove();
  await frames();
  expect(observe).toHaveBeenCalled();
});
