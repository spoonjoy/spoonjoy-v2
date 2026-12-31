// The recipe page's saved layout, redraw by redraw: a change made after a save is on the page from the first one.
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { useRecipeView } from "~/components/recipe/use-recipe-view";
import { DEFAULT_RECIPE_VIEW, type RecipeViewChoices } from "~/domains/cooking";
import { createTestRoutesStub } from "../../utils";

describe("useRecipeView", () => {
  it("never draws a change back to what the last save answered, and says it is saving at once", async () => {
    const kept: RecipeViewChoices = { ...DEFAULT_RECIPE_VIEW };
    const drawn: { largeText: boolean; status: string }[] = [];
    function Page() {
      const { view, change, status } = useRecipeView(DEFAULT_RECIPE_VIEW, { canSave: true, isOpen: true });
      drawn.push({ largeText: view.largeText, status });
      return (
        <>
          <button type="button" onClick={() => change({ ...view, notes: !view.notes })}>Notes</button>
          <button type="button" onClick={() => change({ ...view, largeText: !view.largeText })}>Larger text</button>
          <p>{status}</p>
        </>
      );
    }
    const Stub = createTestRoutesStub([
      {
        path: "/",
        Component: Page,
        action: async ({ request }: { request: Request }) => {
          for (const [choice, on] of await request.formData()) if (choice in kept) kept[choice as keyof RecipeViewChoices] = on === "true";
          return { success: true, recipeView: { ...kept } };
        },
      },
    ]);
    render(<Stub initialEntries={["/"]} />);
    await userEvent.click(screen.getByRole("button", { name: "Notes" }));
    await screen.findByText("saved");

    drawn.length = 0;
    await userEvent.click(screen.getByRole("button", { name: "Larger text" }));
    await screen.findByText("saved");
    expect(drawn.every(({ largeText }) => largeText)).toBe(true);
    expect([...new Set(drawn.map(({ status }) => status))]).toEqual(["saving", "saved"]);
    expect(kept).toEqual({ ...DEFAULT_RECIPE_VIEW, notes: false, largeText: true });
  });
});
