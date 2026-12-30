import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { data, redirect } from "react-router";
import { createTestRoutesStub } from "../utils";
import { LogOutButton } from "~/components/navigation/log-out-button";
import { BlockedChefsSection } from "~/components/moderation/BlockedChefsSection";
import { ReportOrBlockButton } from "~/components/moderation/ReportOrBlockButton";
import { ForkRecipeButton } from "~/components/recipe/ForkRecipeButton";
import { tellSenderOutcome } from "~/domains/community-and-federation";
import { Toaster } from "~/components/ouro/toast/toaster";
import { NETWORK_FAILURE_MESSAGE } from "~/lib/network-failure";
import { toast } from "~/lib/ouro/toast";
import routes from "~/routes";

// Buttons that post to another page. React Router loads that page's code first, so with the connection off the button
// used to stay disabled for good.

const code = window as unknown as { __reactRouterManifest?: unknown; __reactRouterRouteModules?: Record<string, unknown> };
const PAGES = { "routes/logout": "logout", "routes/moderation": "moderation", "routes/recipes.$id.fork": "fork" };

let load: ReturnType<typeof vi.fn>;
const lost = () => load.mockRejectedValue(new TypeError("Load failed"));
const back = () => load.mockResolvedValue(new Response("export {};"));

beforeEach(() => {
  code.__reactRouterManifest = {
    routes: Object.fromEntries(Object.entries(PAGES).map(([id, name]) => [id, { module: `/assets/${name}.js`, imports: [`/assets/${name}-shared.js`] }])),
  };
  code.__reactRouterRouteModules = {};
  load = vi.fn();
  vi.stubGlobal("fetch", load);
});

afterEach(() => {
  act(() => { toast.dismiss(); });
  cleanup();
  delete code.__reactRouterManifest;
  delete code.__reactRouterRouteModules;
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

function open(element: React.ReactNode, path: string, answer: () => unknown) {
  const posted = vi.fn();
  const Stub = createTestRoutesStub([
    { path: "/", Component: () => <>{element}<Toaster /></> },
    { path: "/login", Component: () => <p>Signed out</p> },
    { path: "/recipes/copy", Component: () => <p>The copy</p> },
    { path, action: async (args) => {
      const serverAction = async () => {
        posted(Object.fromEntries(await args.request.formData()));
        return answer();
      };
      return path === "/moderation" ? tellSenderOutcome({ ...args, serverAction } as never) : serverAction();
    } },
  ]);
  render(<Stub initialEntries={["/"]} />);
  return posted;
}

const failureShown = async () => expect((await screen.findAllByText(NETWORK_FAILURE_MESSAGE)).length).toBeGreaterThan(0);

describe("a button that posts to another page", () => {
  it("names pages the app has", () => {
    const files = JSON.stringify(routes);
    for (const id of [...Object.keys(PAGES), "routes/shopping-list"]) expect(files).toContain(`"file":"${id}.tsx"`);
  });

  it("says Log out got no answer with the connection off, keeps cook progress, and logs out when pressed again", async () => {
    window.localStorage.setItem("spoonjoy-cook-progress:recipe-1", "{}");
    const posted = open(<LogOutButton variant="outline">Log out</LogOutButton>, "/logout", () => redirect("/login"));
    lost();
    await userEvent.click(await screen.findByRole("button", { name: "Log out" }));
    await failureShown();
    expect(posted).not.toHaveBeenCalled();
    expect(window.localStorage.getItem("spoonjoy-cook-progress:recipe-1")).toBe("{}");

    back();
    await userEvent.click(screen.getByRole("button", { name: "Log out" }));
    expect(await screen.findByText("Signed out")).toBeInTheDocument();
    expect(load.mock.calls.map(([file]) => file)).toContain("/assets/logout-shared.js");
    expect(posted).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem("spoonjoy-cook-progress:recipe-1")).toBeNull();
  });

  it("shows why Log out was refused", async () => {
    open(<LogOutButton variant="outline">Log out</LogOutButton>, "/logout", () => data({ error: "Sign-out must come from Spoonjoy." }, { status: 403 }));
    back();
    await userEvent.click(await screen.findByRole("button", { name: "Log out" }));
    expect((await screen.findAllByText("Sign-out must come from Spoonjoy.")).length).toBeGreaterThan(0);
  });

  it("keeps Report's dialog and words with the connection off, and sends them when pressed again", async () => {
    const posted = open(
      <ReportOrBlockButton targetType="recipe" targetId="r1" chefId="c1" chefUsername="loud_chef" targetLabel="this recipe" />,
      "/moderation",
      () => ({ intent: "report", success: true }),
    );
    lost();
    await userEvent.click(await screen.findByRole("button", { name: "Report" }));
    await userEvent.click(await screen.findByRole("radio", { name: "Spam" }));
    await userEvent.type(screen.getByLabelText("Anything else (optional)"), "ads");
    await userEvent.click(screen.getByRole("button", { name: "Send report" }));
    await failureShown();
    const send = screen.getByRole("button", { name: "Send report" });
    expect(send).toBeEnabled();
    back();
    await userEvent.click(send);
    await waitFor(() => expect(posted).toHaveBeenCalledWith(expect.objectContaining({ intent: "report", reason: "spam", details: "ads" })));
  });

  it("lets Unblock be pressed again", async () => {
    const posted = open(<BlockedChefsSection chefs={[{ id: "c1", username: "loud_chef" }]} />, "/moderation", () => ({ success: true }));
    lost();
    await userEvent.click(await screen.findByRole("button", { name: "Unblock" }));
    await failureShown();
    expect(screen.getByRole("button", { name: "Unblock" })).toBeEnabled();
    back();
    await userEvent.click(screen.getByRole("button", { name: "Unblock" }));
    await waitFor(() => expect(posted).toHaveBeenCalledWith({ intent: "unblock", chefId: "c1" }));
  });

  it("lets a copy of a recipe be asked for again, with the same token", async () => {
    const posted = open(
      <ForkRecipeButton recipeId="r1" recipeTitle="Soup" sourceChefUsername="chef" isOwner={false} />,
      "/recipes/r1/fork",
      () => redirect("/recipes/copy"),
    );
    lost();
    await userEvent.click(await screen.findByRole("button", { name: "Fork" }));
    const dialog = await screen.findByRole("dialog");
    const fork = () => Array.from(dialog.querySelectorAll("button")).find((button) => button.textContent === "Fork")!;
    await userEvent.click(fork());
    await failureShown();
    expect(fork()).toBeEnabled();
    back();
    await userEvent.click(fork());
    expect(await screen.findByText("The copy")).toBeInTheDocument();
    expect(posted).toHaveBeenCalledTimes(1);
  });

  it("shows the button as busy while the page's code loads, and Cancel then stops the fork", async () => {
    const posted = open(
      <ForkRecipeButton recipeId="r1" recipeTitle="Soup" sourceChefUsername="chef" isOwner={false} />,
      "/recipes/r1/fork",
      () => redirect("/recipes/copy"),
    );
    const answers: (() => void)[] = [];
    load.mockImplementation(() => new Promise<Response>((resolve) => { answers.push(() => resolve(new Response("export {};"))); }));
    const arrive = () => act(async () => { answers.splice(0).forEach((answer) => answer()); });
    const pressFork = async () => {
      await userEvent.click(await screen.findByRole("button", { name: "Fork" }));
      const fork = within(await screen.findByRole("dialog")).getByRole("button", { name: "Fork" });
      await userEvent.click(fork);
      expect(fork).toHaveAttribute("aria-busy", "true");
    };
    await pressFork();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await arrive();
    expect(posted).not.toHaveBeenCalled();

    await pressFork();
    // A form can be submitted without its busy button. It is still one fork.
    const asked = load.mock.calls.length;
    fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
    expect(load).toHaveBeenCalledTimes(asked);
    await arrive();
    expect(await screen.findByText("The copy")).toBeInTheDocument();
    expect(posted).toHaveBeenCalledTimes(1);
  });

  it("says nothing about a lost request the person cancelled, and offers no Cancel once the fork is asked for", async () => {
    let answer!: () => void;
    open(
      <ForkRecipeButton recipeId="r1" recipeTitle="Soup" sourceChefUsername="chef" isOwner={false} />,
      "/recipes/r1/fork",
      () => new Promise((resolve) => { answer = () => resolve(redirect("/recipes/copy")); }),
    );
    let lose!: (error: Error) => void;
    load.mockReturnValue(new Promise((_, reject) => { lose = reject; }));
    const pressFork = async () => {
      await userEvent.click(await screen.findByRole("button", { name: "Fork" }));
      await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Fork" }));
    };
    await pressFork();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(async () => { lose(new TypeError("Load failed")); });
    expect(screen.queryByText(NETWORK_FAILURE_MESSAGE)).toBeNull();

    back();
    await pressFork();
    await waitFor(() => expect(answer).toBeTypeOf("function"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled());
    answer();
    expect(await screen.findByText("The copy")).toBeInTheDocument();
  });

  it("shows which of Report and Block is being sent", async () => {
    open(
      <ReportOrBlockButton targetType="recipe" targetId="r1" chefId="c1" chefUsername="loud_chef" targetLabel="this recipe" />,
      "/moderation",
      () => ({ intent: "block", success: true }),
    );
    let answer!: (response: Response) => void;
    load.mockReturnValue(new Promise<Response>((resolve) => { answer = resolve; }));
    await userEvent.click(await screen.findByRole("button", { name: "Report" }));
    await userEvent.click(await screen.findByRole("radio", { name: "Spam" }));
    const block = screen.getByRole("button", { name: "Block @loud_chef" });
    await userEvent.click(block);
    expect(block).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Send report" })).not.toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Send report" })).toBeDisabled();
    await act(async () => { answer(new Response("export {};")); });
    expect((await screen.findAllByText(/You blocked @loud_chef/)).length).toBeGreaterThan(0);
  });

  it("asks once while it is still finding out, and not at all once the page's code is loaded", async () => {
    const posted = open(<LogOutButton variant="outline">Log out</LogOutButton>, "/logout", () => null);
    let answer!: (response: Response) => void;
    load.mockReturnValue(new Promise<Response>((resolve) => { answer = resolve; }));
    const button = await screen.findByRole("button", { name: "Log out" });
    await userEvent.click(button);
    await userEvent.click(button);
    expect(load).toHaveBeenCalledTimes(2);
    await act(async () => { answer(new Response("export {};")); });
    await waitFor(() => expect(posted).toHaveBeenCalledTimes(1));

    code.__reactRouterRouteModules = { "routes/logout": {} };
    await userEvent.click(button);
    await waitFor(() => expect(posted).toHaveBeenCalledTimes(2));
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("asks for a page whose code is one file", async () => {
    code.__reactRouterManifest = { routes: { "routes/logout": { module: "/assets/logout.js" } } };
    const posted = open(<LogOutButton variant="outline">Log out</LogOutButton>, "/logout", () => null);
    back();
    await userEvent.click(await screen.findByRole("button", { name: "Log out" }));
    await waitFor(() => expect(posted).toHaveBeenCalledTimes(1));
    expect(load.mock.calls).toEqual([["/assets/logout.js"]]);
  });
});
