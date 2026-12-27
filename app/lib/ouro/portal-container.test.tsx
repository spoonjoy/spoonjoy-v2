import { Popover } from "@base-ui/react/popover";
import { createRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { OuroProvider } from "~/lib/ouro/ouro-provider";
import { PortalScope, usePageEnd, usePortalContainer } from "~/lib/ouro/portal-container";
import { act } from "~/lib/ouro/testing/act";

// A floating layer as Ouro UI's own are built: its Portal takes usePortalContainer's props,
// and what renders inside it sits in a PortalScope. devWarn prints each message once per
// module, so a test that expects no warning names its own component.
function Layer({ name, component = "Layer", children }: { name: string; component?: string; children?: ReactNode }) {
  const portal = usePortalContainer(component);
  return (
    <Popover.Root defaultOpen>
      <Popover.Trigger>{`Open ${name}`}</Popover.Trigger>
      <Popover.Portal {...portal} data-layer={name}>
        <PortalScope>
          <Popover.Positioner>
            <Popover.Popup aria-label={name}>
              {name}
              {children}
            </Popover.Popup>
          </Popover.Positioner>
        </PortalScope>
      </Popover.Portal>
    </Popover.Root>
  );
}

const roots: Root[] = [];
let warn: MockInstance<typeof console.warn>;

beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  warn.mockRestore();
});

/** Renders `node` into a fresh element appended to `parent`. */
async function render(node: ReactNode, parent: Element = document.body) {
  const host = parent.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return host;
}

/** A page with a main landmark, and the element inside it popups render into. */
function page() {
  const main = document.body.appendChild(document.createElement("main"));
  const popups = main.appendChild(document.createElement("div"));
  return { main, popups };
}

const portalOf = (name: string) => document.querySelector(`[data-layer="${name}"]`)!;

describe("usePortalContainer", () => {
  it("leaves a popup at the end of <body>, Base UI's default, without a portalContainer", async () => {
    await render(<Layer name="Tags" />);
    expect(portalOf("Tags").parentElement).toBe(document.body);
  });

  it("renders a popup into OuroProvider's portalContainer, given as an element", async () => {
    const { popups } = page();
    await render(
      <OuroProvider portalContainer={popups}>
        <Layer name="Tags" />
      </OuroProvider>,
    );
    expect(portalOf("Tags").parentElement).toBe(popups);
  });

  it("renders a popup into OuroProvider's portalContainer, given as a ref", async () => {
    const { popups } = page();
    const ref = createRef<HTMLElement>();
    ref.current = popups;
    await render(
      <OuroProvider portalContainer={ref}>
        <Layer name="Tags" />
      </OuroProvider>,
    );
    expect(portalOf("Tags").parentElement).toBe(popups);
  });

  it("renders a popup open on the first render into a portalContainer ref whose element comes later in the page", async () => {
    const ref = createRef<HTMLDivElement>();
    await render(
      <OuroProvider portalContainer={ref}>
        <Layer name="Tags" component="Late" />
        <main>
          <div ref={ref} data-popups="" />
        </main>
      </OuroProvider>,
    );
    await expect.poll(() => portalOf("Tags").parentElement).toBe(document.querySelector("[data-popups]"));
  });

  it("gives popups Base UI's own place again inside an OuroProvider whose portalContainer is null, as an app's own dialog needs", async () => {
    const popups = document.body.appendChild(document.createElement("div"));
    await render(
      <OuroProvider portalContainer={popups}>
        <OuroProvider portalContainer={null}>
          <Layer name="Tags" component="Own" />
        </OuroProvider>
      </OuroProvider>,
    );
    expect(portalOf("Tags").parentElement).toBe(document.body);
  });

  it("renders on the server, where a portal renders nothing and a ref holds no element yet", () => {
    const ref = createRef<HTMLDivElement>();
    const html = renderToString(
      <OuroProvider portalContainer={ref}>
        <Layer name="Tags" component="Served" />
      </OuroProvider>,
    );
    expect(html).toContain("Open Tags");
    expect(html).not.toContain('data-layer="Tags"');
  });

  it("keeps the portalContainer of an outer OuroProvider inside one that does not set it", async () => {
    const { popups } = page();
    await render(
      <OuroProvider portalContainer={popups}>
        <OuroProvider>
          <Layer name="Tags" />
        </OuroProvider>
      </OuroProvider>,
    );
    expect(portalOf("Tags").parentElement).toBe(popups);
  });

  it("renders a popup opened from inside another popup into that popup's portal, not the portalContainer", async () => {
    const { popups } = page();
    await render(
      <OuroProvider portalContainer={popups}>
        <Layer name="Outer">
          <Layer name="Inner" />
        </Layer>
      </OuroProvider>,
    );
    expect(portalOf("Outer").parentElement).toBe(popups);
    expect(portalOf("Inner").parentElement).toBe(portalOf("Outer"));
  });

  it("warns once, in development, when a popup opens outside every landmark of a page that has a main", async () => {
    page();
    await render(
      <>
        <Layer name="Tags" />
        <Layer name="Sort" />
      </>,
    );
    expect(warn.mock.calls).toEqual([
      [
        "[ouro-ui] Layer: the open popup renders outside every landmark, so screen reader users who move by landmark miss it. Fix: <OuroProvider portalContainer={popups}> around the app, with <div ref={popups} /> inside <main>.",
      ],
    ]);
  });

  it("warns for a popup in a section's header, which is no landmark, on a page whose main is a role", async () => {
    const main = document.body.appendChild(document.createElement("div"));
    main.setAttribute("role", "main");
    const header = document.body.appendChild(document.createElement("section")).appendChild(document.createElement("header"));
    await render(
      <OuroProvider portalContainer={header}>
        <Layer name="Tags" component="Header" />
      </OuroProvider>,
    );
    expect(warn.mock.calls.map((call) => call[0])).toEqual([expect.stringMatching(/^\[ouro-ui\] Header: the open popup renders outside every landmark/)]);
  });

  it("does not warn on a page without a main, or for a popup inside a landmark", async () => {
    await render(<Layer name="Tags" component="Quiet" />);
    const { popups } = page();
    await render(
      <OuroProvider portalContainer={popups}>
        <Layer name="Sort" component="Quiet" />
      </OuroProvider>,
    );
    const nav = document.body.appendChild(document.createElement("nav"));
    await render(
      <OuroProvider portalContainer={nav}>
        <Layer name="Filter" component="Quiet" />
      </OuroProvider>,
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not warn for a popup inside a dialog or another popup", async () => {
    page();
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.setAttribute("role", "dialog");
    await render(
      <OuroProvider portalContainer={dialog}>
        <Layer name="Outer" component="Calm">
          <Layer name="Inner" component="Calm" />
        </Layer>
      </OuroProvider>,
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns for the outer popup only when one opens inside another outside every landmark", async () => {
    page();
    await render(
      <Layer name="Outer" component="Around">
        <Layer name="Inner" component="Within" />
      </Layer>,
    );
    expect(portalOf("Inner").parentElement).toBe(portalOf("Outer"));
    expect(warn.mock.calls.map((call) => call[0])).toEqual([expect.stringMatching(/^\[ouro-ui\] Around: /)]);
  });

  describe("holdPage", () => {
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    /** Scrolls the page as a script does, and returns where it is once the next frame paints. */
    async function scrollTo(top: number) {
      window.scrollTo({ top, behavior: "instant" });
      await frame();
      return window.scrollY;
    }

    function Held({ name, open, holdPage = true, children }: { name: string; open: boolean; holdPage?: boolean; children?: ReactNode }) {
      const portal = usePortalContainer("Held", holdPage);
      return (
        <Popover.Root open={open}>
          <Popover.Portal {...portal}>
            <PortalScope>
              <Popover.Positioner>
                <Popover.Popup aria-label={name}>
                  {name}
                  {children}
                </Popover.Popup>
              </Popover.Positioner>
            </PortalScope>
          </Popover.Portal>
        </Popover.Root>
      );
    }

    beforeEach(async () => {
      document.body.appendChild(document.createElement("div")).style.height = "5000px";
      expect(await scrollTo(2000)).toBe(2000);
    });
    afterEach(async () => {
      await scrollTo(0);
    });

    it("with holdPage, keeps the page where it is while the layer is open, and lets it go once it closes", async () => {
      const host = await render(<Held name="Filters" open />);
      expect(await scrollTo(4000)).toBe(2000);
      const root = roots.at(-1)!;
      await act(async () => root.render(<Held name="Filters" open={false} />));
      await expect.poll(() => document.querySelector('[aria-label="Filters"]')).toBeNull();
      expect(await scrollTo(3000)).toBe(3000);
      expect(host.isConnected).toBe(true);
    });

    it("gives the page its own scroll-behavior back once the layer closes", async () => {
      const { style } = document.documentElement;
      const before = style.scrollBehavior;
      style.scrollBehavior = "smooth";
      try {
        await render(<Held name="Filters" open />);
        await expect.poll(() => style.scrollBehavior).toBe("auto");
        await act(async () => roots.at(-1)!.render(<Held name="Filters" open={false} />));
        await expect.poll(() => style.scrollBehavior).toBe("smooth");
      } finally {
        style.scrollBehavior = before;
      }
    });

    it("holds the page for a layer opened inside another portal, and not for a layer without holdPage", async () => {
      await render(
        <Held name="Hint" open holdPage={false}>
          <Held name="Tip" open holdPage={false} />
        </Held>,
      );
      expect(await scrollTo(2500)).toBe(2500);
      await act(async () => roots.splice(0).forEach((root) => root.unmount()));
      expect(await scrollTo(2000)).toBe(2000);
      await render(
        <Held name="Tip" open holdPage={false}>
          <Held name="Inner" open />
        </Held>,
      );
      expect(await scrollTo(3000)).toBe(2000);
      const root = roots.at(-1)!;
      await act(async () =>
        root.render(
          <Held name="Tip" open holdPage={false}>
            <Held name="Inner" open={false} />
          </Held>,
        ),
      );
      await expect.poll(() => document.querySelector('[aria-label="Inner"]')).toBeNull();
      expect(await scrollTo(3000)).toBe(3000);
    });
  });
});

describe("usePageEnd", () => {
  function Panel({ open }: { open: boolean }) {
    const portal = usePortalContainer("Panel");
    return (
      <Popover.Root open={open}>
        <Popover.Portal {...portal} data-layer="Panel">
          <PortalScope>
            <Popover.Positioner>
              <Popover.Popup aria-label="Panel">Panel</Popover.Popup>
            </Popover.Positioner>
          </PortalScope>
        </Popover.Portal>
      </Popover.Root>
    );
  }
  function Ends({ elsewhere }: { elsewhere?: boolean }) {
    usePageEnd(elsewhere);
    return null;
  }
  const ends = () => document.querySelectorAll("body > template").length;

  // WebKit restyles all of the app when it stops or starts being the last child, for any `:where(.x > :not(:last-child))` rule.
  it("keeps the app from being the last child of body before, while and after a layer is open", async () => {
    const host = await render(<Panel open={false} />);
    expect(host.matches(":last-child")).toBe(false);
    const root = roots.at(-1)!;
    await act(async () => root.render(<Panel open />));
    expect(portalOf("Panel").parentElement).toBe(document.body);
    expect(host.matches(":last-child")).toBe(false);
    await act(async () => root.render(<Panel open={false} />));
    await expect.poll(() => document.querySelector('[data-layer="Panel"]')).toBeNull();
    expect(host.matches(":last-child")).toBe(false);
  });

  it("adds one element for every layer on the page, and puts it back for a layer that mounts after it was cleared away", async () => {
    await render(
      <>
        <Ends />
        <Ends />
      </>,
    );
    expect(ends()).toBe(1);
    document.body.replaceChildren();
    await render(<Ends />);
    expect(ends()).toBe(1);
  });

  it("leaves the element where it is when a layer renders again", async () => {
    await render(<Ends />);
    const after = document.body.appendChild(document.createElement("div"));
    await act(async () => roots.at(-1)!.render(<Ends elsewhere={false} />));
    expect(document.body.lastElementChild).toBe(after);
  });

  it("adds nothing for a layer inside another portal, or one that renders into a container", async () => {
    await render(
      <>
        <Ends elsewhere />
        <PortalScope>
          <Ends />
        </PortalScope>
      </>,
    );
    expect(ends()).toBe(0);
  });

  it("adds it for a layer that leaves its container for the end of body", async () => {
    await render(<Ends elsewhere />);
    expect(ends()).toBe(0);
    await act(async () => roots.at(-1)!.render(<Ends />));
    expect(ends()).toBe(1);
  });

  it("takes no room and has nothing to read", async () => {
    await render(<Ends />);
    const end = document.querySelector("body > template")!;
    expect(getComputedStyle(end).display).toBe("none");
    expect(end.textContent).toBe("");
  });
});
