import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import McpPage, { loader } from "~/routes/mcp";
import { loader as protectedResourceLoader } from "~/routes/well-known.oauth-protected-resource.mcp";
import { createTestRoutesStub } from "../utils";

function routeArgs(url = "https://spoonjoy.app/mcp") {
  return { request: new Request(url), params: {}, context: { cloudflare: { env: null } } } as never;
}

describe("/mcp landing page", () => {
  it("renders human-facing setup guidance without treating browser GET as the protocol call", async () => {
    const data = await loader(routeArgs());
    const Stub = createTestRoutesStub([
      { path: "/mcp", Component: McpPage, loader: () => data },
    ]);

    render(createElement(Stub, { initialEntries: ["/mcp"] }));

    await screen.findByRole("heading", { name: "Spoonjoy MCP" });
    const pageText = document.body.textContent ?? "";

    expect(pageText).toContain("TL;DR");
    expect(pageText).toContain("Use the app for easy things");
    expect(pageText).toContain("Use an agent through MCP");
    expect(pageText).toContain("generative UI");
    expect(pageText).toContain("Where MCP Fits");
    expect(pageText).toContain("Use the app");
    expect(pageText).toContain("Use an agent");
    expect(pageText).toContain("https://spoonjoy.app/mcp");
    expect(pageText).toContain("POST");
    expect(pageText).toContain("JSON-RPC");
    expect(pageText).toContain("Authorization: Bearer");
    // A client with no account may search and read public recipes, so the page must not ask for a token first.
    expect(pageText).toContain("Without an account, a client can connect, list the tools, and search and read public recipes.");
    expect(pageText).not.toContain("on every request");
    expect(pageText).toContain("claude mcp add");
    const command = screen.getByText(/claude mcp add/);
    const codeBlock = command.closest<HTMLElement>('[data-ouro="code-block"]');
    expect(codeBlock).not.toBeNull();
    if (codeBlock) expect(within(codeBlock).getByRole("button", { name: "Copy the Claude Code command" })).toBeInTheDocument();
    expect(pageText).toContain("Import through an agent");
    expect(pageText).toContain("create_recipe");
    expect(pageText).toContain("recipes");
    expect(pageText).toContain("cookbooks");
    expect(pageText).toContain("shopping list");
    const oldPersona = ["AI ass", "istant"].join("");
    expect(pageText).not.toContain(oldPersona);
    expect(pageText).not.toContain(`${oldPersona}s`);
    expect(pageText).toContain("no SSE");
    expect(pageText).toContain("no batching");
    expect(screen.getByRole("link", { name: /protected-resource metadata/i })).toHaveAttribute(
      "href",
      "/.well-known/oauth-protected-resource/mcp",
    );
    expect(screen.getByRole("link", { name: /developer platform/i })).toHaveAttribute("href", "/api");
    // "Auth Discovery" is a labelled region, not an <aside>: root.tsx already wraps every
    // route in a <main> landmark, so a complementary landmark here would nest inside it and
    // fail landmark-complementary-is-top-level.
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Auth Discovery" })).toBeInTheDocument();
  });

  it("opens the protected-resource metadata as a document, so a click gets the JSON", async () => {
    const data = await loader(routeArgs());
    const Stub = createTestRoutesStub([
      { path: "/mcp", Component: McpPage, loader: () => data },
      { path: "/.well-known/oauth-protected-resource/mcp", loader: protectedResourceLoader as never },
    ]);
    render(createElement(Stub, { initialEntries: ["/mcp"] }));
    const link = await screen.findByRole("link", { name: /protected-resource metadata/i });
    expect(link).toHaveAttribute("data-ouro-control", "link");

    // The router leaves the click alone (it would fetch a resource route as a page and show an
    // error), so the browser loads the address as a document.
    expect(fireEvent.click(link)).toBe(true);
    expect(screen.getByRole("heading", { name: "Spoonjoy MCP" })).toBeInTheDocument();

    // What that document is: the route's JSON.
    const response = protectedResourceLoader(routeArgs(`https://spoonjoy.app${link.getAttribute("href")}`));
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await response.json()).toMatchObject({ resource: "https://spoonjoy.app/mcp" });
  });
});
