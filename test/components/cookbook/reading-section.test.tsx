import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { ReadingSection } from "~/components/cookbook/reading-section";

describe("ReadingSection", () => {
  it("heads its words with its title, at the address a link to it names", () => {
    const { container } = render(<ReadingSection id="export" title="Download your data">One file.</ReadingSection>);

    expect(screen.getByRole("heading", { level: 2, name: "Download your data" })).toBeInTheDocument();
    expect(container.querySelector("#export")).toHaveTextContent("One file.");
  });

  it("wraps a long list item as body copy, so its last line isn't one word", () => {
    render(<ReadingSection><ul><li>Sign-in methods you choose to connect.</li></ul></ReadingSection>);

    expect(screen.getByRole("list").parentElement).toHaveClass("[&_li]:text-pretty");
  });

  it("has no heading when it holds the page's opening words", () => {
    render(<ReadingSection>These terms govern your use of Spoonjoy.</ReadingSection>);

    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    expect(screen.getByText(/these terms govern/i)).toBeInTheDocument();
  });
});
