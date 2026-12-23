import type { Route } from "./+types/get";
import { handleGet, type App } from "get-the-app";
import { SPOONJOY_APP_STORE_URL } from "~/lib/app-store";

// /get: the one "get Spoonjoy" link, for anything that can't know what the reader is holding (a
// shared link, the footer). An iPhone, iPad or computer goes to the App Store page; an Android
// phone has no app yet, so it goes to /android, and a browser carries whatever follows the # there.
// The rules are get-the-app's (https://github.com/ourostack/get-the-app).
//
// When there is an Android app, set `play` to its Google Play package and Android goes to the store.
export const SPOONJOY_APP: App = {
  store: SPOONJOY_APP_STORE_URL,
  home: SPOONJOY_APP_STORE_URL,
  waitlist: "/android",
  invite: "/join/",
};

export function loader({ request }: Route.LoaderArgs) {
  return handleGet(request, SPOONJOY_APP);
}
