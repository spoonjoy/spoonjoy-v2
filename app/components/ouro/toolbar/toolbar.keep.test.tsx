import { Toolbar } from "~/components/ouro/toolbar/toolbar";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { act } from "~/lib/ouro/testing/act";

const roots: Root[] = [];
const hosts: Element[] = [];

async function render(node: React.ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  hosts.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return { host, root };
}

afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  hosts.splice(0).forEach((host) => host.remove());
});

describe("Toolbar control that renames itself", () => {
  it("keeps a grouped control's element and focus when its label changes", async () => {
    const items = (label: string) => [{ type: "group" as const, label: "Call", items: [{ label }, { label: "Share" }] }];
    const { host, root } = await render(<Toolbar label="Call" items={items("Mute")} />);
    const first = () => host.querySelector<HTMLElement>('[role="group"] button')!;
    const before = first();
    await act(async () => before.focus());
    await act(async () => root.render(<Toolbar label="Call" items={items("Unmute")} />));
    expect(first()).toBe(before);
    expect(before.textContent).toContain("Unmute");
    expect(document.activeElement).toBe(before);
  });
});
