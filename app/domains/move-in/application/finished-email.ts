// The mail a move-in that ran on the server sends its cook when it ends, since the page tells them they can close it.
// It gives the outcome and links to the move-in's page for the rest.
import type { AccountEmailContent } from "~/domains/platform";
import type { MoveInCounts, MoveInStatus } from "./run-move-in";

export interface MoveInEnding {
  status: MoveInStatus;
  /** The job's recipe counts, or null when it stopped before it had read the kitchen. */
  recipes: Omit<MoveInCounts, "found"> | null;
  /** Why it stopped, as the move-in's page says it; null when it didn't. */
  failure: string | null;
  /** The move-in's own page. */
  link: string;
}

const recipesIn = (n: number) => `${n} ${n === 1 ? "recipe" : "recipes"}`;
const were = (n: number) => (n === 1 ? "was" : "were");

export function moveInFinishedEmail({ status, recipes, failure, link }: MoveInEnding): { subject: string; content: AccountEmailContent } {
  const { created, updated, unchanged, skipped, failed } = recipes ?? { created: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0 };
  if (status === "failed") {
    return {
      subject: "Your move-in to Spoonjoy stopped before it finished",
      content: {
        preview: "Here's why, and how to carry on.",
        heading: "Your move-in stopped",
        body: [
          ...(created ? [`${recipesIn(created)} moved in before it stopped.`] : []),
          // The page's own words, quoted, since they tell the cook what to do on that page.
          failure ? `The move-in's page says: “${failure}”` : "The move-in's page says what to do next.",
        ],
        action: { label: "Open your move-in", url: link },
      },
    };
  }
  const already = updated + unchanged;
  const heading = created
    ? `${recipesIn(created)} moved in${failed ? `, ${failed} didn't` : ""}`
    : failed
      ? `${recipesIn(failed)} didn't move in`
      : updated
        ? `${recipesIn(updated)} updated`
        : already && !skipped
          ? "Everything was already here"
          : "Nothing new moved in";
  const updatedToo = !updated ? "" : updated === already ? ` and ${were(updated)} updated` : `, and ${updated} of them ${were(updated)} updated`;
  const subject = failed
    ? `${recipesIn(failed)} didn't move in to Spoonjoy`
    : created
      ? "Your kitchen has moved in to Spoonjoy"
      : "Your move-in to Spoonjoy is finished";
  return {
    subject,
    content: {
      preview: heading,
      heading,
      body: [
        ...(created ? ["What moved in is in your Spoonjoy kitchen, ready to cook from."] : []),
        ...(already ? [`${recipesIn(already)} ${were(already)} already here${updatedToo}.`] : []),
        ...(skipped ? [`${recipesIn(skipped)} ${were(skipped)} left out.`] : []),
        ...(status === "done-with-issues" ? ["The move-in's page lists what to look over."] : []),
      ],
      action: { label: "See how it went", url: link },
    },
  };
}
