import { data, isRouteErrorResponse } from "react-router";
import { NETWORK_FAILURE_MESSAGE, isNetworkFailure } from "~/lib/network-failure";
import { checkAccount, noteAnswer, notingSave } from "~/lib/one-time-value";
import { toast } from "~/lib/ouro/toast";
import { keepInReach, letGoOfAll, pressedControls, type Press } from "~/lib/pressed-controls";

const LOST_REQUEST_TOAST = "lost-request";
type ActionArgs = { request: Request; serverAction: () => Promise<unknown> };

/** Part of a create form's answer: its first send was saved, and this one says something else (savedEarlierAnswer). */
export type SavedEarlier = { message: string; href: string };

function savedEarlierIn(answer: unknown): SavedEarlier | undefined {
  return (answer as { savedEarlier?: SavedEarlier } | null | undefined)?.savedEarlier;
}

/** Says a request got no answer, until the person sends again or dismisses it, clear of what they pressed to send it. */
export function sayRequestLost(pressed: readonly Press[]): void {
  toast(NETWORK_FAILURE_MESSAGE, { id: LOST_REQUEST_TOAST, tone: "destructive", duration: Infinity });
  keepInReach(pressed, LOST_REQUEST_TOAST);
}

/** Tells the person what an earlier send of a create form saved, and leaves it out of the answer. */
function withoutSavedEarlier(answer: unknown, pressed: readonly Press[]): unknown {
  const saved = savedEarlierIn(answer);
  if (!saved) return answer;
  toast(saved.message, {
    id: LOST_REQUEST_TOAST,
    tone: "warning",
    duration: Infinity,
    action: { label: "Open it", onClick: () => window.location.assign(saved.href) },
  });
  keepInReach(pressed, LOST_REQUEST_TOAST);
  // The page would show these a second time (savedEarlierAnswer).
  return { ...(answer as object), error: undefined, errors: undefined };
}

/**
 * The clientAction of a page that has no words of its own for a lost connection: a route exports it with
 * `export { keepPageWhenLost as clientAction } from "~/lib/lost-request";`.
 *
 * A form whose request got no answer leaves the page as it was, with what the person wrote, and a message says so until
 * they send a form again or dismiss it. The button they pressed stays clear of the message. Without this, React Router
 * replaces the page with the error page. A form that posts to another page, such as Log out, uses `useFormElsewhere`,
 * which keeps this page too.
 *
 * A create form sent again after a lost answer, with other words, is told the first one was saved, with a way to open it.
 *
 * The page's action data becomes `null`: not a success, and not the refusal it may have shown before. The 503 stops
 * React Router reloading the page's data, which would fail the same way.
 *
 * It notes how the save ended (`useLatestAnswer`), and whose account answered it (`checkAccount`).
 */
export async function keepPageWhenLost(args: ActionArgs): Promise<unknown> {
  return keepPage(args);
}

/**
 * For a create form whose token makes sending it twice safe: a save answered with an error the form doesn't know, such
 * as a 500 or a 403 from in front of the server, answers `unconfirmed` instead of the error page. The form shows it
 * beside the words it keeps, so it goes when they leave the page and nothing else they do clears it. A redirect still
 * redirects, and a save the router dropped stays silent.
 */
export async function keepPageWhenSaveFails(args: ActionArgs, unconfirmed: object): Promise<unknown> {
  return keepPage(args, unconfirmed);
}

function isErrorAnswer(error: unknown): boolean {
  if (isRouteErrorResponse(error) || error instanceof Response) return error.status >= 400;
  return error instanceof Error && error.name !== "AbortError";
}

async function keepPage({ request, serverAction }: ActionArgs, unconfirmed?: object): Promise<unknown> {
  // Read now: they may press something else while they wait.
  const pressed = pressedControls();
  toast.dismiss(LOST_REQUEST_TOAST);
  letGoOfAll();
  try {
    let response: unknown;
    try {
      response = await notingSave(() => serverAction());
    } catch (error) {
      if (unconfirmed && request.signal.aborted) throw error;
      if (isNetworkFailure(error)) {
        noteAnswer();
        sayRequestLost(pressed);
        return data(null, { status: 503 });
      }
      if (!unconfirmed || !isErrorAnswer(error)) throw error;
      noteAnswer();
      // As above, the 503 stops React Router reloading the page's data.
      return data(unconfirmed, { status: 503 });
    }
    const answer = withoutSavedEarlier(response, pressed);
    // Dropped by the router for a later save, this one has no outcome to show.
    if (!request?.signal.aborted) noteAnswer(answer);
    return answer;
  } finally {
    // The page doesn't wait for it: a slow check would bring this outcome after a later save's.
    void checkAccount();
  }
}
