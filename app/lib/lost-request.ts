import { data, type ClientActionFunctionArgs } from "react-router";
import { NETWORK_FAILURE_MESSAGE, isNetworkFailure } from "~/lib/network-failure";
import { toast } from "~/lib/ouro/toast";
import { pressedControls, setKeptClear } from "~/lib/pressed-controls";

const LOST_REQUEST_TOAST = "lost-request";

/**
 * The clientAction of a page that has no words of its own for a lost connection: a route exports it with
 * `export { keepPageWhenLost as clientAction } from "~/lib/lost-request";`.
 *
 * A form whose request got no answer leaves the page as it was, with what the person wrote, and a message says so until
 * they send a form again or dismiss it. The message stays clear of the button they pressed, until a press of it gets an
 * answer. Without this, React Router replaces the page with the error page. A form that posts to another page, such
 * as Log out, still goes there, and shows the error page if that page can't load.
 *
 * The page's action data becomes `null`: not a success, and not the refusal it may have shown before. The 503 stops React Router reloading the page's data, which would fail the same way.
 */
export async function keepPageWhenLost({ serverAction }: ClientActionFunctionArgs): Promise<unknown> {
  // Read now: they may press something else while they wait.
  const pressed = pressedControls();
  toast.dismiss(LOST_REQUEST_TOAST);
  try {
    const answer = await serverAction();
    setKeptClear(pressed, false);
    return answer;
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    setKeptClear(pressed, true);
    toast(NETWORK_FAILURE_MESSAGE, { id: LOST_REQUEST_TOAST, tone: "destructive", duration: Infinity });
    return data(null, { status: 503 });
  }
}
