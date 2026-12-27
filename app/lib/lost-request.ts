import { data, type ClientActionFunctionArgs } from "react-router";
import { NETWORK_FAILURE_MESSAGE, isNetworkFailure } from "~/lib/network-failure";
import { toast } from "~/lib/ouro/toast";

const LOST_REQUEST_TOAST = "lost-request";

/**
 * The clientAction of a page that has no words of its own for a lost connection: a route exports it with
 * `export { keepPageWhenLost as clientAction } from "~/lib/lost-request";`.
 *
 * A form whose request got no answer leaves the page as it was, with what the person wrote, and a message says so until
 * they send a form again or dismiss it. Without this, React Router replaces the page with the error page. A form that
 * posts to another page, such as Log out, still goes there, and shows the error page if that page can't load.
 *
 * The page's action data becomes `null`: not a success, and not the refusal it may have shown before. The 503 stops React Router reloading the page's data, which would fail the same way.
 */
export async function keepPageWhenLost({ serverAction }: ClientActionFunctionArgs): Promise<unknown> {
  toast.dismiss(LOST_REQUEST_TOAST);
  try {
    return await serverAction();
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    toast(NETWORK_FAILURE_MESSAGE, { id: LOST_REQUEST_TOAST, tone: "destructive", duration: Infinity });
    return data(null, { status: 503 });
  }
}
