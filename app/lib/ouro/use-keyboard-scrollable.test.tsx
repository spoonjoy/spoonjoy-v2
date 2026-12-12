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
