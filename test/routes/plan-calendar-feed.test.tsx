import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Request as UndiciRequest, FormData as UndiciFormData } from "undici";
import { act as actInReact, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, type ComponentProps } from "react";
import { createMemoryRouter, data, Outlet, RouterProvider, useLoaderData, useRouteError } from "react-router";
import { createTestRoutesStub, createTestUser } from "../utils";
import { db } from "~/lib/db.server";
import { sessionStorage } from "~/lib/session.server";
import { D1WriteUnavailableError, D1_WRITE_UNAVAILABLE_MESSAGE } from "~/lib/d1-write-retry.server";
import PlanPage, { action, clientAction, clientLoader, loader } from "~/routes/plan";
import { RouteErrorContent } from "~/components/errors/route-error";
import { Toaster } from "~/components/ouro/toast/toaster";
import { useShowsOneTimeValue } from "~/lib/one-time-value";
import { PAGE_MAY_BE_OLD_MESSAGE, SETTLE_AGAIN_MS } from "~/lib/quiet-reload";
import { shouldRevalidate } from "~/root";
import { CalendarFeed } from "~/components/plan/calendar-feed";
import { planForFeedToken, prismaFeedLinkStore, timeZoneCookie, webcalUrl, type PlanActionAnswer } from "~/domains/planning";
import { cleanupDatabase } from "../helpers/cleanup";

const NOW = new Date("2026-12-16T12:00:00Z");
let chefId: string;
let cookie: string;

function context(env: Record<string, string> | null = {}) {
  return { cloudflare: { env } } as never;
}

async function signIn(userId: string) {
  const session = await sessionStorage.getSession();
  session.set("userId", userId);
  return (await sessionStorage.commitSession(session)).split(";")[0];
}

const PLAN = "/plan?week=2026-11-25";

// The browser's time zone comes too, as from a cook who has been here before: without it the page loads itself again
// as it opens, on a computer that isn't on UTC, and a test takes that for the reload after its action.
const cookies = () => `${cookie}; ${timeZoneCookie(new Intl.DateTimeFormat().resolvedOptions().timeZone).split(";")[0]}`;

function post(fields: Record<string, string>) {
  const form = new UndiciFormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  return new UndiciRequest(`http://localhost:3000${PLAN}`, { method: "POST", headers: { Cookie: cookies() }, body: form }) as unknown as Request;
}

function load(path = PLAN) {
  const request = new UndiciRequest(`http://localhost:3000${path}`, { headers: { Cookie: cookies() } }) as unknown as Request;
  return loader({ request, context: context(), params: {} } as never);
}

async function act(fields: Record<string, string>, env?: Record<string, string> | null) {
  const value = (await action({ request: post(fields), context: context(env), params: {} } as never)) as { type?: string; data?: unknown; init?: { status?: number } | null };
  return value?.type === "DataWithResponseInit" ? { data: value.data as Record<string, unknown>, status: value.init?.status ?? 200 } : { data: value as unknown as Record<string, unknown>, status: 200 };
}

function tokenOf(feedUrl: unknown) {
  return /\/calendar\/([A-Za-z0-9_-]{43})\.ics$/.exec(String(feedUrl))![1];
}

describe("the meal plan's calendar link", () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    await cleanupDatabase();
    const chef = await db.user.create({ data: createTestUser() });
    chefId = chef.id;
    cookie = await signIn(chefId);
  });

  // The page asks whose account the tab is; here the server can't say.
  beforeEach(() => void vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 }))));

  afterEach(async () => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
    await cleanupDatabase();
  });

  describe("action", () => {
    it("makes a link whose address finds the cook's plan, and the page then says when it was made", async () => {
      expect(await load()).toMatchObject({ feedMadeAt: null, viewerId: chefId });
      const made = await act({ intent: "make-feed-link" });
      expect(made.status).toBe(200);
      expect(made.data).toEqual({ intent: "make-feed-link", feedUrl: expect.stringMatching(/^http:\/\/localhost:3000\/calendar\/[A-Za-z0-9_-]{43}\.ics$/), feedMadeAt: NOW.toISOString(), viewerId: chefId, replaced: false, page: await load() });
      expect(await planForFeedToken(prismaFeedLinkStore(db), tokenOf(made.data.feedUrl))).toMatchObject({ ownerId: chefId });
      expect((await load()).feedMadeAt).toBe(NOW.toISOString());
    });

    it("replaces the old link when the cook makes a new one, and says it did", async () => {
      const first = await act({ intent: "make-feed-link" });
      const second = await act({ intent: "make-feed-link" });
      expect(second.data.replaced).toBe(true);
      expect(await planForFeedToken(prismaFeedLinkStore(db), tokenOf(first.data.feedUrl))).toBeNull();
      expect(await planForFeedToken(prismaFeedLinkStore(db), tokenOf(second.data.feedUrl))).toMatchObject({ ownerId: chefId });
    });

    it("puts the link on the site's own address when one is set, and on the request's without an environment", async () => {
      expect((await act({ intent: "make-feed-link" }, { SPOONJOY_BASE_URL: "https://spoonjoy.app" })).data.feedUrl).toMatch(/^https:\/\/spoonjoy\.app\/calendar\//);
      expect((await act({ intent: "make-feed-link" }, null)).data.feedUrl).toMatch(/^http:\/\/localhost:3000\/calendar\//);
    });

    it("turns the link off, and says when there was none", async () => {
      const made = await act({ intent: "make-feed-link" });
      expect(await act({ intent: "revoke-feed-link" })).toEqual({ status: 200, data: { intent: "revoke-feed-link", revoked: true } });
      expect(await planForFeedToken(prismaFeedLinkStore(db), tokenOf(made.data.feedUrl))).toBeNull();
      expect((await load()).feedMadeAt).toBeNull();
      expect(await act({ intent: "revoke-feed-link" })).toEqual({ status: 200, data: { intent: "revoke-feed-link", revoked: false } });
    });

    it("says so when the database is busy", async () => {
      vi.spyOn(db.calendarFeed, "upsert").mockRejectedValueOnce(new D1WriteUnavailableError("calendar_feed.make", new Error("busy")));
      const result = await act({ intent: "make-feed-link" });
      expect(result.status).toBe(503);
      expect(result.data).toMatchObject({ intent: "make-feed-link", error: D1_WRITE_UNAVAILABLE_MESSAGE });
    });
  });

  describe("page", () => {
    // How many of its loader's answers the page has shown: one to open the page, and another after each action. The
    // loader answers before React has the answer, so counting the loader's own calls ends a wait too soon (#1091).
    let loads = 0;

    function CountedPlanPage(props: ComponentProps<typeof PlanPage>) {
      const answer = useLoaderData();
      useEffect(() => {
        loads += 1;
      }, [answer]);
      return <PlanPage {...props} />;
    }

    function renderLive() {
      loads = 0;
      const Stub = createTestRoutesStub([{
        path: "/plan",
        Component: CountedPlanPage,
        loader: ({ request }: { request: Request }) => clientLoader({ request, serverLoader: () => load() } as never),
        action: ({ request }: { request: Request }) => clientAction({
          request,
          serverAction: async () => (await act(Object.fromEntries(await request.formData()) as Record<string, string>)).data,
        } as never),
      }]);
      render(<Stub initialEntries={["/plan"]} />);
      return screen.findByRole("heading", { level: 1 });
    }

    function sheet() {
      return screen.findByRole("dialog", { name: "Add your meal plan to a calendar" });
    }

    function ErrorPage() {
      return <><p>Error page</p><RouteErrorContent error={useRouteError()} /></>;
    }

    /** The plan in a router that runs its clientAction and clientLoader, as a browser does. */
    async function renderWithClient() {
      const pageLoader = vi.fn(() => load());
      const rootLoader = vi.fn(() => null);
      const serverAction = vi.fn(async (request: Request): Promise<unknown> => {
        const { data: answer, status } = await act(Object.fromEntries(await request.formData()) as Record<string, string>);
        return data(answer, { status });
      });
      const router = createMemoryRouter([{
        path: "/",
        Component: Outlet,
        loader: rootLoader,
        shouldRevalidate,
        hydrateFallbackElement: <p>Loading</p>,
        errorElement: <ErrorPage />,
        children: [{
          path: "plan",
          Component: PlanPage,
          loader: ({ request }) => clientLoader({ request, serverLoader: pageLoader } as never),
          // Single fetch gives the clientAction the answer's data, without its wrapper.
          action: async ({ request }) => {
            let status = 200;
            const answer = await clientAction({
              request,
              serverAction: async () => {
                const sent = (await serverAction(request)) as ReturnType<typeof data>;
                status = sent.init?.status ?? 200;
                return sent.data;
              },
            } as never);
            return status === 200 ? answer : data(answer, { status });
          },
        }],
      }], { initialEntries: ["/plan"] });
      render(<RouterProvider router={router} />);
      await screen.findByRole("heading", { level: 1 });
      const settled = () => waitFor(() => expect([router.state.navigation, ...router.state.fetchers.values()].every(({ state }) => state === "idle")).toBe(true));
      return { router, pageLoader, rootLoader, serverAction, settled };
    }

    async function makeLinkWithFailedReload(user: ReturnType<typeof userEvent.setup>, button: string, before?: (page: Awaited<ReturnType<typeof renderWithClient>>) => Promise<void>) {
      const page = await renderWithClient();
      await before?.(page);
      await user.click(screen.getByRole("button", { name: "Add to calendar" }));
      page.pageLoader.mockRejectedValue(new Error("Unexpected Server Error"));
      page.rootLoader.mockImplementation(() => { throw new Error("Unexpected Server Error"); });
      await user.click(within(await sheet()).getByRole("button", { name: button }));
      await waitFor(() => expect(page.pageLoader).toHaveBeenCalledTimes(2));
      await page.settled();
      // The router settles before React has drawn the link it brought.
      await screen.findByRole("textbox", { name: "Calendar link" });
      return page;
    }

    it("keeps the sheet, new link and Copy link when the load after making it fails", async () => {
      const user = userEvent.setup();
      const { rootLoader } = await makeLinkWithFailedReload(user, "Make a calendar link");

      const dialog = screen.getByRole("dialog", { name: "Add your meal plan to a calendar" });
      const field = within(dialog).getByRole("textbox", { name: "Calendar link" }) as HTMLInputElement;
      expect(within(dialog).getByRole("button", { name: "Copy link" })).toBeInTheDocument();
      expect(await planForFeedToken(prismaFeedLinkStore(db), tokenOf(field.value))).toMatchObject({ ownerId: chefId });
      expect(rootLoader).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("Error page")).toBeNull();

      // This exception belongs to making the once-only link, not to turning it off or another save.
      await user.click(within(dialog).getByRole("button", { name: "Turn off link" }));
      expect(await screen.findByText("Error page")).toBeInTheDocument();
      // Turned off, the link shows nowhere again.
      expect(screen.queryByRole("textbox", { name: "Calendar link" })).toBeNull();
    });

    /** Sends the plan's form for a note, as pressing it does. */
    function addNote({ router }: Awaited<ReturnType<typeof renderWithClient>>) {
      const formData = new FormData();
      for (const [name, value] of Object.entries({ intent: "add-note", date: "2026-11-26", mealType: "lunch", title: "Soup from the freezer" })) formData.set(name, value);
      return actInReact(() => router.navigate("/plan", { formMethod: "post", formData }));
    }

    it("shows the new link when the sheet is closed and a meal is added while it is being made", async () => {
      const user = userEvent.setup();
      const page = await renderWithClient();
      let made = () => {};
      const held = new Promise<void>((resolve) => { made = resolve; });
      const answer = page.serverAction.getMockImplementation()!;
      page.serverAction.mockImplementationOnce(async (request) => { await held; return answer(request); });
      await user.click(screen.getByRole("button", { name: "Add to calendar" }));
      await user.click(within(await sheet()).getByRole("button", { name: "Make a calendar link" }));
      await user.click(within(await sheet()).getByRole("button", { name: "Close" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await addNote(page);
      expect(await screen.findByText("Soup from the freezer")).toBeInTheDocument();
      await actInReact(async () => made());
      await page.settled();
      await user.click(screen.getByRole("button", { name: "Add to calendar" }));
      const field = within(await sheet()).getByRole("textbox", { name: "Calendar link" }) as HTMLInputElement;
      expect(await planForFeedToken(prismaFeedLinkStore(db), tokenOf(field.value))).toMatchObject({ ownerId: chefId });
    });

    it("says a link was turned off only until the plan loads again, when it may have been made anew elsewhere", async () => {
      const user = userEvent.setup();
      await act({ intent: "make-feed-link" });
      const page = await renderWithClient();
      await user.click(screen.getByRole("button", { name: "Add to calendar" }));
      await user.click(within(await sheet()).getByRole("button", { name: "Turn off link" }));
      expect(await within(await sheet()).findByText(/Turned off your calendar link/)).toBeInTheDocument();
      await page.settled();
      expect(within(await sheet()).getByRole("button", { name: "Make a calendar link" })).toBeInTheDocument();
      await actInReact(async () => void await act({ intent: "make-feed-link" }));
      await addNote(page);
      expect(await within(await sheet()).findByText(/You made your link on/)).toBeInTheDocument();
      expect(within(await sheet()).queryByText(/Turned off your calendar link/)).toBeNull();
      expect(within(await sheet()).getByRole("button", { name: "Turn off link" })).toBeInTheDocument();
    });

    describe("turned off while another is being made", () => {
      /** A link made earlier, then Make a new link pressed: `making` plays the server's part. */
      async function makeAnother(making: (save: () => Promise<unknown>) => Promise<unknown>) {
        const user = userEvent.setup();
        await act({ intent: "make-feed-link" });
        const page = await renderWithClient();
        const answer = page.serverAction.getMockImplementation()!;
        page.serverAction.mockImplementationOnce((request) => making(() => answer(request)));
        await user.click(screen.getByRole("button", { name: "Add to calendar" }));
        await user.click(within(await sheet()).getByRole("button", { name: "Make a new link" }));
        await waitFor(() => expect(page.serverAction).toHaveBeenCalledTimes(1));
        const turnOff = async () => {
          const button = within(await sheet()).getByRole("button", { name: "Turn off link" });
          expect(button).toBeEnabled();
          await user.click(button);
        };
        /** Waits for the plan to have loaded again after Turn off, with the new link's answer still held. */
        const off = async () => {
          expect(await within(await sheet()).findByText(/Turned off your calendar link/)).toBeInTheDocument();
          await waitFor(() => expect([...page.router.state.fetchers.values()].some(({ state }) => state === "loading")).toBe(false));
          expect(within(await sheet()).queryByRole("button", { name: "Turn off link" })).toBeNull();
        };
        return { ...page, turnOff, off };
      }

      function held() {
        let end = () => {};
        const until = new Promise<void>((resolve) => { end = resolve; });
        return { until, end: () => actInReact(async () => end()) };
      }

      const link = () => screen.queryByRole("textbox", { name: "Calendar link" }) as HTMLInputElement | null;

      it("goes off, though making the new one never gets an answer", async () => {
        const { until, end } = held();
        const page = await makeAnother(async () => { await until; return data(null); });
        await page.turnOff();
        await page.off();
        await end();
        await page.settled();
        await waitFor(() => expect(screen.getByRole("button", { name: "Make a calendar link" })).toBeEnabled());
        expect(link()).toBeNull();
        expect(await db.calendarFeed.count()).toBe(0);
      });

      it("shows the new one when it was made after the old one was turned off, though its answer came before Turn off's", async () => {
        const [turnedOff, told] = [held(), held()];
        const page = await makeAnother(async (save) => { await turnedOff.until; return save(); });
        const answer = page.serverAction.getMockImplementation()!;
        page.serverAction.mockImplementationOnce(async (request) => { const off = await answer(request); await told.until; return off; });
        await page.turnOff();
        await waitFor(async () => expect(await db.calendarFeed.count()).toBe(0));
        await turnedOff.end();
        await waitFor(async () => expect(await db.calendarFeed.count()).toBe(1));
        await waitFor(() => expect(within(screen.getByRole("dialog")).getByText(/is checking whether/)).toBeInTheDocument());
        await waitFor(() => expect(screen.getByRole("button", { name: /^Make a/ })).not.toHaveAttribute("aria-busy", "true"));
        expect(link()).toBeNull();
        await told.end();
        await waitFor(() => expect(link()).not.toBeNull());
        expect(await planForFeedToken(prismaFeedLinkStore(db), tokenOf(link()!.value))).toMatchObject({ ownerId: chefId });
      });

      it("never shows the new one, when it was made first and its answer comes after", async () => {
        const { until, end } = held();
        let saved = false;
        const page = await makeAnother(async (save) => { const answer = await save(); saved = true; await until; return answer; });
        await waitFor(() => expect(saved).toBe(true));
        await page.turnOff();
        await page.off();
        expect(await db.calendarFeed.count()).toBe(0);
        let loaded = () => {};
        const loading = new Promise<void>((resolve) => { loaded = resolve; });
        const loads = page.pageLoader.mock.calls.length;
        page.pageLoader.mockImplementationOnce(async () => { await loading; return load(); });
        await end();
        await waitFor(() => expect(page.pageLoader).toHaveBeenCalledTimes(loads + 1));
        expect(link()).toBeNull();
        await actInReact(async () => loaded());
        await page.settled();
        await waitFor(() => expect(screen.getByRole("button", { name: "Make a calendar link" })).toBeEnabled());
        expect(link()).toBeNull();
      });

      it("shows the new one, which works, when the server made it after turning the old one off", async () => {
        const { until, end } = held();
        const page = await makeAnother(async (save) => { await until; return save(); });
        await page.turnOff();
        await page.off();
        await end();
        await waitFor(() => expect(link()).not.toBeNull());
        await page.settled();
        expect(await planForFeedToken(prismaFeedLinkStore(db), tokenOf(link()!.value))).toMatchObject({ ownerId: chefId });
        expect(screen.queryByText(/Turned off your calendar link/)).toBeNull();
      });

      it("shows the new one, which works, when turning off gets no answer", async () => {
        const { until, end } = held();
        const page = await makeAnother(async (save) => { const answer = await save(); await until; return answer; });
        page.serverAction.mockImplementationOnce(async () => data(null, { status: 503 }));
        await page.turnOff();
        await waitFor(() => expect(page.serverAction).toHaveBeenCalledTimes(2));
        await waitFor(() => expect([...page.router.state.fetchers.values()].filter(({ state }) => state === "submitting")).toHaveLength(1));
        await end();
        await waitFor(() => expect(link()).not.toBeNull());
        await page.settled();
        expect(await planForFeedToken(prismaFeedLinkStore(db), tokenOf(link()!.value))).toMatchObject({ ownerId: chefId });
      });
    });

    describe("when turning it off gets no word on whether it did", () => {
      const field = () => screen.queryByRole("textbox", { name: "Calendar link" }) as HTMLInputElement | null;
      const press = async (user: ReturnType<typeof userEvent.setup>, name: string) => user.click(await screen.findByRole("button", { name }));

      it("keeps the reason on the sheet beside the link, once the plan has loaded, when the database was busy", async () => {
        const user = userEvent.setup();
        const page = await renderWithClient();
        await press(user, "Add to calendar");
        await press(user, "Make a calendar link");
        await waitFor(() => expect(field()).not.toBeNull());
        await page.settled();
        page.serverAction.mockImplementationOnce(async () => data({ intent: "revoke-feed-link", error: D1_WRITE_UNAVAILABLE_MESSAGE }, { status: 503 }));
        const loads = page.pageLoader.mock.calls.length;
        await press(user, "Turn off link");
        await waitFor(() => expect(page.pageLoader).toHaveBeenCalledTimes(loads + 1));
        await waitFor(() => expect(field()).not.toBeNull());
        await waitFor(() => expect(page.router.state.revalidation).toBe("idle"));
        expect(within(await sheet()).getByRole("alert")).toHaveTextContent(D1_WRITE_UNAVAILABLE_MESSAGE);
      });

      /** Makes a link and presses Turn off, which ends without a word. The plan's next load is `next`'s. */
      async function turnOffWithoutAWord(next: (page: Awaited<ReturnType<typeof renderWithClient>>) => void) {
        const user = userEvent.setup();
        const page = await renderWithClient();
        await press(user, "Add to calendar");
        await press(user, "Make a calendar link");
        await waitFor(() => expect(field()).not.toBeNull());
        await page.settled();
        const made = field()!.value;
        page.serverAction.mockImplementationOnce(async () => data(null, { status: 503 }));
        next(page);
        const loads = page.pageLoader.mock.calls.length;
        await press(user, "Turn off link");
        await waitFor(() => expect(page.pageLoader).toHaveBeenCalledTimes(loads + 1));
        return { user, page, made };
      }

      it("says it is checking, and has the link again once the plan lists it, though the sheet was closed meanwhile", async () => {
        let end = () => {};
        const held = new Promise<void>((resolve) => { end = resolve; });
        const { user, page, made } = await turnOffWithoutAWord(({ pageLoader }) => pageLoader.mockImplementationOnce(async () => { await held; return load(); }));
        expect(await screen.findByText("Spoonjoy is checking whether your new link still works.")).toBeInTheDocument();
        expect(screen.queryByText(/can't show it again/)).toBeNull();
        expect(field()).toBeNull();
        await press(user, "Close");
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        await actInReact(async () => end());
        await waitFor(() => expect(page.router.state.revalidation).toBe("idle"));
        await press(user, "Add to calendar");
        await waitFor(() => expect(field()).toHaveValue(made));
      });

      it.each(["online", "focus", "pageshow", "visibilitychange"])("asks again on %s when that load got no answer either", async (event) => {
        const { page, made } = await turnOffWithoutAWord(({ pageLoader }) => pageLoader.mockRejectedValueOnce(new TypeError("Failed to fetch")));
        await waitFor(() => expect(page.router.state.revalidation).toBe("idle"));
        expect(field()).toBeNull();
        await actInReact(async () => void window.dispatchEvent(new Event(event)));
        await waitFor(() => expect(field()).toHaveValue(made));
      });

      it("asks again by itself, waiting longer each time, when the plan doesn't load, until it does", async () => {
        const { page, made } = await turnOffWithoutAWord(({ pageLoader }) => {
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
          pageLoader.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockRejectedValueOnce(new TypeError("Failed to fetch"));
        });
        try {
          const loads = page.pageLoader.mock.calls.length;
          await actInReact(async () => void (await vi.advanceTimersByTimeAsync(SETTLE_AGAIN_MS)));
          expect(page.pageLoader).toHaveBeenCalledTimes(loads + 1);
          expect(screen.getByText("Spoonjoy is checking whether your new link still works.")).toBeInTheDocument();
          await actInReact(async () => void (await vi.advanceTimersByTimeAsync(SETTLE_AGAIN_MS)));
          expect(page.pageLoader).toHaveBeenCalledTimes(loads + 1);
          await actInReact(async () => void (await vi.advanceTimersByTimeAsync(SETTLE_AGAIN_MS)));
          await waitFor(() => expect(field()).toHaveValue(made));
          await waitFor(() => expect(page.router.state.revalidation).toBe("idle"));
          await actInReact(async () => {});
          await actInReact(async () => void (await vi.advanceTimersByTimeAsync(SETTLE_AGAIN_MS * 20)));
          expect(page.pageLoader).toHaveBeenCalledTimes(loads + 2);
        } finally {
          vi.useRealTimers();
        }
      });

      it("never cuts a slow load short, and stops asking once the person has left", async () => {
        let fail = () => {};
        const slow = new Promise<never>((_, reject) => { fail = () => reject(new TypeError("Failed to fetch")); });
        const { page } = await turnOffWithoutAWord(({ pageLoader }) => {
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
          pageLoader.mockImplementationOnce(() => slow);
        });
        try {
          const loads = page.pageLoader.mock.calls.length;
          await actInReact(async () => void (await vi.advanceTimersByTimeAsync(SETTLE_AGAIN_MS * 4)));
          expect(page.pageLoader).toHaveBeenCalledTimes(loads);
          await actInReact(async () => fail());
          await waitFor(() => expect(page.router.state.revalidation).toBe("idle"));
          await actInReact(() => page.router.navigate("/"));
          const rootLoads = page.rootLoader.mock.calls.length;
          await actInReact(async () => void (await vi.advanceTimersByTimeAsync(SETTLE_AGAIN_MS * 100)));
          expect(page.pageLoader).toHaveBeenCalledTimes(loads);
          expect(page.rootLoader).toHaveBeenCalledTimes(rootLoads);
        } finally {
          vi.useRealTimers();
        }
      });

      it("is said to be in doubt on the error page while turning it off has no answer yet", async () => {
        const user = userEvent.setup();
        const page = await renderWithClient();
        await press(user, "Add to calendar");
        await press(user, "Make a calendar link");
        await waitFor(() => expect(field()).not.toBeNull());
        await page.settled();
        let answer = () => {};
        const ending = new Promise<void>((resolve) => { answer = resolve; });
        page.serverAction.mockImplementationOnce(async () => { await ending; return data(null, { status: 503 }); });
        await press(user, "Turn off link");
        await waitFor(() => expect(field()).toBeNull());
        page.serverAction.mockImplementationOnce(async () => data({ intent: "add-note" }));
        page.pageLoader.mockRejectedValue(new Error("Unexpected Server Error"));
        const formData = new FormData();
        formData.set("intent", "add-note");
        await actInReact(() => page.router.navigate("/plan", { formMethod: "post", formData }));
        expect(await screen.findByText(/hasn't confirmed whether your new link/)).toBeInTheDocument();
        expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute("href", "/plan");
        await actInReact(async () => answer());
      });

      it("doesn't say it is checking a link that is surely off, while the plan loads", async () => {
        const user = userEvent.setup();
        const page = await renderWithClient();
        await press(user, "Add to calendar");
        await press(user, "Make a calendar link");
        await waitFor(() => expect(field()).not.toBeNull());
        await page.settled();
        let end = () => {};
        const held = new Promise<void>((resolve) => { end = resolve; });
        page.pageLoader.mockImplementationOnce(async () => { await held; return load(); });
        await press(user, "Turn off link");
        expect(await screen.findByText(/Turned off your calendar link/)).toBeInTheDocument();
        expect(screen.queryByText(/is checking whether/)).toBeNull();
        expect(field()).toBeNull();
        await actInReact(async () => end());
        await page.settled();
      });

      it("has a link whose answer came first, once the plan has loaded after Turn off", async () => {
        const user = userEvent.setup();
        await act({ intent: "make-feed-link" });
        const page = await renderWithClient();
        await press(user, "Add to calendar");
        let made = () => {};
        const making = new Promise<void>((resolve) => { made = resolve; });
        const answer = page.serverAction.getMockImplementation()!;
        page.serverAction.mockImplementationOnce(async (request) => { const saved = await answer(request); await making; return saved; });
        await press(user, "Make a new link");
        let off = () => {};
        const ending = new Promise<void>((resolve) => { off = resolve; });
        page.serverAction.mockImplementationOnce(async () => { await ending; return data(null, { status: 503 }); });
        await press(user, "Turn off link");
        await waitFor(() => expect(page.serverAction).toHaveBeenCalledTimes(2));
        await actInReact(async () => made());
        await waitFor(() => expect(page.pageLoader).toHaveBeenCalledTimes(2));
        await waitFor(() => expect([...page.router.state.fetchers.values()].some(({ state }) => state === "loading")).toBe(false));
        expect(field()).toBeNull();
        expect(screen.queryByText(/can't show it again/)).toBeNull();
        await actInReact(async () => off());
        await waitFor(() => expect(field()).not.toBeNull());
        expect(await planForFeedToken(prismaFeedLinkStore(db), tokenOf(field()!.value))).toMatchObject({ ownerId: chefId });
      });
    });

    it("takes a new link off the sheet when the person comes back to a tab that is another account's by now", async () => {
      const user = userEvent.setup();
      const page = await renderWithClient();
      await user.click(screen.getByRole("button", { name: "Add to calendar" }));
      await user.click(within(await sheet()).getByRole("button", { name: "Make a calendar link" }));
      expect(await within(await sheet()).findByRole("textbox", { name: "Calendar link" })).toBeInTheDocument();
      await page.settled();
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: { id: "somebody-else" } })));
      await actInReact(async () => void window.dispatchEvent(new Event("focus")));
      await waitFor(() => expect(screen.queryByRole("textbox", { name: "Calendar link" })).toBeNull());
    });

    it("waits for the link to be turned off before making another, and shows the new one though the plan can't load again", async () => {
      const user = userEvent.setup();
      const page = await renderWithClient();
      await user.click(screen.getByRole("button", { name: "Add to calendar" }));
      await user.click(within(await sheet()).getByRole("button", { name: "Make a calendar link" }));
      const field = async () => (await within(await sheet()).findByRole("textbox", { name: "Calendar link" })) as HTMLInputElement;
      const first = (await field()).value;
      await page.settled();
      let off = () => {};
      const held = new Promise<void>((resolve) => { off = resolve; });
      const answer = page.serverAction.getMockImplementation()!;
      page.serverAction.mockImplementationOnce(async (request) => { await held; return answer(request); });
      await user.click(within(await sheet()).getByRole("button", { name: "Turn off link" }));
      expect(within(await sheet()).getByRole("button", { name: "Make a new link" })).toBeDisabled();
      await actInReact(async () => off());
      const again = await within(await sheet()).findByRole("button", { name: "Make a calendar link" });
      await waitFor(() => expect(again).toBeEnabled());
      await page.settled();
      page.pageLoader.mockRejectedValueOnce(new Error("Unexpected Server Error"));
      await user.click(again);
      const link = (await field()).value;
      expect(link).not.toBe(first);
      expect(await planForFeedToken(prismaFeedLinkStore(db), tokenOf(link))).toMatchObject({ ownerId: chefId });
    });

    it("takes a new link off the sheet once the plan says another replaced it, as from another tab", async () => {
      const user = userEvent.setup();
      const page = await renderWithClient();
      await user.click(screen.getByRole("button", { name: "Add to calendar" }));
      await user.click(within(await sheet()).getByRole("button", { name: "Make a calendar link" }));
      expect(await within(await sheet()).findByRole("textbox", { name: "Calendar link" })).toBeInTheDocument();
      await page.settled();
      await actInReact(async () => {
        await act({ intent: "make-feed-link" });
        await db.calendarFeed.updateMany({ data: { createdAt: new Date("2026-12-17T12:00:00Z") } });
      });
      await addNote(page);
      expect(await within(await sheet()).findByText(/You made your link on/)).toHaveTextContent("Dec 17, 2026");
      expect(within(await sheet()).queryByRole("textbox", { name: "Calendar link" })).toBeNull();
    });

    it("puts the link on the error page when a meal's reload fails, and opens the sheet with it once the plan is back", async () => {
      const user = userEvent.setup();
      const page = await renderWithClient();
      await user.click(screen.getByRole("button", { name: "Add to calendar" }));
      await user.click(within(await sheet()).getByRole("button", { name: "Make a calendar link" }));
      const link = ((await within(await sheet()).findByRole("textbox", { name: "Calendar link" })) as HTMLInputElement).value;
      await page.settled();
      page.pageLoader.mockRejectedValueOnce(new Error("Unexpected Server Error"));
      await addNote(page);
      expect(await screen.findByText("Your new calendar link is ready")).toBeInTheDocument();
      expect(screen.getByRole("textbox", { name: "Calendar link" })).toHaveValue(link);
      await actInReact(() => page.router.navigate("/plan"));
      expect(within(await sheet()).getByRole("textbox", { name: "Calendar link" })).toHaveValue(link);
      expect(within(await sheet()).getByRole("status")).toHaveTextContent("Copy your calendar link now: Spoonjoy shows it only this once.");
    });

    it("shows a meal planned since the page loaded, on the plan kept with a new link", async () => {
      await makeLinkWithFailedReload(userEvent.setup(), "Make a calendar link", async () => {
        expect(screen.queryByText("Soup from the freezer")).toBeNull();
        await act({ intent: "add-note", date: "2026-11-26", mealType: "lunch", title: "Soup from the freezer" });
      });
      // The sheet is over the plan, so the plan is hidden from assistive technology.
      expect(await screen.findByText("Soup from the freezer")).toBeInTheDocument();
    });

    it("keeps the new link, and when it was made, when the server couldn't read the plan for its answer", async () => {
      const user = userEvent.setup();
      // The message is a dialog to assistive technology too, so the sheet goes by its name.
      const calendar = () => screen.findByRole("dialog", { name: "Add your meal plan to a calendar" });
      render(<Toaster />);
      await makeLinkWithFailedReload(user, "Make a calendar link", async ({ serverAction }) => {
        serverAction.mockImplementationOnce(async (request) => data({ ...(await act(Object.fromEntries(await request.formData()) as Record<string, string>)).data, page: undefined }));
      });
      expect(within(await calendar()).getByRole("textbox", { name: "Calendar link" })).toBeInTheDocument();
      expect((await screen.findAllByText(PAGE_MAY_BE_OLD_MESSAGE)).length).toBeGreaterThan(0);
      await user.click(within(await calendar()).getByRole("button", { name: "Close" }));
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add your meal plan to a calendar" })).toBeNull());
      await user.click(screen.getByRole("button", { name: "Add to calendar" }));
      expect(within(await calendar()).getByText(/You made your link on/)).toHaveTextContent("Dec 16, 2026");
    });

    it.each([["a first link", false], ["a link in place of an older one", true]])("says when the link was made on opening the sheet again after that failed load, for %s", async (_, older) => {
      if (older) {
        await act({ intent: "make-feed-link" });
        await db.calendarFeed.updateMany({ data: { createdAt: new Date("2026-12-01T12:00:00Z") } });
      }
      const user = userEvent.setup();
      await makeLinkWithFailedReload(user, older ? "Make a new link" : "Make a calendar link");

      await user.click(within(await sheet()).getByRole("button", { name: "Close" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await user.click(screen.getByRole("button", { name: "Add to calendar" }));
      expect(within(await sheet()).queryByRole("textbox", { name: "Calendar link" })).toBeNull();
      expect(within(await sheet()).getByText(/You made your link on/)).toHaveTextContent("Dec 16, 2026");
      expect(within(await sheet()).getByRole("button", { name: "Turn off link" })).toBeInTheDocument();
    });

    it.each([
      // Either way it may be off by now, so the sheet doesn't offer it, and the plan can't say yet.
      ["gets no answer", async () => { throw new TypeError("Failed to fetch"); }],
      ["finds the database busy", async () => data({ intent: "revoke-feed-link", error: D1_WRITE_UNAVAILABLE_MESSAGE }, { status: 503 })],
    ])("still offers to turn the link off when turning it off after that failed load %s", async (_, refuse) => {
      const user = userEvent.setup();
      const { serverAction, settled } = await makeLinkWithFailedReload(user, "Make a calendar link");
      serverAction.mockImplementationOnce(refuse);
      await user.click(within(await sheet()).getByRole("button", { name: "Turn off link" }));
      await waitFor(() => expect(serverAction).toHaveBeenCalledTimes(2));
      await settled();
      expect(await within(await sheet()).findByText("Spoonjoy is checking whether your new link still works.")).toBeInTheDocument();
      expect(within(await sheet()).queryByRole("textbox", { name: "Calendar link" })).toBeNull();
      expect(within(await sheet()).queryByText(/Made your calendar link/)).toBeNull();
      expect(within(await sheet()).getByRole("button", { name: "Turn off link" })).toBeInTheDocument();
      expect(within(await sheet()).queryByRole("button", { name: "Make a calendar link" })).toBeNull();
      expect(await db.calendarFeed.count()).toBe(1);
    });

    it.each([
      null,
      { intent: "make-feed-link", error: D1_WRITE_UNAVAILABLE_MESSAGE },
      { intent: "make-feed-link", feedUrl: "", feedMadeAt: "" },
      { intent: "add-note" },
    ])("does not protect a reload without a new calendar link: %s", async (answer) => {
      await renderLive();
      const request = new Request("http://localhost:3000/plan", { method: "POST", body: new URLSearchParams({ intent: "add-note" }) });
      let answered: unknown;
      await actInReact(async () => { answered = await clientAction({ request, serverAction: async () => answer } as never); });
      expect(answered).toBe(answer);
      const failure = new Error("Unexpected Server Error");
      await expect(clientLoader({ request, serverLoader: async () => { throw failure; } } as never)).rejects.toBe(failure);
    });

    it("makes a link and shows it once, to copy or open in a calendar app", async () => {
      const user = userEvent.setup();
      await renderLive();

      await user.click(screen.getByRole("button", { name: "Add to calendar" }));
      expect(within(await sheet()).getByText(/Anyone with the link can see your plan/)).toBeTruthy();
      expect(within(await sheet()).queryByRole("button", { name: "Turn off link" })).toBeNull();
      await user.click(within(await sheet()).getByRole("button", { name: "Make a calendar link" }));

      const field = (await within(await sheet()).findByRole("textbox", { name: "Calendar link" })) as HTMLInputElement;
      // The link can show before the page's reload after the action lands; waiting for it keeps that update inside
      // the test's act(), instead of during the database read below (#1091).
      await waitFor(() => expect(loads).toBe(2));
      expect(within(await sheet()).getByRole("status")).toHaveTextContent("Made your calendar link. Copy it now: Spoonjoy shows it only this once.");
      // The button that made it is gone, so the link takes the focus.
      expect(field).toHaveFocus();
      expect(within(await sheet()).getByText(/Using Google Calendar\?/)).toBeTruthy();
      // The link is a secret, so analytics records nothing inside the sheet.
      expect((await sheet()).querySelector(".ph-no-capture")).toBeTruthy();
      expect(field.readOnly).toBe(true);
      expect(await planForFeedToken(prismaFeedLinkStore(db), tokenOf(field.value))).toMatchObject({ ownerId: chefId });
      expect(within(await sheet()).getByRole("link", { name: "Open in calendar app" })).toHaveAttribute("href", webcalUrl(field.value));
      expect(within(await sheet()).getByRole("button", { name: "Copy link" })).toBeTruthy();
      expect(within(await sheet()).queryByRole("button", { name: "Make a new link" })).toBeNull();
    });

    it("never shows a link again once its sheet closes: it says when the link was made, and makes a new one or turns it off", async () => {
      const user = userEvent.setup();
      await renderLive();
      await user.click(screen.getByRole("button", { name: "Add to calendar" }));
      await user.click(within(await sheet()).getByRole("button", { name: "Make a calendar link" }));
      expect(await within(await sheet()).findByRole("textbox", { name: "Calendar link" })).toBeTruthy();

      // Closed and opened again, the sheet no longer shows the link: it says when it was made and offers a new one.
      await user.click(within(await sheet()).getByRole("button", { name: "Close" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await user.click(screen.getByRole("button", { name: "Add to calendar" }));
      expect(within(await sheet()).queryByRole("textbox", { name: "Calendar link" })).toBeNull();
      expect(await within(await sheet()).findByText(/You made your link on/)).toHaveTextContent("Dec 16, 2026");
      await user.click(within(await sheet()).getByRole("button", { name: "Make a new link" }));
      await waitFor(async () => expect(within(await sheet()).getByRole("status")).toHaveTextContent("Made a new calendar link; the old one no longer works."));
      // Each answer shows before the page's reload; waiting for the reload keeps its update inside the test's act() (#1091).
      await waitFor(() => expect(loads).toBe(3));

      await user.click(within(await sheet()).getByRole("button", { name: "Turn off link" }));
      await waitFor(async () => expect(within(await sheet()).getByRole("status")).toHaveTextContent("Turned off your calendar link. Calendars subscribed to it stop getting your plan."));
      await waitFor(() => expect(loads).toBe(4));
      // The turn-off button is gone, so the focus lands on the button that makes a new link.
      expect(await within(await sheet()).findByRole("button", { name: "Make a calendar link" })).toHaveFocus();
      expect(within(await sheet()).queryByRole("textbox", { name: "Calendar link" })).toBeNull();
      expect(await db.calendarFeed.count()).toBe(0);
    });

    it("shows a link the page opened with, and that one is off before the page has loaded again", async () => {
      const user = userEvent.setup();
      async function open(answer: PlanActionAnswer, madeAt: string | null) {
        cleanup();
        // The page before is left, not replaced.
        await Promise.resolve();
        const Stub = createTestRoutesStub([{ path: "/plan", Component: () => { useShowsOneTimeValue(); return <CalendarFeed madeAt={madeAt} answer={answer} />; } }]);
        render(<Stub initialEntries={["/plan"]} />);
        await user.click(await screen.findByRole("button", { name: "Add to calendar" }));
        return within(await sheet());
      }

      const made = await open({ intent: "make-feed-link", feedUrl: "https://spoonjoy.app/calendar/abc.ics", feedMadeAt: "2026-12-01T00:00:00.000Z", replaced: false }, "2026-12-01T00:00:00.000Z");
      expect(made.getByRole("textbox", { name: "Calendar link" })).toBeTruthy();
      expect(made.getByRole("button", { name: "Turn off link" })).toBeTruthy();

      const off = await open({ intent: "revoke-feed-link", revoked: true }, "2026-12-01T00:00:00.000Z");
      expect(off.queryByRole("button", { name: "Turn off link" })).toBeNull();
      expect(off.queryByText(/You made your link on/)).toBeNull();
      expect(off.getByRole("button", { name: "Make a calendar link" })).toBeTruthy();
    });

    it("says when there was no link to turn off, and shows a refusal as an alert", async () => {
      const user = userEvent.setup();
      function show(answer: PlanActionAnswer, madeAt: string | null) {
        cleanup();
        const Stub = createTestRoutesStub([{ path: "/plan", Component: () => <CalendarFeed madeAt={madeAt} answer={answer} /> }]);
        render(<Stub initialEntries={["/plan"]} />);
        return screen.findByRole("button", { name: "Add to calendar" });
      }

      await user.click(await show({ intent: "revoke-feed-link", revoked: false }, null));
      expect(within(await sheet()).getByRole("status")).toHaveTextContent("There was no calendar link to turn off.");
      await user.click(await show({ intent: "make-feed-link", error: D1_WRITE_UNAVAILABLE_MESSAGE }, "2026-12-01T00:00:00.000Z"));
      expect(within(await sheet()).getByRole("alert")).toHaveTextContent(D1_WRITE_UNAVAILABLE_MESSAGE);
      await user.click(await show({ intent: "revoke-feed-link", errors: { general: "Try again." } }, null));
      expect(within(await sheet()).getByRole("alert")).toHaveTextContent("Try again.");
      await user.click(await show({ intent: "add-note" }, null));
      expect(within(await sheet()).getByRole("status")).toBeEmptyDOMElement();
      expect(within(await sheet()).queryByRole("alert")).toBeNull();
      await user.click(await show({ intent: "revoke-feed-link", error: D1_WRITE_UNAVAILABLE_MESSAGE }, null));
      expect(within(await sheet()).getByRole("status")).toBeEmptyDOMElement();
      expect(within(await sheet()).getByRole("button", { name: "Make a calendar link" })).not.toHaveFocus();
    });

    it("opens the link in a calendar app at webcal://", () => {
      expect(webcalUrl("https://spoonjoy.app/calendar/abc.ics")).toBe("webcal://spoonjoy.app/calendar/abc.ics");
      expect(webcalUrl("http://localhost:3000/calendar/abc.ics")).toBe("webcal://localhost:3000/calendar/abc.ics");
    });
  });
});
