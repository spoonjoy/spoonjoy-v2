// Where the cook is, for a plan's "today". The browser knows it and says so in a cookie; until it has, the network the
// request came from gives an estimate.
export type CookTimeZone = {
  name: string;
  /** False for an estimate from the network, which a VPN can put in another country. */
  exact: boolean;
};

/** A plan's time zone until a browser or the network gives a better one: the column's default. */
export const UNSET_TIME_ZONE = "UTC";

export function isTimeZone(value: string | null | undefined): value is string {
  if (!value) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const TIME_ZONE_COOKIE = "sj_time_zone";

/** The `document.cookie` assignment that keeps the browser's time zone for a year, across the whole site. */
export function timeZoneCookie(timeZone: string): string {
  return `${TIME_ZONE_COOKIE}=${timeZone}; Path=/; Max-Age=31536000; SameSite=Lax`;
}

/** The cook's time zone from their request's `Cookie` header, else the network's estimate, else null. */
export function cookTimeZone(cookies: string | null, estimate: string | null | undefined): CookTimeZone | null {
  const pair = (cookies ?? "").split(";").map((part) => part.trim()).find((part) => part.startsWith(`${TIME_ZONE_COOKIE}=`));
  const told = pair?.slice(TIME_ZONE_COOKIE.length + 1);
  if (isTimeZone(told)) return { name: told, exact: true };
  return isTimeZone(estimate) ? { name: estimate, exact: false } : null;
}

/** The time zone a plan is read in: the cook's, unless it is only an estimate and the plan already has one. */
export function planTimeZone(stored: string, cook: CookTimeZone | null): string {
  return cook && (cook.exact || stored === UNSET_TIME_ZONE) ? cook.name : stored;
}
