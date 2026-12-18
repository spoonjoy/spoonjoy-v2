import { Component, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { Button } from "~/components/ouro/button/button";
import { Tooltip } from "~/components/ouro/tooltip/tooltip";
import { act } from "~/lib/ouro/testing/act";
import { pressTab } from "~/lib/ouro/testing/tab";

// The popup's chunk fails to load, as one does when a deploy replaces the chunk the page was built with: the mocked
// module throws as it is read, so the import that loads it rejects.
const chunk = vi.hoisted(() => ({ loads: 0 }));
vi.mock("./tooltip-lazy", () => ({
  get default() {
    chunk.loads += 1;
    throw new TypeError("Failed to fetch dynamically imported module");
  },
}));

class Boundary extends Component<{ children: ReactNode; onError: (error: unknown) => void }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(error: unknown) {
    this.props.onError(error);
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

const roots: Root[] = [];
const hosts: Element[] = [];

afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  hosts.splice(0).forEach((host) => host.remove());
});

const tooltip = () => document.querySelector<HTMLElement>('[data-ouro="tooltip"]');
const frames = () => act(async () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

it("keeps the page and its triggers working, without a tooltip, when the popup's chunk fails to load", async () => {
  const caught = vi.fn();
  const saved = vi.fn();
  const host = document.createElement("div");
  host.style.padding = "120px 400px";
  document.body.append(host);
  hosts.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () =>
    root.render(
      <Boundary onError={caught}>
        <Tooltip content="Save the draft">
          <Button onClick={saved}>Save</Button>
        </Tooltip>
        <Tooltip content="Send the message">
          <Button>Send</Button>
        </Tooltip>
      </Boundary>,
    ),
  );
  const [save, send] = Array.from(host.querySelectorAll<HTMLElement>('[data-ouro="button"]'));

  await pressTab();
  expect(document.activeElement).toBe(save);
  await expect.poll(() => chunk.loads).toBe(1);
  await frames();
  expect(caught).not.toHaveBeenCalled();
  expect(tooltip()).toBeNull();
  await userEvent.click(save!);
  expect(saved).toHaveBeenCalledTimes(1);

  await pressTab();
  expect(document.activeElement).toBe(send);
  await frames();
  expect(tooltip()).toBeNull();
  expect(caught).not.toHaveBeenCalled();
});
