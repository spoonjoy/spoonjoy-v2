// The one mail a move-in that ran on the server sends its cook when it ends, since the page tells them they can close
// it. It says what the page's finish screen says, and links there for the rest.
import type { AccountEmailContent } from "~/domains/platform";
import type { MoveInCounts, MoveInStatus } from "./run-move-in";

export interface MoveInEnding {
  status: MoveInStatus;
  /** The job's recipe counts, or null when it stopped before it had read the kitchen. */
  recipes: Pick<MoveInCounts, "created" | "updated" | "unchanged"> | null;
  /** The move-in's own page. */
  link: string;
}

const recipesIn = (n: number) => `${n} ${n === 1 ? "recipe" : "recipes"}`;

export function moveInFinishedEmail({ status, recipes, link }: MoveInEnding): { subject: string; content: AccountEmailContent } {
  const { created, updated, unchanged } = recipes ?? { created: 0, updated: 0, unchanged: 0 };
  if (status === "failed") {
    return {
      subject: "Your move to Spoonjoy stopped before it finished",
      content: {
        preview: "The page says what went wrong and how to carry on.",
        heading: "Your move-in stopped",
        body: [
          "Something stopped your kitchen from moving in. The page says what it was and what to do about it.",
          ...(created ? [`${recipesIn(created)} came in before it stopped, and will still be there when you carry on. Nothing comes in twice.`] : []),
        ],
        action: { label: "See what happened", url: link },
      },
    };
  }
  const already = updated + unchanged;
  const heading = created ? `${recipesIn(created)} moved in` : already ? "Everything was already here" : "Nothing new to move in";
  return {
    subject: created ? "Your kitchen has moved in to Spoonjoy" : "Your move-in is finished",
    content: {
      preview: heading,
      heading,
      body: [
        created ? "Your recipes are in your Spoonjoy kitchen, ready to cook from." : "No new recipes came in this time.",
        ...(already ? [`${already} already here, ${updated} changed.`] : []),
        ...(status === "done-with-issues" ? ["A few things are worth a look. They're listed on the move-in's page."] : []),
      ],
      action: { label: "See how it went", url: link },
    },
  };
}
