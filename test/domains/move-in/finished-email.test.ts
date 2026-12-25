import { describe, expect, it } from "vitest";
import { moveInFinishedEmail, type MoveInEnding } from "~/domains/move-in/application/finished-email";

const link = "https://spoonjoy.app/move-in?job=movein_1";
const none = { created: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0 };
const words = (status: MoveInEnding["status"], recipes: Partial<typeof none> | null, failure: string | null = null) => {
  const { subject, content } = moveInFinishedEmail({ status, recipes: recipes && { ...none, ...recipes }, failure, link });
  expect(content.action?.url).toBe(link);
  return [subject, content.heading, ...content.body];
};
const ready = "What moved in is in your Spoonjoy kitchen, ready to cook from.";
const lookOver = "The move-in's page lists what to look over.";

describe("moveInFinishedEmail", () => {
  it("says how many recipes moved in, were already here or were left out", () => {
    expect(words("done", { created: 1 })).toEqual(["Your kitchen has moved in to Spoonjoy", "1 recipe moved in", ready]);
    expect(words("done-with-issues", { created: 12, updated: 2, unchanged: 3, skipped: 1 })).toEqual([
      "Your kitchen has moved in to Spoonjoy",
      "12 recipes moved in",
      ready,
      "5 recipes were already here, and 2 of them were updated.",
      "1 recipe was left out.",
      lookOver,
    ]);
  });

  it("leads with the recipes that didn't move in", () => {
    expect(words("done-with-issues", { created: 3, failed: 497 })).toEqual(["497 recipes didn't move in to Spoonjoy", "3 recipes moved in, 497 didn't", ready, lookOver]);
    expect(words("done-with-issues", { failed: 40 })).toEqual(["40 recipes didn't move in to Spoonjoy", "40 recipes didn't move in", lookOver]);
    // Moved in again after one recipe failed the first time, and it failed again.
    expect(words("done-with-issues", { unchanged: 499, failed: 1 })).toEqual(["1 recipe didn't move in to Spoonjoy", "1 recipe didn't move in", "499 recipes were already here.", lookOver]);
  });

  it("says what a move-in that brought nothing new did", () => {
    const finished = "Your move-in to Spoonjoy is finished";
    expect(words("done", { updated: 1, unchanged: 1 })).toEqual([finished, "1 recipe updated", "2 recipes were already here, and 1 of them was updated."]);
    expect(words("done", { updated: 1 })).toEqual([finished, "1 recipe updated", "1 recipe was already here and was updated."]);
    expect(words("done", { updated: 3 })).toEqual([finished, "3 recipes updated", "3 recipes were already here and were updated."]);
    expect(words("done", { unchanged: 4 })).toEqual([finished, "Everything was already here", "4 recipes were already here."]);
    expect(words("done", null)).toEqual([finished, "Nothing new moved in"]);
    expect(words("done-with-issues", { unchanged: 1, skipped: 2 })).toEqual([finished, "Nothing new moved in", "1 recipe was already here.", "2 recipes were left out.", lookOver]);
  });

  it("says why a move-in stopped, and what moved in before it did", () => {
    const [subject, heading] = ["Your move-in to Spoonjoy stopped before it finished", "Your move-in stopped"];
    expect(words("failed", null, "Your recipe server didn't answer.")).toEqual([subject, heading, "The move-in's page says: “Your recipe server didn't answer.”"]);
    expect(words("failed", { created: 7 })).toEqual([subject, heading, "7 recipes moved in before it stopped.", "The move-in's page says what to do next."]);
  });
});
