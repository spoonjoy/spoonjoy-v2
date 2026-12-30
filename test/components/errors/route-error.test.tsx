import { render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it } from "vitest";
import { RouteErrorContent, routeErrorCopy } from "~/components/errors/route-error";

function errorResponse(status: number, data: unknown) {
  // The shape React Router gives a boundary for a thrown Response.
  return { status, statusText: "", internal: false, data };
}

describe("routeErrorCopy", () => {
  it.each([
    [errorResponse(404, "x"), "Page not found.", "The page you're looking for doesn't exist or may have moved."],
    [errorResponse(403, "x"), "Not allowed.", "You don't have access to this page."],
    [errorResponse(401, "x"), "Please sign in.", "You need to be signed in to view this page."],
    [errorResponse(409, "That cookbook already exists."), "We can't open that.", "That cookbook already exists."],
    [errorResponse(400, "   "), "We can't open that.", "Try again, or head back home."],
    [errorResponse(400, { message: "object" }), "We can't open that.", "Try again, or head back home."],
    [errorResponse(503, "Spoonjoy couldn't save that just now."), "Not just now.", "Spoonjoy couldn't save that just now."],
    [errorResponse(503, "  "), "That's on our side.", "We hit an unexpected snag. Try again in a moment."],
    [errorResponse(503, { message: "object" }), "That's on our side.", "We hit an unexpected snag. Try again in a moment."],
    [errorResponse(502, "down"), "That's on our side.", "We hit an unexpected snag. Try again in a moment."],
    [new TypeError("Failed to fetch"), "We can't reach Spoonjoy.", "The connection dropped before this page arrived. Check your connection and try again."],
    [new Error("boom"), "That's on our side.", "We hit an unexpected snag. Try again in a moment."],
  ])("words %o as %s", (error, title, message) => {
    expect(routeErrorCopy(error)).toMatchObject({ title, message });
  });
});

describe("RouteErrorContent", () => {
  function renderContent(error: unknown) {
    const router = createMemoryRouter([{ path: "/", element: <RouteErrorContent error={error} /> }]);
    render(<RouterProvider router={router} />);
  }

  it("offers home, and a log-in link only when signing in would help", () => {
    renderContent(errorResponse(401, ""));
    expect(screen.getByRole("heading", { level: 1, name: "Please sign in." })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go home" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("link", { name: "Log in" })).toHaveAttribute("href", "/login");
  });

  it("offers to try the same page again when the connection dropped", () => {
    const router = createMemoryRouter([{ path: "/search", element: <RouteErrorContent error={new TypeError("Load failed")} /> }], { initialEntries: ["/search?q=soup"] });
    render(<RouterProvider router={router} />);
    expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute("href", "/search?q=soup");
    expect(screen.queryByRole("link", { name: "Go home" })).toBeNull();
  });

  it("offers to try the same page again when the database was briefly unavailable", () => {
    const router = createMemoryRouter([{ path: "/shopping-list", element: <RouteErrorContent error={errorResponse(503, "Spoonjoy's database isn't answering right now.")} /> }], { initialEntries: ["/shopping-list"] });
    render(<RouterProvider router={router} />);
    expect(screen.getByRole("heading", { level: 1, name: "Not just now." })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute("href", "/shopping-list");
    expect(screen.getByRole("link", { name: "Go home" })).toHaveAttribute("href", "/");
  });

  it("offers only home for other errors", () => {
    renderContent(new Error("boom"));
    expect(screen.getByRole("heading", { level: 1, name: "That's on our side." })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Log in" })).toBeNull();
  });
});
