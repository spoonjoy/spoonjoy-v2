// Text fills each line before it starts the next (Ari, on ourostack/ouro-ui#7319: "let the text reflow
// naturally"). Read from the engine's computed styles under the app's compiled stylesheet, in each browser.
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { CookbookCoverArt } from "~/components/cookbook/CookbookCoverArt";
import { ReadingSection } from "~/components/cookbook/reading-section";

afterEach(cleanup);

const wrap = (element: Element) => getComputedStyle(element).getPropertyValue("text-wrap-style");

it("lets headings, list items and paragraphs fill their lines", () => {
  render(
    <ReadingSection title="How we use your information">
      <p>To run your kitchen.</p>
      <ul><li>To send the notifications you turn on.</li></ul>
    </ReadingSection>,
  );

  expect(wrap(screen.getByRole("heading"))).toBe("auto");
  expect(wrap(screen.getByText("To run your kitchen."))).toBe("auto");
  expect(wrap(screen.getByRole("listitem"))).toBe("auto");
});

it("lets a cookbook cover's title fill its lines", () => {
  render(<CookbookCoverArt title="Weeknight dinners for a small kitchen" recipeCount={0} />);

  expect(wrap(screen.getByRole("heading"))).toBe("auto");
});
