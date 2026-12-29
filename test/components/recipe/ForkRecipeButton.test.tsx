import { useState } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createTestRoutesStub } from "../../utils";
import { ForkRecipeButton, ForkRecipeDialog } from "../../../app/components/recipe/ForkRecipeButton";

function renderButton(
  props?: Partial<React.ComponentProps<typeof ForkRecipeButton>>,
  forkAction: () => Promise<unknown> = async () => null,
) {
  const Stub = createTestRoutesStub([
    {
      path: "/",
      Component: () => (
        <ForkRecipeButton
          recipeId="recipe-1"
          recipeTitle="Pasta"
          sourceChefUsername="alice"
          isOwner={false}
          {...props}
        />
      ),
    },
    {
      path: "/recipes/:id/fork",
      action: vi.fn(forkAction),
    },
  ]);
  return render(<Stub />);
}

describe("ForkRecipeButton", () => {
  it("keeps the actual fork form in the released phone sheet footer", async () => {
    const original = window.matchMedia.bind(window);
    const media = vi.spyOn(window, "matchMedia").mockImplementation((query) => {
      const result = original(query);
      if (query === "(min-width: 640px)") Object.defineProperty(result, "matches", { value: false });
      return result;
    });
    try {
      renderButton();
      await userEvent.click(await screen.findByRole("button", { name: "Fork", exact: true }));
      const dialog = await screen.findByRole("dialog", { name: 'Fork "Pasta"?' });
      expect(dialog).toHaveAttribute("data-ouro-presentation", "sheet");
      const submit = within(dialog).getByRole("button", { name: "Fork", exact: true }) as HTMLButtonElement;
      expect(submit.form).not.toBeNull();
      expect(submit.form).toHaveAttribute("action", "/recipes/recipe-1/fork");
      expect(new FormData(submit.form!).get("forkToken")).toBeTruthy();
    } finally {
      media.mockRestore();
    }
  });

  it("renders the 'Fork' label when viewer is not the owner", async () => {
    renderButton({ isOwner: false });
    expect(
      await screen.findByRole("button", { name: /^fork$/i }),
    ).toBeInTheDocument();
  });

  it("renders the 'Make a variation' label when viewer is the owner", async () => {
    renderButton({ isOwner: true });
    expect(
      await screen.findByRole("button", { name: /make a variation/i }),
    ).toBeInTheDocument();
  });

  it("opens the dialog from a trigger with its own test id", async () => {
    renderButton({ triggerTestId: "recipe-header-fork-action" });

    const trigger = await screen.findByTestId("recipe-header-fork-action");
    expect(trigger).toHaveAccessibleName("Fork");
    await userEvent.click(trigger);

    expect(await screen.findByRole("dialog")).toHaveTextContent("Fork");
  });

  it("opens the dialog with chef username and recipe title in the body when not owner", async () => {
    renderButton({ isOwner: false, recipeTitle: "Pasta", sourceChefUsername: "alice" });
    await userEvent.click(await screen.findByRole("button", { name: /^fork$/i }));
    const pastaMatches = await screen.findAllByText(/Pasta/);
    expect(pastaMatches.length).toBeGreaterThan(0);
    expect(screen.getByText(/alice/)).toBeInTheDocument();
  });

  it("opens a variation-oriented dialog body when the viewer is the owner", async () => {
    renderButton({ isOwner: true, recipeTitle: "Pasta" });
    await userEvent.click(
      await screen.findByRole("button", { name: /make a variation/i }),
    );
    const matches = await screen.findAllByText(/variation of/i);
    expect(matches.length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Pasta/i).length).toBeGreaterThan(0);
  });

  it("closes the dialog when Cancel is clicked", async () => {
    renderButton({ isOwner: false });
    await userEvent.click(await screen.findByRole("button", { name: /^fork$/i }));
    const cancel = await screen.findByRole("button", { name: /cancel/i });
    await userEvent.click(cancel);
    // Dialog body text ("Fork '<title>' by ...") should no longer be in the document.
    expect(screen.queryByText(/by alice/i)).toBeNull();
  });

  it("renders a Form posting to /recipes/<id>/fork with method=post inside the dialog", async () => {
    renderButton({ isOwner: false, recipeId: "abc-123" });
    await userEvent.click(await screen.findByRole("button", { name: /^fork$/i }));
    // Submit button is inside the dialog form. Use it to walk up to the form element.
    const submit = await screen.findByRole("button", { name: /^fork$/i });
    // The first "fork" button is the trigger; find the submit button by type attribute.
    const submitInForm = document.querySelector("form button[type='submit']");
    expect(submitInForm).not.toBeNull();
    const form = submitInForm!.closest("form") as HTMLFormElement | null;
    expect(form).not.toBeNull();
    expect(form!.getAttribute("action")).toBe("/recipes/abc-123/fork");
    expect(form!.getAttribute("method")?.toLowerCase()).toBe("post");
    // The trigger button is referenced to satisfy lint-style usage.
    expect(submit).toBeDefined();
  });

  it("uses the 'Make variation' submit label when viewer is the owner", async () => {
    renderButton({ isOwner: true });
    await userEvent.click(
      await screen.findByRole("button", { name: /make a variation/i }),
    );
    const submit = await screen.findByRole("button", { name: /make variation/i });
    expect(submit).toBeInTheDocument();
    expect(submit.getAttribute("type")).toBe("submit");
  });

  it("sends one fork token until a fork answers, so sending again after a lost answer makes one fork", async () => {
    renderButton({ isOwner: false });
    const token = () => (document.querySelector("form input[name='forkToken']") as HTMLInputElement).value;

    await userEvent.click(await screen.findByRole("button", { name: /^fork$/i }));
    await screen.findByRole("dialog");
    const first = token();
    expect(first).toMatch(/^[0-9a-f-]{36}$/);

    await userEvent.click(await screen.findByRole("button", { name: /cancel/i }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(screen.getByRole("button", { name: /^fork$/i }));
    await screen.findByRole("dialog");
    expect(token()).toBe(first);
  });

  it("makes a new token for the next fork once a fork has opened its copy", async () => {
    // The recipe page stays mounted while a fork takes it to the copy, and going back takes it to this recipe again.
    const dialog = (recipeId: string, open: boolean) => (
      <ForkRecipeDialog open={open} onOpenChange={() => {}} recipeId={recipeId} recipeTitle="Soup" sourceChefUsername="chef" isOwner />
    );
    let show!: (shown: React.ReactNode) => void;
    const Stub = createTestRoutesStub([{
      path: "/",
      Component: () => {
        const [shown, setShown] = useState<React.ReactNode>(dialog("r1", false));
        show = setShown;
        return shown;
      },
    }]);
    render(<Stub />);
    const token = () => (document.querySelector("form input[name='forkToken']") as HTMLInputElement).value;
    await act(async () => show(dialog("r1", true)));
    await screen.findByRole("dialog");
    const first = token();

    await act(async () => show(dialog("copy", false)));
    await act(async () => show(dialog("r1", true)));

    await screen.findByRole("dialog");
    expect(token()).toMatch(/^[0-9a-f-]{36}$/);
    expect(token()).not.toBe(first);
  });

  it("keeps the dialog open with the server's message when the fork could not be saved, and clears it on the next opening", async () => {
    const forkAction = vi.fn(async () => ({ error: "Spoonjoy's database is busy and didn't save that. Try again in a moment." }));
    renderButton({ isOwner: false }, forkAction);
    const token = () => (document.querySelector("form input[name='forkToken']") as HTMLInputElement).value;

    await userEvent.click(await screen.findByRole("button", { name: /^fork$/i }));
    const dialog = await screen.findByRole("dialog");
    const sent = token();
    await userEvent.click(dialog.querySelector("button[type='submit']")!);

    expect(await screen.findByRole("alert")).toHaveTextContent("Spoonjoy's database is busy and didn't save that. Try again in a moment.");
    expect(forkAction).toHaveBeenCalledTimes(1);
    // Trying again sends the same token, so it cannot make a second fork.
    expect(token()).toBe(sent);
    expect(dialog.querySelector("button[type='submit']")).not.toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: /cancel/i }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(screen.getByRole("button", { name: /^fork$/i }));
    await screen.findByRole("dialog");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows nothing for an answer without a message", async () => {
    renderButton({ isOwner: false }, async () => ({ error: { code: "other" } }));
    await userEvent.click(await screen.findByRole("button", { name: /^fork$/i }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(dialog.querySelector("button[type='submit']")!);
    await waitFor(() => expect(dialog.querySelector("button[type='submit']")).not.toBeDisabled());
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
