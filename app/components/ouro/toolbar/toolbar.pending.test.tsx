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
  return host;
}

afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  hosts.splice(0).forEach((host) => host.remove());
});

describe("Toolbar pending", () => {
  it("sets aria-busy, dims the control and keeps its name", async () => {
    const items = (pending: boolean) => [{ label: "Mute", pending }, { type: "toggle" as const, label: "Camera", pending }, { label: "Share" }];
    const host = await render(<Toolbar label="Call" items={items(true)} />);
    const control = (name: string) => host.querySelector<HTMLElement>(`[data-ouro-toolbar-stop="${name}"]`)!;
    for (const name of ["Mute", "Camera"]) {
      expect(control(name).getAttribute("aria-busy")).toBe("true");
      expect(control(name).textContent).toContain(name);
      expect(Number(getComputedStyle(control(name)).opacity)).toBeCloseTo(0.55, 2);
    }
    expect(control("Share").hasAttribute("aria-busy")).toBe(false);
    const root = roots[0]!;
    await act(async () => root.render(<Toolbar label="Call" items={items(false)} />));
    expect(control("Mute").hasAttribute("aria-busy")).toBe(false);
    await expect.poll(() => getComputedStyle(control("Mute")).opacity).toBe("1");
  });
});
