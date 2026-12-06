import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "~/components/ouro/button/button";
import { act } from "~/lib/ouro/testing/act";

const Star = (props: React.SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 16 16" width="16" height="16" {...props}>
    <circle cx="8" cy="8" r="6" />
  </svg>
);

let root: Root | undefined;
let host: HTMLElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
});

describe("Button label", () => {
  it("is no containing block, so an absolutely placed child anchors to the button", async () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () =>
      root!.render(
        <Button>
          Places
          <span data-testid="pill" style={{ position: "absolute", top: 0, right: 0, width: 10, height: 10 }} />
        </Button>,
      ),
    );
    const button = host.querySelector<HTMLElement>('[data-ouro="button"]')!;
    const label = button.querySelector<HTMLElement>('[data-slot="button-label"]')!;
    const pill = host.querySelector<HTMLElement>('[data-testid="pill"]')!;
    expect(getComputedStyle(label).position).toBe("static");
    expect(pill.getBoundingClientRect().right).toBeCloseTo(button.getBoundingClientRect().right - parseFloat(getComputedStyle(button).borderRightWidth), 0);
    expect(getComputedStyle(label).isolation).toBe("isolate");
  });

  it("shrinks inside a narrow room: the label gives way and the end icon keeps its size", async () => {
    host = document.createElement("div");
    host.style.width = "80px";
    document.body.append(host);
    root = createRoot(host);
    await act(async () =>
      root!.render(
        <div style={{ display: "flex", width: 80 }}>
          <Button endIcon={Star} className="min-w-0 shrink">
            <span className="truncate">A label far too long for its room</span>
          </Button>
        </div>,
      ),
    );
    const button = host.querySelector<HTMLElement>('[data-ouro="button"]')!;
    const text = button.querySelector<HTMLElement>(".truncate")!;
    const icon = button.querySelector<SVGElement>("svg")!;
    expect(button.getBoundingClientRect().width).toBeLessThanOrEqual(80);
    expect(text.scrollWidth).toBeGreaterThan(text.clientWidth);
    expect(icon.getBoundingClientRect().width).toBeGreaterThanOrEqual(15);
    expect(icon.getBoundingClientRect().right).toBeLessThanOrEqual(button.getBoundingClientRect().right);
    expect(text.getBoundingClientRect().right).toBeLessThanOrEqual(icon.getBoundingClientRect().left + 1);
  });
});
