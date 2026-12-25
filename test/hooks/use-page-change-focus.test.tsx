import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useRef } from "react";
import { createMemoryRouter, Link, Outlet, RouterProvider } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { usePageChangeFocus } from "~/hooks/use-page-change-focus";

function Root({ withMain }: { withMain: boolean }) {
  usePageChangeFocus();
  return (
    <>
      <nav><Link to="/recipe">Always here</Link></nav>
      {withMain ? <main id="main" tabIndex={-1}><Outlet /></main> : <Outlet />}
    </>
  );
}

function Page({ title, children }: { title: string; children?: React.ReactNode }) {
  return <><title>{title}</title>{children}</>;
}

function OwnFocus() {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return <Page title="Own focus"><h1 ref={heading} tabIndex={-1}>Mine</h1></Page>;
}

function open(withMain = true) {
  const router = createMemoryRouter([{
    path: "/",
    element: <Root withMain={withMain} />,
    children: [
      { index: true, element: <Page title="Recipes"><Link to="/recipe">Soup</Link><Link to="/recipe#steps">Steps</Link><Link to="/own">Own</Link><Link to="/?cook=1">Same page</Link></Page> },
      { path: "recipe", element: <Page title="Tomato Soup">Soup page</Page> },
      { path: "own", element: <OwnFocus /> },
    ],
  }]);
  render(<RouterProvider router={router} />);
  return router;
}

const said = () => [...document.querySelectorAll("[data-ouro-announcer]")].map((region) => region.textContent).filter(Boolean);

describe("usePageChangeFocus", () => {
  afterEach(() => {
    cleanup();
    for (const region of document.querySelectorAll("[data-ouro-announcer]")) region.remove();
  });

  it("says the page a link opened, and moves the focus the link took with it to the page", async () => {
    open();
    expect(document.body).toHaveFocus();
    await userEvent.click(screen.getByRole("link", { name: "Soup" }));
    expect(screen.getByRole("main")).toHaveFocus();
    await waitFor(() => expect(said()).toEqual(["Tomato Soup"]));
  });

  it("says only the latest page", async () => {
    const router = open();
    await act(() => router.navigate("/recipe"));
    await waitFor(() => expect(said()).toEqual(["Tomato Soup"]));
    await act(() => router.navigate("/own"));
    await waitFor(() => expect(said()).toEqual(["Own focus"]));
  });

  it("leaves focus on a control that is still there", async () => {
    open();
    const link = screen.getByRole("link", { name: "Always here" });
    await userEvent.click(link);
    expect(await screen.findByText("Soup page")).toBeInTheDocument();
    expect(link).toHaveFocus();
  });

  it("leaves focus where the page put it, and to the place a link names", async () => {
    const router = open();
    await userEvent.click(screen.getByRole("link", { name: "Own" }));
    expect(screen.getByRole("heading", { name: "Mine" })).toHaveFocus();
    await act(() => router.navigate("/"));
    await userEvent.click(screen.getByRole("link", { name: "Steps" }));
    expect(screen.getByRole("main")).not.toHaveFocus();
  });

  it("says nothing when the address changes on the same page", async () => {
    open();
    const link = screen.getByRole("link", { name: "Same page" });
    await userEvent.click(link);
    expect(link).toHaveFocus();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(said()).toEqual([]);
  });

  it("does without a main landmark", async () => {
    open(false);
    await userEvent.click(screen.getByRole("link", { name: "Soup" }));
    expect(document.body).toHaveFocus();
  });
});
