import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Outlet, RouterProvider, UNSAFE_ErrorResponseImpl as ErrorResponse, createMemoryRouter, redirect, useLoaderData, useRevalidator } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keepPageWhenReloadFails, useQuietReload } from "~/lib/quiet-reload";
import { shouldRevalidate } from "~/root";

afterEach(cleanup);

function openPage() {
  const root = vi.fn(async (): Promise<unknown> => null);
  const page = vi.fn(async (): Promise<unknown> => ({ dish: "Soup" }));
  const other = vi.fn(async (): Promise<unknown> => null);
  function Page() {
    const { dish } = useLoaderData<{ dish: string }>();
    const reload = useQuietReload();
    const { revalidate } = useRevalidator();
    return (
      <>
        <h1>{dish}</h1>
        <input aria-label="Note" />
        <button onClick={() => void reload()}>Reload quietly</button>
        <button onClick={() => void revalidate()}>Reload</button>
      </>
    );
  }
  const router = createMemoryRouter([{
    path: "/",
    loader: root,
    shouldRevalidate,
    Component: Outlet,
    hydrateFallbackElement: <p>Loading</p>,
    errorElement: <p>Error page</p>,
    children: [
      { path: "page", Component: Page, loader: (args) => keepPageWhenReloadFails({ ...args, serverLoader: page as never }) },
      { path: "other", element: <h1>Other</h1>, loader: other },
    ],
  }], { initialEntries: ["/page?week=1"] });
  render(<RouterProvider router={router} />);
  return { root, page, other, router };
}

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("a quiet reload", () => {
  it("shows the new data without loading the root's", async () => {
    const { root, page } = openPage();
    await screen.findByRole("heading", { name: "Soup" });
    page.mockResolvedValueOnce({ dish: "Pie" });
    press("Reload quietly");
    expect(await screen.findByRole("heading", { name: "Pie" })).toBeInTheDocument();
    expect(root).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the server fails", new Error("Unexpected Server Error")],
    ["the server answers with an error status", new ErrorResponse(503, "Service Unavailable", null)],
    ["the server is asked too often", new ErrorResponse(429, "Too Many Requests", null)],
    ["the request times out", new ErrorResponse(408, "Request Timeout", null)],
    ["the connection drops", new TypeError("Load failed")],
  ])("keeps the page and what was typed when %s, that once", async (_case, failure) => {
    const { root, page, router } = openPage();
    const note = await screen.findByRole("textbox", { name: "Note" });
    fireEvent.change(note, { target: { value: "Bring salad" } });
    root.mockRejectedValue(failure);
    page.mockRejectedValue(failure);
    press("Reload quietly");
    await waitFor(() => expect(page).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(router.state.revalidation).toBe("idle"));
    expect(screen.getByRole("heading", { name: "Soup" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Note" })).toBe(note);
    expect(note).toHaveValue("Bring salad");

    // A load the person or the page asked for in the open still says it failed.
    press("Reload");
    expect(await screen.findByText("Error page")).toBeInTheDocument();
  });

  it("follows a redirect, as when the person was signed out", async () => {
    const { page } = openPage();
    await screen.findByRole("heading", { name: "Soup" });
    page.mockRejectedValueOnce(redirect("/other"));
    press("Reload quietly");
    expect(await screen.findByRole("heading", { name: "Other" })).toBeInTheDocument();
  });

  it("shows a refusal, as when the page is no longer theirs", async () => {
    const { page } = openPage();
    await screen.findByRole("heading", { name: "Soup" });
    page.mockRejectedValueOnce(new ErrorResponse(404, "Not Found", null));
    press("Reload quietly");
    expect(await screen.findByText("Error page")).toBeInTheDocument();
  });

  it("lets a page the person is already going to load in full, and is over once it has", async () => {
    const { root, page, other, router } = openPage();
    await screen.findByRole("heading", { name: "Soup" });
    let answer = () => {};
    other.mockReturnValue(new Promise((resolve) => { answer = () => resolve(null); }));
    act(() => void router.navigate("/other"));
    await waitFor(() => expect(root).toHaveBeenCalledTimes(2));
    press("Reload quietly");
    await waitFor(() => expect(root).toHaveBeenCalledTimes(3));
    await act(async () => answer());
    expect(await screen.findByRole("heading", { name: "Other" })).toBeInTheDocument();

    page.mockRejectedValueOnce(new Error("Unexpected Server Error"));
    act(() => void router.navigate("/page?week=1"));
    expect(await screen.findByText("Error page")).toBeInTheDocument();
  });
});
