import { describe, expect, it } from "vitest";
import { moveInFinishedEmail } from "~/domains/move-in/application/finished-email";

const link = "https://spoonjoy.app/move-in?job=movein_1";
const words = (ending: Parameters<typeof moveInFinishedEmail>[0]) => {
  const { subject, content } = moveInFinishedEmail(ending);
  expect(content.action?.url).toBe(link);
  return [subject, content.heading, ...content.body];
};

describe("moveInFinishedEmail", () => {
  it("says how many recipes came in, what was already here and that some need a look", () => {
    expect(words({ status: "done", recipes: { created: 1, updated: 0, unchanged: 0 }, link })).toEqual([
      "Your kitchen has moved in to Spoonjoy",
      "1 recipe moved in",
      "Your recipes are in your Spoonjoy kitchen, ready to cook from.",
    ]);
    expect(words({ status: "done-with-issues", recipes: { created: 12, updated: 2, unchanged: 3 }, link })).toEqual([
      "Your kitchen has moved in to Spoonjoy",
      "12 recipes moved in",
      "Your recipes are in your Spoonjoy kitchen, ready to cook from.",
      "5 already here, 2 changed.",
      "A few things are worth a look. They're listed on the move-in's page.",
    ]);
  });

  it("doesn't say anything moved in when nothing did", () => {
    expect(words({ status: "done", recipes: { created: 0, updated: 0, unchanged: 4 }, link })).toEqual([
      "Your move-in is finished",
      "Everything was already here",
      "No new recipes came in this time.",
      "4 already here, 0 changed.",
    ]);
    expect(words({ status: "done", recipes: null, link })).toEqual(["Your move-in is finished", "Nothing new to move in", "No new recipes came in this time."]);
  });

  it("says a move-in stopped, and what came in before it did", () => {
    const stopped = ["Your move to Spoonjoy stopped before it finished", "Your move-in stopped", "Something stopped your kitchen from moving in. The page says what it was and what to do about it."];
    expect(words({ status: "failed", recipes: null, link })).toEqual(stopped);
    expect(words({ status: "failed", recipes: { created: 7, updated: 0, unchanged: 0 }, link })).toEqual([
      ...stopped,
      "7 recipes came in before it stopped, and will still be there when you carry on. Nothing comes in twice.",
    ]);
  });
});
