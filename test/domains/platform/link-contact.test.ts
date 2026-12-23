import { contactFragment } from "get-the-app";
import { afterEach, describe, expect, it } from "vitest";
import { holdLinkContact, takeLinkContact } from "~/domains/platform";

afterEach(() => {
  takeLinkContact();
  window.history.replaceState(null, "", "/");
});

describe("a link's contact", () => {
  it("leaves the address of a page that reads one as soon as it is held, and is handed over once", () => {
    window.history.replaceState(null, "", `/android#${contactFragment("friend@example.com")}`);
    holdLinkContact();
    expect(window.location.href).toBe(`${window.location.origin}/android`);
    expect(takeLinkContact()).toBe("friend@example.com");
    expect(takeLinkContact()).toBeNull();
  });

  it("leaves what follows the # alone on any other page, even when it reads as a contact", () => {
    const fragment = contactFragment("step");
    window.history.replaceState(null, "", `/recipes/lemon-herb-rice#${fragment}`);
    holdLinkContact();
    expect(window.location.hash).toBe(`#${fragment}`);
  });

  it("is read from the address when nothing held it first", () => {
    window.history.replaceState(null, "", `/android#${contactFragment("friend@example.com")}`);
    expect(takeLinkContact()).toBe("friend@example.com");
    expect(window.location.hash).toBe("");
  });
});
