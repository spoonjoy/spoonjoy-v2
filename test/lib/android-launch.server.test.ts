// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { join, type App, type ListDatabase } from "get-the-app";
import { MAIL_PAUSE_MS, tellAndroidList, type AndroidLaunchEnv } from "~/lib/android-launch.server";
import { migratedSqliteD1, type MigratedSqlite } from "../helpers/migrated-sqlite";
import { expectConsoleError } from "../warning-policy";

const OUT: App = { home: "/", waitlist: "/android", invite: "/join/", play: "app.example" };
const MAIL: AndroidLaunchEnv = {
  SPOONJOY_AZURE_EMAIL_CONNECTION: "endpoint=https://mail.example.communication.azure.com/;accesskey=c2VjcmV0LWtleQ==",
  SPOONJOY_EMAIL_FROM: "hello@spoonjoy.app",
};
const TEXTS: AndroidLaunchEnv = { TWILIO_ACCOUNT: "ACmadeup", TWILIO_KEY: "SKmadeup", TWILIO_SECRET: "made-up", TWILIO_FROM: "+14155550100" };
const COOK = "cook@example.com";
const PHONE = "+14155550123";
const PLAY = "https://play.google.com/store/apps/details?id=app.example";

let database: MigratedSqlite;
let list: ListDatabase;
const providers = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

const waiting = () => database.sqlite.prepare(`SELECT "contact" FROM "waitlist" WHERE "told_at" IS NULL ORDER BY "contact"`).all().map((row) => (row as { contact: string }).contact);
const tell = (env: AndroidLaunchEnv, app = OUT, pauseMs = 0) => tellAndroidList(list, {} as never, env, app, pauseMs);

beforeEach(async () => {
  database = migratedSqliteD1();
  list = database.binding as unknown as ListDatabase;
  await join(list, COOK);
  providers.mockReset();
  providers.mockImplementation(async () => new Response("{}", { status: 202 }));
  vi.stubGlobal("fetch", providers);
});

afterEach(() => {
  database.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("telling the Android list", () => {
  it("tells nobody while there is no Android app, or on a self-hosted server", async () => {
    await join(list, PHONE);
    await tell({ ...MAIL, ...TEXTS }, { ...OUT, play: undefined });
    await tell({ ...MAIL, ...TEXTS, SPOONJOY_SELF_HOSTED: "true" });
    expect(providers).not.toHaveBeenCalled();
    expect(waiting()).toEqual([PHONE, COOK]);
  });

  it("mails an address and texts a number, once each, and forgets them", async () => {
    await join(list, PHONE);
    await tell({ ...MAIL, ...TEXTS });
    await tell({ ...MAIL, ...TEXTS });

    expect(providers).toHaveBeenCalledTimes(2);
    const sent = (host: string) => providers.mock.calls.find(([url]) => new URL(url).host === host)![1].body;
    const mail = JSON.parse(String(sent("mail.example.communication.azure.com")));
    expect(mail.recipients.to).toEqual([{ address: COOK }]);
    expect(mail.content.subject).toBe("Spoonjoy is on Android");
    expect(mail.content.plainText).toContain(`Get the app: ${PLAY}`);
    expect(Object.fromEntries(sent("api.twilio.com") as URLSearchParams)).toEqual({
      To: PHONE,
      From: "+14155550100",
      Body: `Spoonjoy is on Android. You asked us to tell you when it was out: ${PLAY}`,
    });
    expect(database.sqlite.prepare(`SELECT * FROM "waitlist"`).all()).toEqual([]);
  });

  it("keeps whoever it has no way to reach", async () => {
    await join(list, PHONE);
    expectConsoleError("1 people asked for a text, and nothing here can send one");
    await tell({ ...MAIL, ...TEXTS, TWILIO_FROM: undefined });
    expect(waiting()).toEqual([PHONE]);
    await join(list, COOK);
    await tell(TEXTS);
    expect(waiting()).toEqual([COOK]);
  });

  it("tries a refused mail again next time, and never one that may have gone out", async () => {
    expectConsoleError("launch message failed", "Azure429");
    providers.mockResolvedValueOnce(new Response(null, { status: 429 }));
    await tell(MAIL);
    expect(waiting()).toEqual([COOK]);

    expectConsoleError("launch message failed", "unknown");
    providers.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await tell(MAIL);
    await tell(MAIL);
    expect(providers).toHaveBeenCalledTimes(2);
  });

  it("never texts a number again when Twilio's answer didn't come", async () => {
    await join(list, PHONE);
    expectConsoleError("launch message failed", "unknown");
    providers.mockRejectedValueOnce(new DOMException("The operation timed out", "TimeoutError"));
    await tell(TEXTS);
    await tell(TEXTS);
    expect(providers).toHaveBeenCalledTimes(1);
  });

  it("forgets an address nobody can be reached at, and only once it's clear the address is why", async () => {
    expectConsoleError("launch message failed", "Azure400");
    providers.mockResolvedValueOnce(new Response(null, { status: 400 }));
    await tell(MAIL);
    expect(waiting()).toEqual([COOK]);

    await join(list, "second@example.com");
    providers.mockResolvedValueOnce(new Response("{}", { status: 202 })).mockResolvedValueOnce(new Response(null, { status: 400 }));
    await tell(MAIL);
    expect(database.sqlite.prepare(`SELECT * FROM "waitlist"`).all()).toEqual([]);

    await join(list, COOK);
    const send = vi.fn().mockRejectedValue(Object.assign(new Error("nobody"), { code: "E_RECIPIENT_SUPPRESSED" }));
    await tell({ SPOONJOY_EMAIL_FROM: "hello@spoonjoy.app", EMAIL: { send } });
    expect(send).toHaveBeenCalledTimes(1);
    expect(database.sqlite.prepare(`SELECT * FROM "waitlist"`).all()).toEqual([]);
  });

  it("waits before each mail, to leave some of the provider's minute for password resets", async () => {
    vi.useFakeTimers();
    const done = tellAndroidList(list, {} as never, MAIL, OUT);
    await vi.advanceTimersByTimeAsync(MAIL_PAUSE_MS - 1);
    expect(providers).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(providers).toHaveBeenCalledTimes(1);
  });
});
