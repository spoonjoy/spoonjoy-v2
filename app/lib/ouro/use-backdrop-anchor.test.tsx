import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { useBackdropAnchor } from "~/lib/ouro/use-backdrop-anchor";
import { act } from "~/lib/ouro/testing/act";

function Backdrop({ onRef }: { onRef: (element: HTMLDivElement | null) => void }) {
  return <div data-test-harness ref={useBackdropAnchor(onRef)} />;
}

it("hands the element to the app where CSS has no supports method", async () => {
  const supports = Object.getOwnPropertyDescriptor(CSS, "supports")!;
  Object.defineProperty(CSS, "supports", { value: undefined, configurable: true });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  let received: HTMLDivElement | null = null;
  try {
    await act(() => root.render(<Backdrop onRef={(element) => { received = element; }} />));
    expect(received).toBe(host.firstElementChild);
  } finally {
    Object.defineProperty(CSS, "supports", supports);
    await act(() => root.unmount());
    host.remove();
  }
});
