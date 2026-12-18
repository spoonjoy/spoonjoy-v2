import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { Button } from "~/components/ouro/button/button";
import { Menu } from "~/components/ouro/menu/menu";
import { userEvent } from "vitest/browser";
import { act } from "~/lib/ouro/testing/act";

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

it("requests no tooltip popup for a menu item with disabledReason undefined, keeping the same focused item as a reason comes and goes", async () => {
  const menu = (reason?: string) => (
    <Menu trigger={<Button>Edit</Button>} open onOpenChange={() => {}} items={[{ label: "Cut", onClick: vi.fn() }, { label: "Paste", onClick: vi.fn(), disabledReason: reason }]} />
  );
  const root = await render(menu(undefined));
  await expect.poll(() => document.querySelector('[role="menu"]')).not.toBeNull();
  const paste = () => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) => el.textContent?.includes("Paste"))!;
  const node = paste();
  await userEvent.keyboard("{ArrowDown}{ArrowDown}");
  await expect.poll(() => document.activeElement).toBe(node);
  await userEvent.hover(node);

  const resumed = performance.now();
  await act(async () => root.render(menu("Nothing copied yet")));
  expect(paste()).toBe(node);
  expect(node.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(node);

  await userEvent.unhover(node);
  await userEvent.hover(node);
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]).toBeGreaterThanOrEqual(resumed);

  await act(async () => root.render(menu(undefined)));
  expect(paste()).toBe(node);
  expect(document.activeElement).toBe(node);
});
