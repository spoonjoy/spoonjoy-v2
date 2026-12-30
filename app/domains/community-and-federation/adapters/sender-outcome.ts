import { keepPageWhenLost } from "~/lib/lost-request";

/** The parts of an answer the sender may need. */
export type ModerationAnswer = { intent?: string; success?: boolean; error?: string; retryable?: boolean };

/** Tells the person how what they sent ended. It gets nothing when the request failed without an answer to read. */
type Tell = (answer: ModerationAnswer | undefined) => void;

const waiting = new Map<string, Tell>();

let sends = 0;

/**
 * Call as a request is sent: `tell` runs once, when it is answered, even if the page that sent it has gone.
 * It numbers the send in `sendId`, because the same action can be on its way twice.
 */
export function tellWhenAnswered(form: HTMLFormElement | FormData, tell: Tell): void {
  const id = String(++sends);
  if (form instanceof FormData) form.set("sendId", id);
  else (form.elements.namedItem("sendId") as HTMLInputElement).value = id;
  waiting.set(id, tell);
}

/**
 * The destination's clientAction calls this with its own send, or uses `keepPageWhenLost` by default. It runs the
 * sender's `tell` here because the component may be gone before the answer comes.
 */
export async function tellSenderOutcome(args: { request: Request; serverAction: () => Promise<unknown> }, send?: () => Promise<unknown>): Promise<unknown> {
  const form = args.request.clone().formData();
  let answer: unknown;
  try {
    answer = await (send ? send() : keepPageWhenLost(args));
    return answer;
  } finally {
    // The default keepPageWhenLost has already said that a lost request got no answer, which it returns as a 503.
    const lost = typeof answer === "object" && answer !== null && "init" in answer;
    const id = String((await form).get("sendId"));
    const tell = waiting.get(id);
    waiting.delete(id);
    // Sent again before this one was answered: only the later send has an outcome to tell.
    if (!args.request.signal.aborted && (send || !lost)) tell?.(answer as ModerationAnswer | undefined);
  }
}
