import { useCallback, useEffect, useState } from "react";
import { useActionData } from "react-router";
import { newBrowserId } from "~/lib/browser-id";

/**
 * A form's write token: the same submission carries the same token, so a resubmit (after the
 * server could not save it, or a double tap) is recognised as the same write, and the server
 * writes it once. `renew` makes a fresh one once a write has succeeded, so the next submission is
 * a new write. The token is made in the browser, never during server rendering; until then it is
 * empty, and the server keys the write on its request alone.
 */
export function useWriteToken(): [token: string, renew: () => void] {
  const [token, setToken] = useState("");
  const renew = useCallback(() => setToken(newBrowserId()), []);
  useEffect(renew, [renew]);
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
 */
export function useCreateFormToken(answer: unknown): string {
  return useAnswerWriteToken(answer, Boolean((answer as { savedEarlier?: unknown } | null | undefined)?.savedEarlier));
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
