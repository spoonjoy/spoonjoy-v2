import type { ClientActionFunctionArgs } from "react-router";
import { keepPageWhenLost } from "~/lib/lost-request";
import { checkAccount, keepOneTimeValue, noteAnswer, oneTimeClock, revokeOneTimeValue, type OneTimeValue } from "~/lib/one-time-value";
import { keepOneTimeResult } from "~/lib/quiet-reload";

type Refusal = { success?: boolean; error?: unknown; errors?: unknown };

/** The ways a page's saves make and end the values it shows once. */
type OneTimePage<Answer, Page> = {
  /** The value a save's answer brought, if it did. */
  valueIn: (answer: Answer) => OneTimeValue | undefined;
  /** The page's data with what that save changed, for when the server couldn't read it. */
  saved: (answer: Answer, shown: Page) => Page;
  /** What a form ends: one value's id, "all" of them, all the page doesn't "list" once it has loaded again, or nothing. */
  ends?: (form: FormData) => string | undefined;
};

/**
 * The clientAction of a page that shows something once, such as a new link. The person keeps a value they made whatever
 * happens to the page, and one a save may have ended is off the screen from the press. A lost connection is answered as
 * `keepPageWhenLost` does.
 */
export async function saveOnOneTimePage<Answer extends object, Page extends object>(args: unknown, { valueIn, saved, ends }: OneTimePage<Answer, Page>): Promise<unknown> {
  const { request } = args as ClientActionFunctionArgs;
  const sent = oneTimeClock();
  const ended = ends?.(await request.clone().formData());
  const answered = ended ? revokeOneTimeValue(ended === "all" || ended === "list" ? undefined : ended) : undefined;
  let end: "refused" | "saved" | "lost" = "lost";
  try {
    const answer = (await keepPageWhenLost(args as ClientActionFunctionArgs)) as Answer | null;
    // A lost answer is `null` with a 503 (keepPageWhenLost).
    if (!answer || "init" in answer) return answer;
    noteAnswer(answer);
    const refusal = answer as Refusal;
    if (refusal.success === false || refusal.error || refusal.errors) end = "refused";
    else if (ended !== "list") end = "saved";
    const value = valueIn(answer);
    if (value) {
      keepOneTimeValue(new URL(request.url).pathname, answer, value, sent);
      keepOneTimeResult<Page>(request, answer, (shown) => saved(answer, shown));
    } else await checkAccount();
    return answer;
  } catch (error) {
    await checkAccount();
    throw error;
  } finally {
    answered?.(end);
  }
}
