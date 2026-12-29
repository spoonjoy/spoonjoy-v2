import { useState } from "react";
import { useLoaderData } from "react-router";
import { cameAfter, isOlderPage } from "~/lib/one-time-value";

/**
 * A form's answer for as long as it says how things are: until the page's data has loaded again, for another save or
 * because the page did so itself, or one of the page's `other` answers came after it. `busy` is true while the form is
 * sent or its own reload is under way.
 */
export function useCurrentAnswer<T>(answer: T, busy: boolean, ...others: unknown[]): T | undefined {
  const page = useLoaderData<object>();
  const [seen, setSeen] = useState({ answer, page, busy, old: false });
  let now = seen;
  if (seen.answer !== answer) now = { answer, page, busy, old: false };
  else if (seen.page !== page || seen.busy !== busy) now = { answer, page, busy, old: seen.old || (seen.page !== page && !seen.busy && !isOlderPage(page, answer)) };
  if (now !== seen) setSeen(now);
  return now.old || others.some((other) => cameAfter(other, answer)) ? undefined : answer;
}
