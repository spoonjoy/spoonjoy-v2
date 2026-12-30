import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Request as UndiciRequest } from "undici";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { contactFragment } from "get-the-app";
import { createTestRoutesStub, requiredLabel } from "../utils";
import { createUserSessionCookie } from "~/lib/session.server";
import Android, { action, loader, meta } from "~/routes/android";
import { migratedSqliteD1, type MigratedSqlite } from "../helpers/migrated-sqlite";

let database: MigratedSqlite;
let env: Record<string, unknown>;

const rows = () => database.sqlite.prepare(`SELECT "contact", "invite_code", "told_at" FROM "waitlist" ORDER BY "contact"`).all();

function request(fields?: Record<string, string>, cookie?: string, country?: string) {
  const headers: Record<string, string> = cookie ? { Cookie: cookie } : {};
  const init: Record<string, unknown> = { headers };
  if (fields) {
    init.method = "POST";
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(fields).toString();
  }
  return Object.assign(new UndiciRequest("http://localhost:3000/android", init), country ? { cf: { country } } : {}) as unknown as Request;
}

const args = (req: Request, environment: unknown) => ({ request: req, params: {}, context: { cloudflare: { env: environment } } }) as never;

async function submit(fields: Record<string, string>, environment: unknown = env, country?: string) {
  const answer = (await action(args(request(fields, undefined, country), environment))) as { type?: string; data?: unknown; init?: { status?: number } };
  return answer?.type === "DataWithResponseInit" ? { status: answer.init?.status ?? 200, data: answer.data } : { status: 200, data: answer };
}

async function signedIn(id: string, email: string) {
  database.sqlite.prepare(`INSERT INTO "User" ("id", "email", "username") VALUES (?, ?, ?)`).run(id, email, `${id}_cooks`);
  return (await createUserSessionCookie(id, env as Parameters<typeof createUserSessionCookie>[1])).split(";")[0]!;
}

beforeEach(() => {
  database = migratedSqliteD1();
  env = { DB: database.binding };
});

afterEach(() => {
  cleanup();
  database.close();
  window.history.replaceState(null, "", "/");
});

describe("/android", () => {
  it("titles the page", () => {
    expect(meta({} as never)[0]).toEqual({ title: "No Android app yet | Spoonjoy" });
  });

  describe("joining", () => {
    it("lists an email address once, in one spelling, and answers the same the second time", async () => {
      expect(await submit({ contact: "  Cook@Example.com " })).toEqual({ status: 200, data: { joined: true, contact: "cook@example.com" } });
      expect(await submit({ contact: "cook@example.com" })).toEqual({ status: 200, data: { joined: true, contact: "cook@example.com" } });
      expect(rows()).toEqual([{ contact: "cook@example.com", invite_code: null, told_at: null }]);
    });

    it("lists a phone number in one spelling, and reads one with no country code as American only from there", async () => {
      expect(await submit({ contact: "+44 7700 900123" })).toEqual({ status: 200, data: { joined: true, contact: "+447700900123" } });
      expect(await submit({ contact: "(415) 555-0123" }, env, "US")).toEqual({ status: 200, data: { joined: true, contact: "+14155550123" } });
      expect((await submit({ contact: "(415) 555-0123" }, env, "GB")).status).toBe(400);
      expect(rows()).toEqual([
        { contact: "+14155550123", invite_code: null, told_at: null },
        { contact: "+447700900123", invite_code: null, told_at: null },
      ]);
    });

    it("takes nothing that is neither a number nor an address, and no empty form", async () => {
      const wrong = { status: 400, data: { errors: { contact: "That doesn't look right. Check it, and start a phone number with its country code, like +44." } } };
      expect(await submit({ contact: "+1 415 555" })).toEqual(wrong);
      expect(await submit({ contact: "cook@" })).toEqual(wrong);
      expect(await submit({})).toEqual(wrong);
      expect(rows()).toEqual([]);
    });

    it("stops after too many attempts from one address, before reading the form", async () => {
      const limited = { ...env, API_IP_RATE_LIMITER: { limit: async () => ({ success: false }) } };
      expect(await submit({ contact: "cook@example.com" }, limited))
        .toEqual({ status: 429, data: { errors: { general: "Too many attempts. Please wait a moment and try again." } } });
      expect(rows()).toEqual([]);
    });

    it("keeps no list on a self-hosted server, or where there is no database", async () => {
      const none = { status: 503, data: { errors: { general: "This server keeps no list. Join it on spoonjoy.app." } } };
      expect(await submit({ contact: "cook@example.com" }, { ...env, SPOONJOY_SELF_HOSTED: "true" })).toEqual(none);
      expect(await submit({ contact: "cook@example.com" }, null)).toEqual(none);
      expect(rows()).toEqual([]);
    });
  });

  describe("opening the page", () => {
    it("tells a visitor nothing about any address", async () => {
      await submit({ contact: "cook@example.com" });
      expect(await loader(args(request(), env))).toEqual({ listHere: true, email: null, listed: false });
    });

    it("fills in a signed-in chef's address, and says so once they are listed", async () => {
      const cookie = await signedIn("ann", "Ann@Example.com");
      expect(await loader(args(request(undefined, cookie), env))).toEqual({ listHere: true, email: "ann@example.com", listed: false });
      await submit({ contact: "ann@example.com" });
      expect(await loader(args(request(undefined, cookie), env))).toEqual({ listHere: true, email: "ann@example.com", listed: true });
    });

    it("fills in nothing for a session whose chef is gone", async () => {
      const cookie = await signedIn("ben", "ben@example.com");
      database.sqlite.prepare(`DELETE FROM "User" WHERE "id" = 'ben'`).run();
      expect(await loader(args(request(undefined, cookie), env))).toEqual({ listHere: true, email: null, listed: false });
    });

    it("has no list on a self-hosted server, or where there is no database", async () => {
      const none = { listHere: false, email: null, listed: false };
      expect(await loader(args(request(), { ...env, SPOONJOY_SELF_HOSTED: "true" }))).toEqual(none);
      expect(await loader(args(request(), null))).toEqual(none);
    });
  });

  describe("page", () => {
    const open = (loaded: unknown, answer?: unknown, at = "/android") => {
      const Stub = createTestRoutesStub([{ path: "/android", Component: Android, loader: () => loaded, action: () => answer }]);
      render(<Stub initialEntries={[at]} />);
    };

    it("leads with the web app, then asks for a phone number or email and says what happens to it", async () => {
      open({ listHere: true, email: null, listed: false }, { joined: true, contact: "cook@example.com" });
      expect(await screen.findByRole("heading", { name: "No Android app yet", level: 1 })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Open Spoonjoy" })).toHaveAttribute("href", "/");
      expect(screen.getByText(/One message, then we delete your number or address\./)).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute("href", "/privacy");
      const field = screen.getByLabelText(requiredLabel("Phone or email"));
      expect(field).toHaveValue("");
      await userEvent.type(field, "cook@example.com");
      await userEvent.click(screen.getByRole("button", { name: "Tell me when it's out" }));
      expect(await screen.findByText("You're on the list")).toBeInTheDocument();
      expect(screen.getByText("We'll email cook@example.com once, when Spoonjoy is on Android. Then we delete your address.")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Tell me when it's out" })).toBeNull();
      expect(screen.getByRole("link", { name: "Open Spoonjoy" })).toBeInTheDocument();
    });

    it("shows the action's message on the field", async () => {
      open({ listHere: true, email: null, listed: false }, { errors: { contact: "That doesn't look right. Check it, and start a phone number with its country code, like +44." } });
      await userEvent.type(await screen.findByLabelText(requiredLabel("Phone or email")), "x@y");
      await userEvent.click(screen.getByRole("button", { name: "Tell me when it's out" }));
      expect(await screen.findByText("That doesn't look right. Check it, and start a phone number with its country code, like +44.")).toBeInTheDocument();
    });

    it("fills in the address that came after the link's #, says where it came from, and takes it out of the address", async () => {
      window.history.replaceState(null, "", `/android#${contactFragment("friend@example.com")}`);
      open({ listHere: true, email: null, listed: false });
      const field = await screen.findByLabelText(requiredLabel("Phone or email"));
      expect(field).toHaveValue("friend@example.com");
      expect(screen.getByText("This came with your invite. Not yours? Change it. We only get it when you press the button.")).toBeInTheDocument();
      expect(window.location.hash).toBe("");
      await userEvent.type(field, "x");
      expect(screen.queryByText(/This came with your invite/)).toBeNull();
    });

    it("fills in a phone number the same way, and says it will be texted", async () => {
      window.history.replaceState(null, "", `/android#${contactFragment("+14155550123")}`);
      open({ listHere: true, email: null, listed: false }, { joined: true, contact: "+14155550123" });
      expect(await screen.findByLabelText(requiredLabel("Phone or email"))).toHaveValue("+14155550123");
      expect(window.location.hash).toBe("");
      expect(screen.getByText(/This came with your invite/)).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Tell me when it's out" }));
      expect(await screen.findByText("We'll text +14155550123 once, when Spoonjoy is on Android. Then we delete your number.")).toBeInTheDocument();
    });

    it("leaves the field empty for an ordinary #link", async () => {
      window.history.replaceState(null, "", "/android#how-it-works!");
      open({ listHere: true, email: null, listed: false });
      expect(await screen.findByLabelText(requiredLabel("Phone or email"))).toHaveValue("");
      expect(screen.queryByText(/This came with your invite/)).toBeNull();
    });

    it("keeps a signed-in chef's own address over the link's", async () => {
      window.history.replaceState(null, "", `/android#${contactFragment("friend@example.com")}`);
      open({ listHere: true, email: "ann@example.com", listed: false });
      expect(await screen.findByLabelText(requiredLabel("Phone or email"))).toHaveValue("ann@example.com");
      expect(screen.queryByText(/This came with your invite/)).toBeNull();
    });

    it("tells a signed-in chef who is listed that they are, with no form", async () => {
      open({ listHere: true, email: "ann@example.com", listed: true });
      expect(await screen.findByText("You're on the list")).toBeInTheDocument();
      expect(screen.getByText(/We'll email ann@example.com once/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Tell me when it's out" })).toBeNull();
    });

    it("points to spoonjoy.app's list where this server keeps none", async () => {
      open({ listHere: false, email: null, listed: false });
      expect(await screen.findByRole("link", { name: "Ask on spoonjoy.app" })).toHaveAttribute("href", "https://spoonjoy.app/android");
      expect(screen.queryByRole("button", { name: "Tell me when it's out" })).toBeNull();
      expect(screen.getByRole("link", { name: "Open Spoonjoy" })).toBeInTheDocument();
    });
  });
});
