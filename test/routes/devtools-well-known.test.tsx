import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import DevtoolsWellKnown, { loader } from "~/routes/devtools-well-known";

describe("Devtools well-known route", () => {
  it("returns no content for the loader", () => {
    const response = loader({} as any);

    expect(response).toBeInstanceOf(Response);
    expect(response.status).toBe(204);
  });

  it("renders nothing for the component", () => {
    // Rendered without a router: its loader could settle after the test ended, outside act().
    const { container } = render(<DevtoolsWellKnown />);

    expect(container).toBeEmptyDOMElement();
  });
});
