import { useCallback, useEffect, useRef, useState } from "react";
import { useActionData } from "react-router";
import { newBrowserId } from "~/lib/browser-id";
import { typingTaken } from "~/lib/kept-typing";

/** A token made in the browser, and how to replace it, which returns the old one. */
function useBrowserToken() {
  const [token, setToken] = useState("");
  const current = useRef("");
  const replace = useCallback(() => {
    const old = current.current;
    current.current = newBrowserId();
    setToken(current.current);
    return old;
  }, []);
  useEffect(() => {
    replace();
  }, [replace]);
  return { token, replace };
}

/**
 * A form's write token: the same submission carries the same token, so a resubmit (after the
 * server could not save it, or a double tap) is recognised as the same write, and the server
 * writes it once. `renew` makes a fresh one once a write has succeeded, so the next submission is
 * a new write. The token is made in the browser, never during server rendering; until then it is
 * empty, and the server keys the write on its request alone. Renewing also says the form's text was taken, so it isn't
 * kept as unsent (~/lib/kept-typing).
 */
export function useWriteToken(): [token: string, renew: () => void] {
  const { token, replace } = useBrowserToken();
  const renew = useCallback(() => typingTaken(replace()), [replace]);
  return [token, renew];
}

const unfinishedWrites = new Map<string, string>();

/**
 * The write token for `name`, such as one recipe's add to the list, kept until `finishWrite` says that write is in. It
 * outlives the page, so someone who left before the answer, came back and sent it again is still recognised.
 */
export function unfinishedWriteToken(name: string): string {
  const token = unfinishedWrites.get(name) ?? newBrowserId();
  unfinishedWrites.set(name, token);
  return token;
}

/** Call once `name`'s write is in: the next one is a new write. */
export function finishWrite(name: string): void {
  unfinishedWrites.delete(name);
}

/**
 * A write token for a form whose answers the page reads itself, such as a fetcher's. `landed` says whether `answer`
 * means the write is in: the next submission is then a new write. A lost answer (`null`) or a refusal keeps the token,
 * so the same submission sent again is recognised.
 */
export function useAnswerWriteToken(answer: unknown, landed: boolean): string {
  const [token, renew] = useWriteToken();
  useEffect(() => {
    if (landed) renew();
  }, [answer, landed, renew]);
  return token;
}

/**
 * A create form's write token. It is kept while the form is refused or its answer is lost, and renewed once an answer
 * said what an earlier send saved (`savedEarlierAnswer`): the person knows about that one, so the next send is a new one.
 * What this form sent wasn't saved, so its text still counts as unsent.
 */
export function useCreateFormToken(answer: unknown): string {
  const { token, replace } = useBrowserToken();
  const savedEarlier = Boolean((answer as { savedEarlier?: unknown } | null | undefined)?.savedEarlier);
  useEffect(() => {
    if (savedEarlier) replace();
  }, [answer, savedEarlier, replace]);
  return token;
}

/**
 * A write token for forms that post to the route's action, renewed when the action answers
 * success for one of `intents`. A resubmit of the same submission (after a 503 or a lost answer)
 * keeps the token; the next real submission gets a new one.
 */
export function useActionWriteToken(intents: readonly string[]): string {
  const [token, renew] = useWriteToken();
  const actionData = useActionData() as { success?: unknown; intent?: unknown } | undefined;
  const intentList = intents.join("\n");
  useEffect(() => {
    if (actionData?.success === true && intentList.split("\n").includes(String(actionData.intent))) renew();
  }, [actionData, intentList, renew]);
  return token;
}
