import type { ClientActionFunctionArgs } from "react-router";
import { keepPageWhenLost } from "~/lib/lost-request";

/** What the server said to a report or a block. */
export type ModerationAnswer = { intent?: string; success?: boolean; error?: string; retryable?: boolean };

/** Tells the person how what they sent ended. It gets nothing when the request failed without an answer to read. */
type Tell = (answer: ModerationAnswer | undefined) => void;

const waiting = new Map<string, Tell>();

let sends = 0;

/**
 * Call as a report or block is sent: `tell` runs once, when it is answered, even if the page that sent it has gone.
 * It numbers the send in the form's hidden `sendId`, because the same block can be on its way twice.
 */
export function tellWhenAnswered(form: HTMLFormElement | FormData, tell: Tell): void {
  const id = String(++sends);
  if (form instanceof FormData) form.set("sendId", id);
  else (form.elements.namedItem("sendId") as HTMLInputElement).value = id;
  waiting.set(id, tell);
}

/**
 * The clientAction reports and blocks post to: `keepPageWhenLost`, then the sender's `tell`. It runs here because a
 * component can be off the page before it sees its answer: the person left, or what they hid went with the reload.
 */
export async function tellSenderOutcome(args: ClientActionFunctionArgs, send?: () => Promise<unknown>): Promise<unknown> {
  const form = args.request.clone().formData();
  let answer: unknown;
  try {
    answer = await (send ? send() : keepPageWhenLost(args));
    return answer;
  } finally {
    // keepPageWhenLost has already said that a lost request got no answer, which it returns as a 503.
    const lost = typeof answer === "object" && answer !== null && "init" in answer;
    const id = String((await form).get("sendId"));
    const tell = waiting.get(id);
    waiting.delete(id);
    if (send || !lost) tell?.(answer as ModerationAnswer | undefined);
  }
}
