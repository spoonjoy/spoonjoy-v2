// The meal plan page's action answers, and which of its forms each one belongs to.
import type { DaysListed } from "../application/plan-to-list";

export type PlanActionAnswer =
  | {
      intent?: string;
      errors?: { general?: string };
      error?: string;
      added?: DaysListed;
      /** The list the week went on, when it isn't the cook's own shopping list. */
      list?: { name: string; href: string };
      /** A calendar link just made: shown this once, since only its hash is kept. */
      feedUrl?: string;
      /** When that link was made, as an ISO instant. */
      feedMadeAt?: string;
      /** Whose plan the link shows. */
      viewerId?: string;
      /** Whether making that link replaced one the cook had. */
      replaced?: boolean;
      /** Whether turning the link off found one to turn off. */
      revoked?: boolean;
    }
  | undefined;

/** The errors to show on the form that sent `intent`: its refusal, or the busy database's message. */
export function errorsFor(answer: PlanActionAnswer, intent: string) {
  if (answer?.intent !== intent) return undefined;
  return answer.errors ?? { general: answer.error };
}

/** The new link in an answer, as a value to show once. A cook has one link, so the time it was made tells it from a later one. */
export function calendarLinkIn({ feedUrl, feedMadeAt, viewerId }: NonNullable<PlanActionAnswer>) {
  return { id: feedMadeAt!, label: "Calendar link", value: feedUrl!, account: viewerId };
}
