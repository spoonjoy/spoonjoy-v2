import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { Outlet, RouterProvider, UNSAFE_ErrorResponseImpl as ErrorResponse, createMemoryRouter, redirect, useFetcher, useLoaderData, useRevalidator, useSubmit } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "~/components/ouro/toast/toaster";
import { toast } from "~/lib/ouro/toast";
import { PAGE_MAY_BE_OLD_MESSAGE, isQuietReload, keepOneTimeResult, keepPageWhenReloadFails, usePageForOneTimeResult, useQuietReload } from "~/lib/quiet-reload";
import { shouldRevalidate } from "~/root";

afterEach(() => {
  cleanup();
  toast.dismiss();
});

function openPage(initialEntry = "/page?week=1") {
  const root = vi.fn(async (): Promise<unknown> => null);
  const page = vi.fn(async (): Promise<unknown> => ({ dish: "Soup" }));
  const other = vi.fn(async (): Promise<unknown> => null);
  const save = vi.fn(async (_args: { request: Request }): Promise<unknown> => null);
  function Page() {
    usePageForOneTimeResult();
    const { dish } = useLoaderData<{ dish: string }>();
    const reload = useQuietReload();
    const { revalidate } = useRevalidator();
    const submit = useSubmit();
    const fetcher = useFetcher();
    return (
      <>
        <h1>{dish}</h1>
        <input aria-label="Note" />
        <button onClick={() => void reload()}>Reload quietly</button>
        <button onClick={() => void revalidate()}>Reload</button>
        <button onClick={() => void submit(null, { method: "post" })}>Save with a form</button>
        <button onClick={() => void fetcher.submit(null, { method: "post" })}>Save with a fetcher</button>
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
      { path: "page", Component: Page, action: save, loader: (args) => keepPageWhenReloadFails({ ...args, serverLoader: page as never }) },
      { path: "other", element: <h1>Other</h1>, loader: other },
    ],
  }], { initialEntries: [initialEntry] });
  const { unmount } = render(<RouterProvider router={router} />);
  return { root, page, other, save, router, unmount };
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

  describe("the reload after a once-only result", () => {
    const pageUrl = "http://localhost/page?week=1";
    const result = { link: "Shown once" };
    const saved = (shown: { dish: string }) => ({ ...shown, linkMade: true });

    async function made(request = new Request(pageUrl)) {
      openPage();
      await screen.findByRole("heading", { name: "Soup" });
      keepOneTimeResult(request, result, saved);
    }

    it("keeps the page for a save as early as it can be on screen", async () => {
      // A child's effect runs before its page's own, and after the page is drawn.
      const save = vi.fn(() => keepOneTimeResult(new Request(pageUrl), result, saved));
      function SavesAtOnce() {
        useEffect(save, []);
        return null;
      }
      function Page() {
        usePageForOneTimeResult();
        return <><h1>{useLoaderData<{ dish: string }>().dish}</h1><SavesAtOnce /></>;
      }
      render(<RouterProvider router={createMemoryRouter([{ path: "/page", Component: Page, loader: () => ({ dish: "Soup" }), hydrateFallbackElement: <p>Loading</p> }], { initialEntries: ["/page?week=1"] })} />);
      // The heading can be drawn before the effect runs, so wait for the save itself.
      await waitFor(() => expect(save).toHaveBeenCalled());
      const args = { request: new Request(pageUrl), serverLoader: vi.fn().mockRejectedValue(new Error("Unexpected Server Error")) };
      await expect(keepPageWhenReloadFails(args)).resolves.toEqual({ dish: "Soup", linkMade: true });
    });

    it.each([
      new Error("Unexpected Server Error"),
      new ErrorResponse(500, "Internal Server Error", null),
      new ErrorResponse(408, "Request Timeout", null),
      new ErrorResponse(429, "Too Many Requests", null),
      new TypeError("Load failed"),
    ])("keeps the shown data, with what was saved, for the following failure, once: %s", async (error) => {
      await made();
      const args = { request: new Request(pageUrl), serverLoader: vi.fn().mockRejectedValue(error) };
      await expect(keepPageWhenReloadFails(args)).resolves.toEqual({ dish: "Soup", linkMade: true });
      await expect(keepPageWhenReloadFails(args)).rejects.toBe(error);
    });

    describe("on screen", () => {
      const old = () => screen.queryAllByText(PAGE_MAY_BE_OLD_MESSAGE).length > 0;

      /** Makes the once-only thing, with its reload held until `end` is called. */
      async function makeWithReloadHeld(answer: object) {
        const opened = openPage();
        render(<Toaster />);
        await screen.findByRole("heading", { name: "Soup" });
        opened.save.mockImplementationOnce(async ({ request }) => {
          keepOneTimeResult(request, answer, (shown) => shown);
          return answer;
        });
        let end = { fail: () => {}, load: (_dish: string) => {} };
        const hold = () => opened.page.mockImplementationOnce(() => new Promise((resolve, reject) => {
          end = { fail: () => reject(new Error("Unexpected Server Error")), load: (dish) => resolve({ dish }) };
        }));
        hold();
        press("Save with a form");
        await waitFor(() => expect(opened.page).toHaveBeenCalledTimes(2));
        return { ...opened, hold, fail: () => act(async () => end.fail()), load: (dish: string) => act(async () => end.load(dish)) };
      }

      it("shows the page the answer brought, and doesn't call it old", async () => {
        const { fail } = await makeWithReloadHeld({ ...result, page: { dish: "Pie" } });
        await fail();
        expect(await screen.findByRole("heading", { name: "Pie" })).toBeInTheDocument();
        expect(old()).toBe(false);
      });

      it("says a page kept without the server's word may be old, until it has loaded again", async () => {
        const { fail, hold, load, page } = await makeWithReloadHeld(result);
        await fail();
        await waitFor(() => expect(old()).toBe(true));
        expect(screen.getByRole("heading", { name: "Soup" })).toBeInTheDocument();
        hold();
        press("Reload");
        await waitFor(() => expect(page).toHaveBeenCalledTimes(3));
        // Long enough for a message being taken away to have gone.
        await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
        expect(old()).toBe(true);
        await load("Pie");
        expect(await screen.findByRole("heading", { name: "Pie" })).toBeInTheDocument();
        await waitFor(() => expect(old()).toBe(false));
      });

      it("takes the message away with its page", async () => {
        const { fail, router } = await makeWithReloadHeld(result);
        await fail();
        await waitFor(() => expect(old()).toBe(true));
        await act(() => router.navigate("/other"));
        expect(await screen.findByRole("heading", { name: "Other" })).toBeInTheDocument();
        await waitFor(() => expect(old()).toBe(false));
      });

      it("says nothing when the person leaves before the reload fails", async () => {
        const { fail, router } = await makeWithReloadHeld(result);
        await act(() => router.navigate("/other"));
        await fail();
        expect(await screen.findByRole("heading", { name: "Other" })).toBeInTheDocument();
        expect(old()).toBe(false);
      });

      it("says nothing when a later save has already loaded the page again", async () => {
        const { fail, page } = await makeWithReloadHeld(result);
        page.mockResolvedValueOnce({ dish: "Pie" });
        press("Save with a form");
        expect(await screen.findByRole("heading", { name: "Pie" })).toBeInTheDocument();
        await fail();
        expect(screen.getByRole("heading", { name: "Pie" })).toBeInTheDocument();
        expect(old()).toBe(false);
      });
    });

    it("skips the root only for the matching action and page", async () => {
      await made();
      const args = { nextUrl: new URL(pageUrl), formMethod: "POST" as const, actionResult: result };
      expect(isQuietReload(args)).toBe(true);
      expect(isQuietReload({ ...args, actionResult: { ...result } })).toBe(false);
      expect(isQuietReload({ ...args, nextUrl: new URL("http://localhost/page?week=2") })).toBe(false);
      await keepPageWhenReloadFails({ request: new Request(pageUrl), serverLoader: async () => ({ dish: "Pie" }) });
      expect(isQuietReload(args)).toBe(false);
    });

    it.each([redirect("/other"), new ErrorResponse(403, "Forbidden", null)])("does not hide redirects or refusals: %s", async (error) => {
      await made();
      await expect(keepPageWhenReloadFails({ request: new Request(pageUrl), serverLoader: async () => { throw error; } })).rejects.toBe(error);
    });

    it.each(["before", "after"])("does not keep an interrupted action's page when cancelled %s arming", async (when) => {
      const controller = new AbortController();
      const request = new Request(pageUrl, { signal: controller.signal });
      if (when === "before") controller.abort();
      await made(request);
      controller.abort();
      expect(isQuietReload({ nextUrl: new URL(pageUrl), formMethod: "POST", actionResult: result })).toBe(false);
      const error = new Error("Unexpected Server Error");
      await expect(keepPageWhenReloadFails({ request, serverLoader: async () => { throw error; } })).rejects.toBe(error);
    });

    it("cannot arm a page that is not shown", async () => {
      await made(new Request("http://localhost/other"));
      const error = new Error("Unexpected Server Error");
      await expect(keepPageWhenReloadFails({ request: new Request(pageUrl), serverLoader: async () => { throw error; } })).rejects.toBe(error);
      cleanup();
      keepOneTimeResult(new Request(pageUrl), result, saved);
      expect(isQuietReload({ nextUrl: new URL(pageUrl), formMethod: "POST", actionResult: result })).toBe(false);
    });

    it("clears only the unmounted page's pending result", async () => {
      const first = openPage();
      await screen.findByRole("heading", { name: "Soup" });
      const second = openPage("/page?week=2");
      await waitFor(() => expect(screen.getAllByRole("heading", { name: "Soup" })).toHaveLength(2));
      await act(async () => {});
      const request = new Request("http://localhost/page?week=2");
      keepOneTimeResult(request, result, saved);
      const args = { nextUrl: new URL(request.url), formMethod: "POST" as const, actionResult: result };
      first.unmount();
      expect(isQuietReload(args)).toBe(true);
      second.unmount();
      expect(isQuietReload(args)).toBe(false);
    });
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

  it.each(["Save with a form", "Save with a fetcher"])("shows that the load after a save failed, when it starts during one: %s", async (button) => {
    const { page, save, router } = openPage();
    await screen.findByRole("heading", { name: "Soup" });
    let saved = () => {};
    save.mockReturnValue(new Promise((resolve) => { saved = () => resolve(null); }));
    press(button);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await waitFor(() => expect([router.state.navigation.state, ...[...router.state.fetchers.values()].map(({ state }) => state)]).toContain("submitting"));
    page.mockRejectedValue(new Error("Unexpected Server Error"));
    press("Reload quietly");
    await act(async () => saved());
    expect(await screen.findByText("Error page")).toBeInTheDocument();
  });
});
