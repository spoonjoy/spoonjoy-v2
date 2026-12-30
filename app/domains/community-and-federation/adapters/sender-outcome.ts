import type { ClientActionFunctionArgs } from "react-router";
import { keepPageWhenLost } from "~/lib/lost-request";

/** What the server said to a report or a block. */
export type ModerationAnswer = { intent?: string; success?: boolean; error?: string };

/** Tells the person how what they sent ended. It gets nothing when the request failed without an answer to read. */
type Tell = (answer: ModerationAnswer | undefined) => void;

const waiting = new Map<string, Tell>();

/** Names what a form asks for, such as blocking one chef. Two can be on their way at once, from different pages. */
export function moderationRequest(form: FormData): string {
  return ["intent", "targetType", "targetId", "chefId"].map((name) => String(form.get(name) ?? "")).join(" ");
}

/** Call as a report or block is sent: `tell` runs once, when it is answered, even if the page that sent it has gone. */
export function tellWhenAnswered(request: string, tell: Tell): void {
  waiting.set(request, tell);
}

/**
 * The clientAction reports and blocks post to: `keepPageWhenLost`, then the sender's `tell`. It runs here because a
 * component can be off the page before it sees its answer: the person left, or what they hid went with the reload.
 */
export async function tellSenderOutcome(args: ClientActionFunctionArgs): Promise<unknown> {
  const form = args.request.clone().formData();
  let answer: unknown;
  try {
    answer = await keepPageWhenLost(args);
    return answer;
  } finally {
    // keepPageWhenLost has already said that a lost request got no answer, which it returns as a 503.
    const lost = typeof answer === "object" && answer !== null && "init" in answer;
    const request = moderationRequest(await form);
    const tell = waiting.get(request);
    waiting.delete(request);
    if (!lost) tell?.(answer as ModerationAnswer | undefined);
  }
}
