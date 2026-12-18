import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { OuroProvider, type OuroLinkComponent } from "~/lib/ouro/ouro-provider";
import { RouterLink } from "~/lib/ouro/router-link";
import { act } from "~/lib/ouro/testing/act";
import { DefaultLink } from "~/lib/ouro/use-ouro";

const roots: Root[] = [];
const hosts: Element[] = [];

afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  hosts.splice(0).forEach((host) => host.remove());
});

async function render(node: React.ReactNode): Promise<HTMLAnchorElement> {
  const host = document.createElement("div");
  document.body.append(host);
  hosts.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return host.querySelector("a")!;
}

// The components React rendered the anchor under, nearest first, read from the fiber React keeps on the element.
function renderedBy(element: Element): unknown[] {
  type Fiber = { type: unknown; return: Fiber | null };
  const key = Object.keys(element).find((name) => name.startsWith("__reactFiber$"))!;
  const types: unknown[] = [];
  for (let fiber = (element as unknown as Record<string, Fiber>)[key]!.return; fiber; fiber = fiber.return) types.push(fiber.type);
  return types;
}

describe("RouterLink", () => {
  it("draws an internal href as a plain anchor with no default link component between, inside a provider or without one", async () => {
    for (const node of [<RouterLink key="bare" href="/inbox">Inbox</RouterLink>, <OuroProvider key="provider"><RouterLink href="/inbox">Inbox</RouterLink></OuroProvider>]) {
      const anchor = await render(node);
      expect(anchor.getAttribute("href")).toBe("/inbox");
      expect(renderedBy(anchor)).toContain(RouterLink);
      expect(renderedBy(anchor)).not.toContain(DefaultLink);
    }
  });

  it("still draws an internal href through the app's own link component", async () => {
    const AppLink: OuroLinkComponent = (props) => <a data-app-link="" {...props} />;
    const anchor = await render(
      <OuroProvider linkComponent={AppLink}>
        <RouterLink href="/inbox">Inbox</RouterLink>
      </OuroProvider>,
    );
    expect(anchor.hasAttribute("data-app-link")).toBe(true);
    expect(renderedBy(anchor)).toContain(AppLink);
  });
});
