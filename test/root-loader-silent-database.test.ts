// @vitest-environment node
import { describe, expect, it } from "vitest";
import { loader } from "~/root";
import { D1NoAnswerError } from "~/lib/d1-transient-retry.server";
import { createUserSessionCookie } from "~/lib/session.server";

describe("a signed-in page when the database doesn't answer", () => {
  async function load(failure: Error) {
    const cookie = (await createUserSessionCookie("u1", null, null, { sessionVersion: 0 })).split(";")[0];
    const DB = { prepare: () => ({ bind: () => ({ first: () => Promise.reject(failure) }) }) };
    return loader({ request: new Request("http://localhost/shopping-list", { headers: { Cookie: cookie } }), params: {}, context: { cloudflare: { env: { DB } } } } as never);
  }

  it("says so with a 503 the error page can show", async () => {
    const answer = await load(new D1NoAnswerError()).then(() => null, (thrown: Response) => thrown);
    expect(answer).toBeInstanceOf(Response);
    expect(answer!.status).toBe(503);
    expect(answer!.headers.get("Retry-After")).toBe("1");
    expect(await answer!.text()).toBe("Spoonjoy's database isn't answering right now. Try again in a moment.");
  });

  it("leaves any other failure as it is", async () => {
    const bug = new Error("D1_ERROR: no such column: nope");
    await expect(load(bug)).rejects.toBe(bug);
  });
});
