import type { ClientActionFunctionArgs } from "react-router";
import { keepPageWhenLost } from "~/lib/lost-request";
import { checkAccount, keepOneTimeValue, oneTimeClock, revokeOneTimeValue, type OneTimeValue } from "~/lib/one-time-value";
import { keepOneTimeResult } from "~/lib/quiet-reload";

/** The ways a page's saves make and end the values it shows once. */
type OneTimePage<Answer, Page> = {
  /** The value a save's answer brought, if it did. */
  valueIn: (answer: Answer) => OneTimeValue | undefined;
  /** The page's data with what that save changed, for when the server couldn't read it. */
  saved: (answer: Answer, shown: Page) => Page;
  /** What a form may end: one value's id, "all" of them, or nothing. */
  ends?: (form: FormData) => string | undefined;
  /** Whether that form's answer says it changed nothing. A failure that may have come halfway doesn't. */
  changedNothing?: (answer: Answer) => boolean;
  /** Whether that form's answer says that what it was sent to end has ended. */
  ended?: (answer: Answer) => boolean;
};

/**
 * The clientAction of a page that shows something once, such as a new link. The person keeps a value they made whatever
 * happens to the page, and one a save may have ended is off the screen from the press. A lost connection is answered as
 * `keepPageWhenLost` does.
 */
export async function saveOnOneTimePage<Answer extends object, Page extends object>(args: unknown, { valueIn, saved, ends, changedNothing, ended }: OneTimePage<Answer, Page>): Promise<unknown> {
  const { request } = args as ClientActionFunctionArgs;
  const path = new URL(request.url).pathname;
  const sent = oneTimeClock();
  const ending = ends?.(await request.clone().formData());
  const answered = ending ? revokeOneTimeValue(path, ending === "all" ? undefined : ending) : undefined;
  let unchanged = false;
  let surelyEnded = false;
  let settled = sent;
  const { serverAction } = args as ClientActionFunctionArgs;
  const timed = async () => {
    try {
      return await serverAction();
    } finally {
      settled = oneTimeClock();
    }
  };
  try {
    const answer = (await keepPageWhenLost({ ...(args as ClientActionFunctionArgs), serverAction: timed as typeof serverAction })) as Answer | null;
    // A lost answer is `null` with a 503 (keepPageWhenLost).
    if (!answer || "init" in answer) return answer;
    unchanged = Boolean(changedNothing?.(answer));
    surelyEnded = Boolean(ended?.(answer));
    const value = valueIn(answer);
    if (value) {
      // Nothing was kept while it was on its way, so nothing noticed another account signing in.
      await checkAccount(true);
      keepOneTimeValue(path, answer, value, sent);
      keepOneTimeResult<Page>(request, answer, (shown) => saved(answer, shown));
    }
    return answer;
  } finally {
    answered?.(unchanged, settled, surelyEnded);
  }
}
