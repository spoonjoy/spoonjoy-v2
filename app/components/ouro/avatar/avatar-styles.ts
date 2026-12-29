import type { AvatarPresence, AvatarSize } from "~/components/ouro/avatar/avatar";

export { avatarPresenceGlyph, groupChatWith, plainSizes, presenceMarks, presenceStates, presenceWords, type PresenceState };

// Shared helpers for Avatar and the components that draw one. They live apart from the
// components so each component file exports only components, which React Fast Refresh needs.
// The import and the export list come first because the shadcn CLI drops comments before a file's first statement.

/**
 * What screen readers hear after a group chat's name: who is in it, the first two by name and the
 * rest as a count ("group chat with Captain Nemo, Professor Aronnax and 2 others"). Shared with
 * `ConversationList`.
 *
 * @internal
 * @claim "the first two by name and the rest as a count" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar group chats > says the group's name and who is in it)
 */
function groupChatWith(names: readonly string[]): string {
  const [a, b, c] = names;
  if (names.length === 1) return `group chat with ${a}`;
  if (names.length === 2) return `group chat with ${a} and ${b}`;
  if (names.length === 3) return `group chat with ${a}, ${b} and ${c}`;
  return `group chat with ${a}, ${b} and ${names.length - 2} others`;
}

/** The sizes whose small presence dot has its mark drawn bolder. */
const plainSizes: readonly AvatarSize[] = ["xs", "sm"];

/** The presences that draw a dot, which `"unknown"` does not. */
const presenceStates = [
  "available",
  "busy",
  "away",
  "do-not-disturb",
  "offline",
  "out-of-office",
  "available-out-of-office",
  "busy-out-of-office",
  "do-not-disturb-out-of-office",
] as const satisfies readonly AvatarPresence[];

type PresenceState = (typeof presenceStates)[number];

// Each state's dot reads its own --ouro-presence-* custom property before the general tone it
// shipped with, so an app (a Teams-themed one, drawing Away as amber rather than Ouro's warning
// orange) can re-point one state's color without changing every other use of that tone. Unset,
// every dot draws exactly as it did before these existed.
const available = "fill-(--ouro-presence-available,var(--success))";
const availableInk = { className: "stroke-(--ouro-presence-available-foreground,var(--success-foreground))" } as const;
const busy = "fill-(--ouro-presence-busy,var(--destructive))";
const busyInk = "fill-(--ouro-presence-busy-foreground,var(--destructive-foreground))";
const away = "fill-(--ouro-presence-away,var(--warning))";
const awayInk = { className: "stroke-(--ouro-presence-away-foreground,var(--warning-foreground))" } as const;
const offline = { className: "stroke-(--ouro-presence-offline,var(--muted-foreground))" } as const;
const outOfOffice = { className: "stroke-(--ouro-presence-out-of-office,var(--primary))" } as const;
// Only the combined states draw these lines, so they are stroke attributes rather than classes, which would add two rules to every page's CSS.
const availableLine = { stroke: "var(--ouro-presence-available,var(--success))" } as const;
const busyLine = { stroke: "var(--ouro-presence-busy,var(--destructive))" } as const;

// The dot's outline is the avatar's own squircle (corner-shape: superellipse(2), |x|^4 + |y|^4 = r^4 on this 16-unit viewBox),
// drawn as four cubic Bézier quarters (0.9185r handles, within 0.03px of the exact curve at 11px) so every engine shows the same shape
// and Linux WebKit's non-composited and composited rasterizers agree: a 48-vertex straight-line polygon switched rasterizers across layers (#6160).
// r is 8 for the filled dot and 7 for the ring's centerline.
const dotFill = "M16 8C16 15.35 15.35 16 8 16C0.65 16 0 15.35 0 8C0 0.65 0.65 0 8 0C15.35 0 16 0.65 16 8Z";
const dotRing = "M15 8C15 14.43 14.43 15 8 15C1.57 15 1 14.43 1 8C1 1.57 1.57 1 8 1C14.43 1 15 1.57 15 8Z";
const checkMark = "M4.75 8.25 7 10.5l4.25-4.5";
const barMark = { x: "5", y: "7", width: "6", height: "2", rx: "1" } as const;

/** A line's color: a class, or the stroke attribute itself. */
type LineColor = { readonly className: string } | { readonly stroke: string };

/** One shape of a dot: its SVG element and that element's attributes, named as React names them. */
type PresenceMark = readonly ["path" | "rect", Readonly<Record<string, string | number>>];

/**
 * What a presence dot draws in its view box: a shape per state, so color is not the only cue.
 *
 * @internal
 */
function presenceMarks(state: PresenceState, small: boolean): readonly PresenceMark[] {
  // Every state but busy draws its mark at every size, not just from 40px up (ourostack/ouro-ui#3805 for
  // available and away): a bare ring at 8 or 9px reads as an empty checkbox. Busy while out of office is
  // the one bare ring, because busy has no mark to put in it (ourostack/ouro-ui#7186).
  // At the 8 and 9px dot sizes, the mark's own stroke widens from 1.75 to 2.5 of this 16-unit viewBox's units so it still anti-aliases to a crisp, bold edge rather than fading, as
  // measured on the actual 8px and 9px dots; 40px and up, where the thinner weight already reads
  // clearly, keeps the original weight so its baseline stays unchanged. Do not disturb's bar is a
  // filled rect rather than a stroke for the same reason, at every size, as it always was.
  const line = { fill: "none", strokeWidth: small ? 2.5 : 1.75, strokeLinecap: "round", strokeLinejoin: "round" };
  const dot = (className: string): PresenceMark => ["path", { "data-slot": "avatar-presence-shape", "data-ouro-presence-shape": "", d: dotFill, className }];
  const ring = (color: LineColor): PresenceMark => ["path", { "data-slot": "avatar-presence-shape", "data-ouro-presence-shape": "", d: dotRing, ...line, strokeWidth: 2, ...color }];
  const mark = (d: string, color: LineColor): PresenceMark => ["path", { "data-slot": "avatar-presence-mark", d, ...line, ...color }];
  const bar = (className: string): PresenceMark => ["rect", { "data-slot": "avatar-presence-mark", ...barMark, className }];
  switch (state) {
    case "available":
      return [dot(available), mark(checkMark, availableInk)];
    case "busy":
      return [dot(busy)];
    case "away":
      return [dot(away), mark("M8 4.5v3.75l2.5 1.5", awayInk)];
    case "do-not-disturb":
      return [dot(busy), bar(busyInk)];
    case "offline":
      return [ring(offline), mark("m5.75 5.75 4.5 4.5m0-4.5-4.5 4.5", offline)];
    case "out-of-office":
      return [ring(outOfOffice), mark("M11 8H5.25M7.5 5.5 5 8l2.5 2.5", outOfOffice)];
    case "available-out-of-office":
      return [ring(availableLine), mark(checkMark, availableLine)];
    case "busy-out-of-office":
      return [ring(busyLine)];
    case "do-not-disturb-out-of-office":
      return [ring(busyLine), bar(busy)];
  }
}

/**
 * A presence in words, for when an app leaves out its label: "do not disturb, out of office".
 *
 * @internal
 */
function presenceWords(presence: string): string {
  return presence.replace("-out-of-office", ", out of office").replaceAll("-", " ");
}

/** React's names for the attributes above, as SVG writes them. */
const svgNames: Readonly<Record<string, string>> = { className: "class", strokeWidth: "stroke-width", strokeLinecap: "stroke-linecap", strokeLinejoin: "stroke-linejoin" };

/**
 * A presence dot's SVG as a string, the drawing `Avatar` shows at that size, for a page or list that draws
 * its people before React loads. `"unknown"` gives an empty string, whose dot Avatar leaves out. The SVG is hidden
 * from screen readers and fills its box, so say the presence in words beside it and give the box its size.
 *
 * @example
 * dot.innerHTML = avatarPresenceGlyph("available-out-of-office", "sm");
 */
// Stryker disable next-line StringLiteral: only "xs" and "sm" draw a bolder mark, so any other default draws the same.
function avatarPresenceGlyph(presence: AvatarPresence, size: AvatarSize = "md"): string {
  if (presence === "unknown") return "";
  const marks = presenceMarks(presence, plainSizes.includes(size)).map(
    ([tag, attributes]) => `<${tag} ${Object.entries(attributes).map(([name, value]) => `${svgNames[name] ?? name}="${value}"`).join(" ")}></${tag}>`,
  );
  return `<svg data-slot="avatar-presence-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false" class="block size-full">${marks.join("")}</svg>`;
}
