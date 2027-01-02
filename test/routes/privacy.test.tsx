import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { createTestRoutesStub } from "../utils";
import Privacy, { meta } from "~/routes/privacy";

describe("Privacy route", () => {
  it("returns privacy metadata", () => {
    expect(meta({} as any)).toEqual([
      { title: "Privacy Policy | Spoonjoy" },
      { name: "description", content: "How Spoonjoy collects, uses, and protects your data." },
    ]);
  });

  it("renders the policy with key sections and a contact link", async () => {
    const Stub = createTestRoutesStub([{ path: "/privacy", Component: Privacy }]);
    render(<Stub initialEntries={["/privacy"]} />);

    expect(await screen.findByRole("heading", { name: "Privacy Policy" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Information we collect" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Service providers we rely on" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Your choices" })).toBeInTheDocument();
    expect(screen.getByText(/share it for advertising/i)).toBeInTheDocument();
  });

  it("says where the app's and a browser's usage reports turn off, and what the servers still record", async () => {
    const Stub = createTestRoutesStub([{ path: "/privacy", Component: Privacy }]);
    render(<Stub initialEntries={["/privacy"]} />);

    const choice = await screen.findByText(/“Send usage counts and crash reports” at the bottom of Settings\. Turn it off/);
    expect(choice).toHaveTextContent(/If you don’t see it, your version can’t turn this off yet/);
    expect(choice).toHaveTextContent(/On the web, turn off “Send usage and error reports from this browser” at the bottom of account settings/);
    expect(choice).toHaveTextContent(/Our servers still record the requests they handle, including sign-ins/);
  });

  it("names the AI processors, says which recipes others can see, and explains export and deletion", async () => {
    const Stub = createTestRoutesStub([{ path: "/privacy", Component: Privacy }]);
    render(<Stub initialEntries={["/privacy"]} />);

    expect(await screen.findByText(/^Google Gemini:/)).toBeInTheDocument();
    expect(screen.getByText(/^OpenAI:/)).toBeInTheDocument();
    expect(screen.getByText(/^PostHog:/)).toBeInTheDocument();
    expect(screen.getByText(/Spoonjoy is a public cookbook\. Your public recipes/)).toBeInTheDocument();
    expect(screen.getByText(/A new recipe is public unless you choose otherwise\..*only the people in your households, or only you/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Download your data" }).closest("section")).toHaveAttribute("id", "export");
    expect(screen.getByRole("heading", { name: "Deleting your account" }).closest("section")).toHaveAttribute("id", "deletion");
    expect(screen.getByText(/credited to a “Deleted chef”/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open account settings" })).toHaveAttribute("href", "/account/settings#delete-account");
    expect(screen.queryByText(/Request export or deletion of your data by emailing us/)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "ari@spoonjoy.app" })).toHaveAttribute(
      "href",
      "mailto:ari@spoonjoy.app",
    );
  });
});
