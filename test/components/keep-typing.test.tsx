import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { Form, Outlet, createRoutesStub, useFetcher } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeepTyping, RELOAD_NEEDED_EVENT } from "~/components/keep-typing";
import { TextArea } from "~/components/ouro/text-field/text-area";
import { useKeptState } from "~/hooks/use-kept-state";
import { noteEarlyTyping } from "~/lib/kept-typing";

const toast = vi.hoisted(() => vi.fn());
vi.mock("~/lib/ouro/toast", () => ({ toast }));

function Note({ byFetcher }: { byFetcher: boolean }) {
  const [note, setNote] = useState("");
  const [steps, setSteps] = useKeptState<string[] | undefined>("steps", undefined);
  const fetcher = useFetcher();
  const Sender = byFetcher ? fetcher.Form : Form;
  return (
    <>
      <Sender method="post">
        <input aria-label="Note" name="note" value={note} onChange={(event) => setNote(event.target.value)} />
        <button>Send</button>
      </Sender>
      <p>{`Heard: ${note}`}</p>
      <p>{`Steps: ${steps?.join() ?? "none"}`}</p>
      <button onClick={() => setSteps([...(steps ?? []), "chop"])}>Add step</button>
      <button onClick={() => setSteps(undefined)}>Clear steps</button>
    </>
  );
}

let answer: () => void = () => {};

/** Opens the page as a new tab would. */
function open(byFetcher = false) {
  cleanup();
  const wait = () => new Promise<null>((resolve) => { answer = () => resolve(null); });
  const Page = createRoutesStub([{
    path: "/",
    Component: () => <><KeepTyping userId="ana" /><Outlet /></>,
    children: [{ index: true, Component: () => <Note byFetcher={byFetcher} />, action: wait }],
  }]);
  return render(<Page />);
}

const note = () => screen.getByLabelText<HTMLInputElement>("Note");
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const kept = () => localStorage.getItem("spoonjoy-typing:user:ana:/") ?? "";
/** Whether the page may reload by itself, as React Router asks when a page's code fails to load. */
const mayReload = () => window.dispatchEvent(new Event(RELOAD_NEEDED_EVENT, { cancelable: true }));

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});
afterEach(() => {
  cleanup();
  toast.mockReset();
});

describe("KeepTyping", () => {
  it("puts text back so the page's own state has it, with the browser's box never asked for", () => {
    open();
    fireEvent.change(note(), { target: { value: "Eat out" } });
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(false);
    open();
    expect(note()).toHaveValue("Eat out");
    expect(screen.getByText("Heard: Eat out")).toBeInTheDocument();
  });

  describe("a description that was saved before, in Ouro's text box", () => {
    const description = () => screen.getByLabelText<HTMLTextAreaElement>("Description");
    const Routed = createRoutesStub([{ path: "/", Component: () => <KeepTyping userId="ana" /> }]);
    /** Opens the page with the box there from the start, or in a part of the page that opens later. */
    async function openSaved(saved: string, later: boolean) {
      cleanup();
      const Edit = () => {
        const [shown, setShown] = useState(!later);
        return (
          <>
            <button onClick={() => setShown(true)}>Edit</button>
            {shown ? <form method="post"><TextArea label="Description" name="description" defaultValue={saved} /></form> : null}
          </>
        );
      };
      render(<><Routed /><Edit /></>);
      if (later) await act(async () => { press("Edit"); });
    }

    it.each([["on the page", false], ["opened later", true]])("comes back with its unsent change, %s", async (_where, later) => {
      await openSaved("Soft rice.", later);
      fireEvent.change(description(), { target: { value: "Soft rice, with lemon." } });
      await openSaved("Soft rice.", later);
      expect(description()).toHaveValue("Soft rice, with lemon.");
    });

    it("stays as saved elsewhere since, even when it was emptied", async () => {
      await openSaved("Soft rice.", false);
      fireEvent.change(description(), { target: { value: "Soft rice, with lemon." } });
      await openSaved("", false);
      expect(description()).toHaveValue("");
    });

    it.each([["the app's code loads", true], ["React takes the page over", false]])("keeps what was typed before %s", async (_when, beforeCode) => {
      const page = <><Routed /><form method="post"><TextArea label="Description" name="description" defaultValue="Soft rice." /></form></>;
      const host = document.body.appendChild(document.createElement("div"));
      host.innerHTML = renderToString(page);
      if (!beforeCode) noteEarlyTyping();
      fireEvent.input(host);
      fireEvent.input(description(), { target: { value: "Soft rice, with lemon." } });
      if (beforeCode) noteEarlyTyping();
      const root = await act(async () => hydrateRoot(host, page));
      expect(description()).toHaveValue("Soft rice, with lemon.");
      expect(kept()).toContain("Soft rice, with lemon.");
      act(() => root.unmount());
      host.remove();
    });
  });

  it("puts back work that isn't in a field, unless it was undone", () => {
    open();
    press("Add step");
    press("Add step");
    open();
    expect(screen.getByText("Steps: chop,chop")).toBeInTheDocument();
    press("Clear steps");
    open();
    expect(screen.getByText("Steps: none")).toBeInTheDocument();
  });

  it.each([["the page", false], ["a fetcher", true]])("holds text sent by %s back from storage until its answer is in", async (_sender, byFetcher) => {
    open(byFetcher);
    fireEvent.change(note(), { target: { value: "Eat out" } });
    press("Send");
    await waitFor(() => expect(kept()).toBe(""));
    await act(async () => answer());
    await waitFor(() => expect(kept()).toContain("Eat out"));
  });

  it("lets the page reload by itself when no form holds what was typed", () => {
    const { unmount } = open();
    expect(mayReload()).toBe(true);
    document.dispatchEvent(new Event("input"));
    fireEvent.change(note(), { target: { value: "Eat out" } });
    fireEvent.reset(note().form!);
    expect(mayReload()).toBe(true);
    fireEvent.change(note(), { target: { value: "Eat in" } });
    unmount();
    expect(mayReload()).toBe(true);
    expect(toast).not.toHaveBeenCalled();
  });

  it("offers the reload while a page that sends its own form holds typing", () => {
    open();
    const builder = document.createElement("form");
    builder.dataset.keepTyping = "on";
    builder.innerHTML = '<input name="title">';
    document.body.append(builder);
    fireEvent.input(builder.querySelector("input")!, { target: { value: "Stew" } });
    expect(mayReload()).toBe(false);
    builder.remove();
  });

  it("offers the reload instead while a form holds typing, sent or not, and keeps it across that reload", async () => {
    open();
    fireEvent.change(note(), { target: { value: "Eat out" } });
    expect(mayReload()).toBe(false);
    press("Send");
    await waitFor(() => expect(kept()).toBe(""));
    expect(mayReload()).toBe(false);
    expect(toast).toHaveBeenLastCalledWith("Spoonjoy was updated", expect.objectContaining({ action: expect.objectContaining({ label: "Reload" }) }));

    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    toast.mock.lastCall![1].action.onClick();
    expect(reload).toHaveBeenCalledOnce();
    expect(kept()).toContain("Eat out");
    reload.mockRestore();
    await act(async () => answer());
  });
});
