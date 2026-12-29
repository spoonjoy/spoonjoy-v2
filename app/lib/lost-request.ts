import { data, type ClientActionFunctionArgs } from "react-router";
import { NETWORK_FAILURE_MESSAGE, isNetworkFailure } from "~/lib/network-failure";
import { toast } from "~/lib/ouro/toast";
import { keepInReach, letGoOfAll, pressedControls, type Press } from "~/lib/pressed-controls";

const LOST_REQUEST_TOAST = "lost-request";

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

/** Takes the message off, now that the person is sending again. */
export function clearLostRequest(): void {
  toast.dismiss(LOST_REQUEST_TOAST);
  letGoOfAll();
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
 */
export async function keepPageWhenLost({ serverAction }: Omit<ClientActionFunctionArgs, "serverAction"> & { serverAction: () => Promise<unknown> }): Promise<unknown> {
  // Read now: they may press something else while they wait.
  const pressed = pressedControls();
  clearLostRequest();
  try {
    const answer = await serverAction();
    const saved = savedEarlierIn(answer);
    if (saved) {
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
    return answer;
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    sayRequestLost(pressed);
    return data(null, { status: 503 });
  }
}
