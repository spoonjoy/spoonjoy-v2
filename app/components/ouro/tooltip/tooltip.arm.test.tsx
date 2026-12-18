import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { Button } from "~/components/ouro/button/button";
import { Tooltip } from "~/components/ouro/tooltip/tooltip";
import { userEvent } from "vitest/browser";
import { act } from "~/lib/ouro/testing/act";
import { pressTab } from "~/lib/ouro/testing/tab";

// The popup's module is requested only when a tooltip arms. Each file runs in a cold page, so the one request that
// lands says when the first arm happened.
const requests: number[] = [];
const watcher = new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) if (entry.name.includes("tooltip-lazy")) requests.push(entry.startTime);
});
watcher.observe({ type: "resource" });

const roots: Root[] = [];
const hosts: Element[] = [];

async function render(node: React.ReactNode) {
  const host = document.createElement("div");
  host.style.padding = "80px";
  document.body.append(host);
  hosts.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return root;
}

afterEach(async () => {
  watcher.disconnect();
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  hosts.splice(0).forEach((host) => host.remove());
});

it("requests no popup for a tooltip with no content, and keeps the trigger as content comes and goes", async () => {
  const view = (content?: string) => (
    <Tooltip content={content}>
      <Button>Paste</Button>
    </Tooltip>
  );
  const root = await render(view(undefined));
  const button = document.querySelector<HTMLElement>('[data-ouro="button"]')!;

  await pressTab();
  expect(document.activeElement).toBe(button);
  await userEvent.hover(button);
  await userEvent.unhover(button);

  const resumed = performance.now();
  await act(async () => root.render(view("Nothing copied yet")));
  expect(document.querySelector('[data-ouro="button"]')).toBe(button);
  expect(document.activeElement).toBe(button);

  await userEvent.hover(button);
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]).toBeGreaterThanOrEqual(resumed);
  expect(document.activeElement).toBe(button);

  await act(async () => root.render(view(undefined)));
  expect(document.querySelector('[data-ouro="button"]')).toBe(button);
  expect(document.activeElement).toBe(button);
});
