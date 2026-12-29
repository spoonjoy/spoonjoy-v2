// "Your password was changed", for the log-in page to say once to the one browser that changed it. It rides in a
// signed, short-lived cookie rather than the address, which anyone could be sent.
import { createCookie } from "react-router";
import { signedCookieSettings, type SessionEnv } from "~/lib/session.server";

const NOTICE_COOKIE = "__password_changed";
const NOTICE_SECONDS = 60;

function noticeCookie(env: SessionEnv | null | undefined, request: Request) {
  const { secret, secure } = signedCookieSettings(env, request);
  return createCookie(NOTICE_COOKIE, { secrets: [secret], secure, httpOnly: true, sameSite: "lax", path: "/", maxAge: NOTICE_SECONDS });
}

/** A Set-Cookie value that has the log-in page say the password was changed. */
export function rememberPasswordChanged(env: SessionEnv | null | undefined, request: Request): Promise<string> {
  return noticeCookie(env, request).serialize(true);
}

/** When this browser is to be told its password was changed: the Set-Cookie value that ends the notice. Otherwise null. */
export async function takePasswordChanged(env: SessionEnv | null | undefined, request: Request): Promise<string | null> {
  const cookie = noticeCookie(env, request);
  return (await cookie.parse(request.headers.get("Cookie"))) === true ? cookie.serialize("", { maxAge: 0, expires: new Date(0) }) : null;
}
