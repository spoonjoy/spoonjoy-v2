import type { ClientActionFunctionArgs } from "react-router";
import { keepPageWhenLost } from "~/lib/lost-request";

/** What the server said to a report or a block. */
export type ModerationAnswer = { intent?: string; success?: boolean; error?: string };

/** Tells the person how what they sent ended. It gets nothing when the request failed without an answer to read. */
type Tell = (answer: ModerationAnswer | undefined) => void;

let next: Tell | undefined;

/** Call as a report or block is sent: `tell` runs once, when it is answered, even if the page that sent it has gone. */
export function tellWhenAnswered(tell: Tell): void {
  next = tell;
}

/**
 * The clientAction reports and blocks post to: `keepPageWhenLost`, then the sender's `tell`. It runs here because a
 * component can be off the page before it sees its answer: the person left, or what they hid went with the reload.
 */
export async function tellSenderOutcome(args: ClientActionFunctionArgs): Promise<unknown> {
  const tell = next;
  next = undefined;
  let answer: unknown;
  try {
    answer = await keepPageWhenLost(args);
    return answer;
  } finally {
    // keepPageWhenLost has already said that a lost request got no answer, which it returns as a 503.
    const lost = typeof answer === "object" && answer !== null && "init" in answer;
    if (!lost) tell?.(answer as ModerationAnswer | undefined);
  }
}
