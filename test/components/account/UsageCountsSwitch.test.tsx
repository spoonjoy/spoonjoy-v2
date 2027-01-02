import { act, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { UsageCountsSwitch } from "~/components/account/UsageCountsSwitch";
import { setBrowserUsageCounts } from "~/domains/platform";

const page = (initiallyOn: boolean) => (
  <RouterProvider router={createMemoryRouter([{ path: "/", element: <UsageCountsSwitch initiallyOn={initiallyOn} /> }])} />
);

describe("UsageCountsSwitch", () => {
  afterEach(() => setBrowserUsageCounts(true));

  it("arrives from the server showing what the browser chose, before the page's code runs", () => {
    const arrived = (initiallyOn: boolean) => {
      const html = document.createElement("div");
      html.innerHTML = renderToString(page(initiallyOn));
      return html.querySelector('[role="switch"]');
    };

    expect(arrived(true)).toBeChecked();
    expect(arrived(false)).not.toBeChecked();
  });

  it("shows a choice made in another tab once this one is looked at again", () => {
    render(page(true));
    setBrowserUsageCounts(false);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });

    expect(screen.getByRole("switch")).not.toBeChecked();
  });
});
