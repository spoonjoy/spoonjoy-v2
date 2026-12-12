export { dateFormatter, relativeFormatter };

const LIMIT = 64;
const dates = new Map<string, Intl.DateTimeFormat>();
const relatives = new Map<string, Intl.RelativeTimeFormat>();

// Stryker disable next-line StringLiteral: only the default locale reaches the empty fallback, and any other fixed text keys it the same way
const keyOf = (locale: Intl.LocalesArgument, options: object | undefined): string => `${Array.isArray(locale) ? locale.join(",") : String(locale ?? "")}\0${JSON.stringify(options)}`;

function cached<T>(map: Map<string, T>, key: string, make: () => T): T {
  let found = map.get(key);
  if (!found) {
    if (map.size >= LIMIT) map.clear();
    map.set(key, (found = make()));
  }
  return found;
}

/**
 * An `Intl.DateTimeFormat` for `locale` and `options`, the same one for the same pair: building one is far dearer than
 * formatting with it, and a list writes many dates. It keeps a bounded set and starts again past it.
 *
 * Internal: Ouro UI components use it; apps don't need to.
 *
 * @example
 * dateFormatter(undefined, { hour: "numeric" }).format(new Date());
 */
function dateFormatter(locale: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  return cached(dates, keyOf(locale, options), () => new Intl.DateTimeFormat(locale, options));
}

/**
 * An `Intl.RelativeTimeFormat` for `locale` and `options`, the same one for the same pair, as {@link dateFormatter} keeps them.
 *
 * Internal: Ouro UI components use it; apps don't need to.
 *
 * @example
 * relativeFormatter(undefined, { numeric: "auto" }).format(-1, "day");
 */
function relativeFormatter(locale: Intl.LocalesArgument, options?: Intl.RelativeTimeFormatOptions): Intl.RelativeTimeFormat {
  return cached(relatives, keyOf(locale, options), () => new Intl.RelativeTimeFormat(locale, options));
}
