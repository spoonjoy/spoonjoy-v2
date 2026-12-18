import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { CodeBlock } from "~/components/ouro/code-block/code-block";
import { act } from "~/lib/ouro/testing/act";

it("keeps the compact CodeBlock copy button's 44px touch target clear of the frame", async () => {
  const host = document.createElement("div");
  host.style.padding = "24px";
  host.style.setProperty("--ouro-gap-min", "12px");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<CodeBlock title="terminal" code="echo hello" />));
    const frame = host.querySelector<HTMLElement>('[data-ouro="code-block"]')!;
    const button = frame.querySelector<HTMLButtonElement>('[data-ouro-part="copy"]')!;
    const rect = button.getBoundingClientRect();
    const box = frame.getBoundingClientRect();
    expect(box.right - rect.right - parseFloat(getComputedStyle(frame).borderRightWidth)).toBeGreaterThanOrEqual(11.9);
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    for (const [x, y] of [[cx - 21, cy], [cx + 21, cy], [cx, cy - 21], [cx, cy + 21]] as const) {
      expect(document.elementFromPoint(x, y)?.closest("button")).toBe(button);
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
