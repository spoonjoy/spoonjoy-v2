import { useState } from "react";
import { useLoaderData } from "react-router";

/**
 * A form's answer for as long as it says how things are: until the page's data has loaded again, for another save or
 * because the page did so itself. `busy` is true while the form is sent or its own reload is under way.
 */
export function useCurrentAnswer<T>(answer: T, busy: boolean): T | undefined {
  const page = useLoaderData<unknown>();
  const [seen, setSeen] = useState({ answer, page, busy, old: false });
  let now = seen;
  if (seen.answer !== answer) now = { answer, page, busy, old: false };
  else if (seen.page !== page || seen.busy !== busy) now = { answer, page, busy, old: seen.old || (seen.page !== page && !seen.busy) };
  if (now !== seen) setSeen(now);
  return now.old ? undefined : answer;
}
