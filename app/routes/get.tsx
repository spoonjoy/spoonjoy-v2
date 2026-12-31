import type { Route } from "./+types/get";
import { handleGet } from "get-the-app";
import { SPOONJOY_APP } from "~/lib/app-store";

// /get: the one "get Spoonjoy" link, for anything that can't know what the reader is holding (a
// shared link, the footer). An iPhone, iPad or computer goes to the App Store page; an Android
// phone has no app yet, so it goes to /android, and a browser carries whatever follows the # there.
// The rules are get-the-app's (https://github.com/ourostack/get-the-app), and SPOONJOY_APP says where each goes.

export function loader({ request }: Route.LoaderArgs) {
  return handleGet(request, SPOONJOY_APP);
}
