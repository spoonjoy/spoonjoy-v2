import { useState } from "react";
import { useLoaderData } from "react-router";
import { isOlderPage, useLatestAnswer } from "~/lib/one-time-value";
import { isSettlingPage } from "~/lib/quiet-reload";

/**
 * A form's answer for as long as it says how things are: until another save on the page ends, or the page's data has
 * loaded again, for that save or because the page did so itself, unless only to settle what that save left in doubt. `busy` is true while the form is sent or its own reload
 * is under way.
 */
export function useCurrentAnswer<T>(answer: T, busy: boolean): T | undefined {
  const latest = useLatestAnswer(answer);
  const page = useLoaderData<object>();
  const [seen, setSeen] = useState({ answer, page, busy, old: false });
  let now = seen;
  if (seen.answer !== answer) now = { answer, page, busy, old: false };
  else if (seen.page !== page || seen.busy !== busy) now = { answer, page, busy, old: seen.old || (seen.page !== page && !seen.busy && !isOlderPage(page, answer) && !isSettlingPage(page)) };
  if (now !== seen) setSeen(now);
  return now.old ? undefined : latest;
}
