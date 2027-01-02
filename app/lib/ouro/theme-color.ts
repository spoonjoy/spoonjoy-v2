export { pageThemeColor, scheduleThemeColor, syncThemeColor };

const THEME_META = 'meta[name="theme-color"]';
const MANAGED_ATTR = "data-ouro-theme-color";

function toHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((v) => Math.min(255, Math.round(v)).toString(16).padStart(2, "0")).join("")}`;
}

function parseSrgb(raw: string): string | null {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(raw);
  if (hex) {
    const digits = hex[1]!.toLowerCase();
    return `#${digits.length === 3 ? digits.replace(/./g, "$&$&") : digits}`;
  }
  const rgb = /^rgba?\(([^)]+)\)$/i.exec(raw);
  if (!rgb) return null;
  const parts = rgb[1]!.split(",").map(Number);
  if ((parts.length !== 3 && parts.length !== 4) || parts.some((n) => !Number.isFinite(n)) || parts[3] === 0) return null;
  return toHex(parts[0]!, parts[1]!, parts[2]!);
}

function paintToHex(raw: string): string | null {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "rgba(0,0,0,0)";
    context.fillStyle = raw;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    if (a) return toHex(r!, g!, b!);
  } catch {
    // Canvas 2D is unavailable.
  }
  return null;
}

function resolveColor(raw: string): string | null {
  return raw ? (parseSrgb(raw) ?? paintToHex(raw)) : null;
}

function readBackground(): string | null {
  const token = getComputedStyle(document.documentElement).getPropertyValue("--background").trim();
  if (token) {
    const direct = parseSrgb(token);
    if (direct) return direct;
    const probe = document.createElement("span");
    probe.style.backgroundColor = "var(--background)";
    document.head.append(probe);
    const computed = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const resolved = resolveColor(computed);
    if (resolved) return resolved;
  }
  return document.body ? resolveColor(getComputedStyle(document.body).backgroundColor) : null;
}

/**
 * Syncs `<meta name="theme-color" data-ouro-theme-color>` to the active `--background` color
 * (falling back to `<body>`'s background when `--background` is unset) and disables static
 * `theme-color` metas so browser chrome matches the active scheme and theme preset.
 *
 * Returns the applied `#rrggbb` color, or `null` on the server or when no opaque background
 * resolves.
 *
 * @claim "Returns the applied `#rrggbb` color" registry/ouro/lib/ouro/theme-color.test.ts verify:testExists(registry/ouro/lib/ouro/theme-color.test.ts::syncThemeColor > returns null without crashing or removing static metas when no opaque background resolves)
 */
function syncThemeColor(): string | null {
  /* istanbul ignore if @preserve -- server only */
  // Stryker disable next-line ConditionalExpression,StringLiteral: browser tests always have a document; the guard is for server rendering
  if (typeof document === "undefined") return null;
  const head = document.head;
  if (!head || typeof getComputedStyle !== "function") return null;
  const color = readBackground();
  if (!color) return null;
  let managed = head.querySelector<HTMLMetaElement>(`[${MANAGED_ATTR}=""]`);
  if (!managed) {
    managed = document.createElement("meta");
    managed.name = "theme-color";
    managed.setAttribute(MANAGED_ATTR, "");
    head.append(managed);
  }
  for (const existing of head.querySelectorAll(`${THEME_META}:not([${MANAGED_ATTR}])`)) existing.setAttribute("media", "not all");
  managed.content = color;
  return color;
}

/**
 * @internal Schedules {@link syncThemeColor} on the next animation frame so mount effects do not
 * force a synchronous style read during commit, returning a cleanup function that cancels it.
 */
function scheduleThemeColor(): () => void {
  const frame = requestAnimationFrame(syncThemeColor);
  return () => cancelAnimationFrame(frame);
}

/**
 * @internal Gives the browser's own bars `fill`, or the colour `bar` has in the theme as the theme changes, for as long as a
 * page shows. Its meta is the first in the head, which is the one a browser reads, and the others are left as they are.
 */
function pageThemeColor(bar: Element, fill: string | undefined): () => void {
  const meta = document.createElement("meta");
  meta.name = "theme-color";
  meta.setAttribute(MANAGED_ATTR, "page");
  const sync = () => { meta.content = fill ?? resolveColor(getComputedStyle(bar).backgroundColor)!; };
  sync();
  document.head.prepend(meta);
  // The scheme and the theme are classes and attributes of the root.
  const themed = new MutationObserver(sync);
  themed.observe(document.documentElement, { attributes: true });
  return () => {
    themed.disconnect();
    meta.remove();
  };
}
