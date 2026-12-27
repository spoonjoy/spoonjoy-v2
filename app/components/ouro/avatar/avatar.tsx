"use client";

import { Children, createContext, isValidElement, useContext, useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { CSSProperties, HTMLAttributes, JSX, ReactNode, Ref } from "react";
import { sizeFor } from "~/lib/ouro/appearance-hints";
import { useAppearanceClassNameCheck } from "~/lib/ouro/class-name-check";
import { cn } from "~/lib/ouro/cn";
import { firstCharacter } from "~/lib/ouro/first-character";
import { forgetPicture, isPictureKnown, rememberPicture } from "~/lib/ouro/avatar-pictures";
import { useDevWarnings } from "~/lib/ouro/use-dev-messages";
import { Skeleton } from "~/components/ouro/skeleton/skeleton";
import { groupChatWith } from "~/components/ouro/avatar/avatar-styles";

/**
 * Avatar sizes: 24, 32, 40, 48, 64, 72 and 112px.
 *
 * @claim "Avatar sizes: 24, 32, 40, 48" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar > comes in sizes that grow in order, as circles)
 * @claim "Avatar sizes: 24, 32, 40, 48" registry/ouro/components/ouro/avatar/avatar.tsx verify:fileLine(registry/ouro/components/ouro/avatar/avatar.tsx, /"3xl": "size-ouro-28/)
 */
export type AvatarSize = "xs" | "sm" | "md" | "lg" | "xl" | "2xl" | "3xl";

/**
 * A person's presence, drawn as a dot with its own shape: a check (available), a solid
 * dot (busy), a bar (do not disturb), a clock (away), a ring with a cross (offline) and a
 * ring with an arrow (out of office), so it never relies on color alone. `"unknown"` is a face whose
 * presence has not loaded: its dot is in the tree, not drawn, and the avatar is not cut away.
 * @claim "A person's presence, drawn as a dot" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar presence > draws each state in its own shape and tone)
 */
export type AvatarPresence = "available" | "busy" | "away" | "do-not-disturb" | "offline" | "out-of-office" | "unknown";

/**
 * Avatar's shapes: a squircle for a person, a squircle with a second edge behind it for a team,
 * a channel, an app or a bot, and a less-rounded app tile for an AI agent, never with human presence.
 * @claim "never with human presence" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar shapes and icons > does not give an agent a human presence indicator, and names the fix)
 */
export type AvatarShape = "circle" | "square" | "agent";

/**
 * Whether an agent acted, and how: `"as-person"` for an agent working as the person (their own identity is the one
 * shown), `"own"` for an agent with an identity of its own.
 */
export type AvatarAgent = "as-person" | "own";

/** Where the initials' colors come from: a hue picked from the name, the theme's primary, or the neutral surface. */
export type AvatarColor = "colorful" | "brand" | "neutral";

/** One member of a group chat, as Avatar's `members` takes them. */
export interface AvatarMember {
  /** The member's name: their initial comes from it, and screen readers hear it in the group's name. */
  name: string;
  /** The member's picture. Until it loads, and if it fails, their initial shows in their hue. */
  src?: string | undefined;
  /** What their hue is picked from, when it should not be `name`, as Avatar's `idForColor`. */
  idForColor?: string | undefined;
  /** The letters to take their initial from, when it should not come from `name`. */
  initials?: string | undefined;
  /**
   * A decorative icon to show instead of the member's initials, as Avatar's `icon` does.
   * A one-to-one chat shows it until the member's picture loads; multi-member slices ignore it.
   * @claim "A decorative icon to show instead of the member's initials" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar group chats > uses a one-to-one member's icon and color, retaining the group name)
   * @claim "A one-to-one chat shows it until the member's picture loads" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar group chats > uses a one-to-one member's picture before its icon)
   * @claim "multi-member slices ignore it" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar group chats > ignores member icons and colors in group slices)
   */
  icon?: ReactNode | undefined;
  /**
   * The member's color mode. In a one-to-one chat it overrides Avatar's `color`; multi-member
   * slices ignore it. The colorful mode picks from `idForColor` or their name.
   * @claim "In a one-to-one chat it overrides Avatar's `color`" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar group chats > uses a one-to-one member's icon and color, retaining the group name)
   * @claim "multi-member slices ignore it" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar group chats > ignores member icons and colors in group slices)
   * @claim "The colorful mode picks from `idForColor` or their name" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar group chats > picks a one-to-one member's colorful hue from idForColor)
   */
  color?: AvatarColor | (string & { 'Use "colorful", "brand" or "neutral"': never }) | undefined;
}

/** The props Avatar adds to the `<span>` attributes it passes through. */
export interface AvatarOwnProps {
  /**
   * The person's or thing's name. Screen readers hear it, and the initials come from it
   * (the first letters of the first and last words) until the image loads, or when it
   * fails. Required, so no avatar is silent. Pass `null` while the name is still loading: the
   * avatar keeps its size and shape and shimmers as a Skeleton, and screen readers hear
   * `nameLoadingLabel`. The avatar draws an `icon` or `initials` it was given instead of shimmering.
   * @claim "Required, so no avatar is silent" registry/ouro/components/ouro/avatar/avatar.test-d.ts verify:fileLine(registry/ouro/components/ouro/avatar/avatar.test-d.ts, /expectTypeOf<\{\ssrc:\s"\/ana\.jpg"\s\}>\(\)\.not\.toExtend<AvatarProps>/)
   * @claim "Pass `null` while the name is" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar > shimmers in its own size and shape while the name loads, and says so)
   * @claim "The avatar draws an `icon` or `initials` it was given" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar > draws the icon or initials it was given while the name loads, in every shape)
   */
  name: string | null;
  /**
   * Marks that an agent acted, with a small sparkle on the upper end corner, and says which kind after the name
   * ("Ana Lind, agent acting as the person"): `"as-person"` and `"own"` draw different marks, so the kind is not told by
   * color alone. Use `shape="agent"` instead when the avatar is the agent itself.
   * @example <Avatar name="Ana Lind" agent="as-person" />
   */
  agent?: AvatarAgent | (string & { 'Use "as-person" or "own"; autopilot is "as-person", bot is "own"': never }) | undefined;
  /** What screen readers hear while `name` is `null`, for other languages. @default "Name loading" */
  nameLoadingLabel?: string | undefined;
  /** The image URL. Until it loads, and if it fails, the initials show. */
  src?: string | undefined;
  /**
   * What screen readers hear, when it should differ from `name`. Pass `alt=""` when the
   * name is already written next to the avatar, so it isn't read twice.
   */
  alt?: string | undefined;
  /**
   * The letters to show instead of the ones taken from `name`, such as "AnL". Like the initials
   * taken from `name`, they are drawn (CSS generated content), not written as text.
   */
  initials?: string | undefined;
  /**
   * An icon to show in place of the initials, such as a calendar for a meeting or a note for
   * notes to self. It is decorative: the avatar's label stays `name`.
   */
  icon?: ReactNode | undefined;
  /**
   * `"circle"` for a person (a squircle), `"square"` for a team, a channel, an app or a bot (a
   * squircle with a second edge peeking out behind it, and no presence dot), `"agent"` for an AI
   * agent (a less-rounded tile, white in light mode, with the glyph in its own color and no
   * presence indicator). The initials, icon or picture fill the shape, centered. @default "circle"
   * @claim "no presence dot" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar shapes and icons > shows no presence on a square, and names the fix)
   * @claim "no presence indicator" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar shapes and icons > does not give an agent a human presence indicator, and names the fix)
   */
  shape?: AvatarShape | (string & { 'Use "circle", "square" or "agent"; rounded is "square", hexagon is "agent", a group chat is members': never }) | undefined;
  /**
   * A group chat's members, which draw the avatar as the group: the person's squircle cut into
   * slices, one per member shown, with a gap between them that lets what lies behind show
   * through. Below 40px it shows the first two, side by side; from 40px up, the first three (one
   * half and two quarters). Each slice is the member's picture, or their initial in their own
   * hue. One member fills the whole avatar. A group draws no presence dot and takes no `shape`:
   * a person is the circle, a group chat `members`, and a team, a channel, an app or a bot
   * `shape="square"`.
   *
   * Screen readers hear the group's name and who is in it: "The whole crew, group chat with
   * Captain Nemo, Professor Aronnax and 2 others" (`membersLabel` for other languages). Pass
   * `src` for a picture the group set for itself, which shows in place of the slices once it
   * loads. When there is one member, their optional icon stands in for their initial and their
   * optional color sets its hue; multi-member slices ignore both.
   * @claim "Below 40px it shows the first two" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar group chats > cuts the avatar into two slices below 40px and three from 40px, at every size)
   * @claim "with a gap between them that lets" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar group chats > leaves a gap between the slices that shows what lies behind)
   * @claim "Each slice is the member's picture" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar group chats > shows each member's picture, or their initial in their own hue until it loads)
   * @claim "One member fills the whole avatar" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar group chats > fills the whole avatar with one member)
   * @claim "their optional icon stands in for their initial" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar group chats > uses a one-to-one member's icon and color, retaining the group name)
   * @claim "optional color sets its hue" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar group chats > uses a one-to-one member's icon and color, retaining the group name)
   * @claim "multi-member slices ignore both" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar group chats > ignores member icons and colors in group slices)
   * @claim "A group draws no presence dot" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar group chats > draws no presence and takes no shape, and names the fix)
   * @claim "Screen readers hear the group's name" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar group chats > says the group's name and who is in it)
   * @claim "which shows in place of the slices" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar group chats > shows the group's own picture in place of the slices once it loads)
   */
  members?: readonly AvatarMember[] | undefined;
  /**
   * The words screen readers hear after a group's name, for other languages, from its members'
   * names. @default "group chat with" the first two names, then the rest's count ("and 2 others")
   * @claim "the first two names, then the rest's count" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar group chats > says the group's name and who is in it)
   */
  membersLabel?: ((names: readonly string[]) => string) | undefined;
  /**
   * How the initials are colored. `"colorful"` picks one of eight hues from `idForColor`
   * (else `name`), so the same person always gets the same one, and the initials keep at
   * least 4.5:1 against it in light and dark. `"brand"` tints with the theme's primary;
   * `"neutral"` is the plain secondary surface. The hues are the theme tokens `--avatar-1`
   * to `--avatar-8` (`ouro-base`). @default "colorful"
   * @claim "picks one of eight hues from" registry/ouro/theme/ouro-base.css verify:fileLine(registry/ouro/theme/ouro-base.css, /--avatar-8:/)
   * @claim "picks one of eight hues from" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar colors > picks the same hue for the same name, and spreads names across the hues)
   * @claim "picks one of eight hues from" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar colors > keeps the initials at least 4.5:1 on every hue and on brand (%s))
   */
  color?: AvatarColor | (string & { 'Use "colorful", "brand" or "neutral"': never }) | undefined;
  /**
   * What `color="colorful"` picks the hue from, when it should not be `name`: a stable id,
   * so people who share a name can differ and a rename keeps the color.
   * @claim "so people who share a name" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar colors > picks the hue from idForColor when given, so one name can take two colors)
   */
  idForColor?: string | undefined;
  /**
   * 24, 32, 40, 48, 64, 72 or 112px (`2xl` and `3xl` for profile pages); the initials and
   * the presence dot grow with it. Inside an `AvatarGroup`, the group's size applies.
   * @default "md"
   * @claim "24, 32, 40, 48, 64, 72" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar > shows initials from the name, and the name to screen readers)
   * @claim "the presence dot grow with it" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar presence > sits on the lower end corner at every size, with the avatar cut away round it)
   * @claim "24, 32, 40, 48, 64, 72" registry/ouro/components/ouro/avatar/avatar.tsx verify:fileLine(registry/ouro/components/ouro/avatar/avatar.tsx, /"3xl": "size-ouro-28/)
   */
  size?: AvatarSize | (string & { 'Use "xs", "sm", "md", "lg", "xl", "2xl" or "3xl"': never }) | undefined;
  /** Layout only: margins, grid placement (`ms-2`). Appearance classes warn in development; use `size`. */
  className?: string | undefined;
  ref?: Ref<HTMLSpanElement> | undefined;

  /** Not a prop. The initials come from `name`, or pass `initials`: `<Avatar name="Ana Lind" initials="AL" />`. */
  children?: { 'Use <Avatar name="Ana Lind" initials="AL" />': never };
  /** Not a prop. The initials come from `name`, or pass `initials`: `<Avatar name="Ana Lind" initials="AL" />`. */
  fallback?: { 'Use <Avatar name="Ana Lind" initials="AL" />': never };
  /** Not a prop. A group chat's people are `members`: `<Avatar name="Crew" members={[{ name: "Ana Lind", src }]} />`. */
  participants?: { 'Use members={[{ name, src }]}': never };
  /** Not a prop. A group chat's people are `members`: `<Avatar name="Crew" members={[{ name: "Ana Lind", src }]} />`. */
  people?: { 'Use members={[{ name, src }]}': never };
  /** Not a prop. A group chat's people are `members`: `<Avatar name="Crew" members={[{ name: "Ana Lind", src }]} />`. */
  users?: { 'Use members={[{ name, src }]}': never };
}

/** An Avatar with a presence dot and the words it says. */
export interface AvatarPresenceProps {
  /**
   * The person's presence, as a dot on the lower end corner. Each state has its own shape
   * and a named tone (available: success; busy and do not disturb: destructive; away:
   * warning; offline: muted; out of office: primary). The avatar is cut away in a
   * squircle round the dot (a bite), so whatever lies behind the avatar, a photo or a gradient
   * too, shows through the gap. The dot lies over the corner and takes no room, so
   * the initials, icon or picture stay in the middle with or without it, and the dot stays
   * below the letters at every size. `"unknown"` keeps the dot in the tree but draws neither it
   * nor the bite, for a face whose presence has not loaded yet. Each state's color is also its
   * own `--ouro-presence-<state>` custom property (and `-foreground` for the mark on a filled
   * dot), read before the named tone above, so a Teams-themed app can draw Away as amber without
   * changing every other use of the warning tone: `:root { --ouro-presence-away: #c19c00; }`.
   * @claim "The dot lies over the corner" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar presence > keeps the initials in the middle with or without a dot, and the dot off them (%s))
   * @claim "The dot lies over the corner" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar presence > keeps an icon and a picture in the middle with a dot, as without one)
   * @claim "Each state has its own shape" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar presence > draws each state in its own shape and tone)
   * @claim "own `--ouro-presence-<state>` custom property" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar presence > reads --ouro-presence-<state> before the named tone, so an app can re-point one state alone)
   */
  presence: AvatarPresence | (string & { 'dnd is "do-not-disturb"; ooo is "out-of-office"': never });
  /**
   * What the dot says, such as "Busy" or "In a meeting": screen readers hear it after the
   * name ("Ana Lind, Busy"). Required with `presence`, so no dot is silent.
   * @claim "Required with `presence`, so no dot" registry/ouro/components/ouro/avatar/avatar.test-d.ts verify:fileLine(registry/ouro/components/ouro/avatar/avatar.test-d.ts, /presence:\s"busy"\s\}>\(\)\.not\.toExtend<AvatarProps>/)
   */
  presenceLabel: string;
}

/** An Avatar without a presence dot. */
export interface AvatarNoPresenceProps {
  /** Leave it out for no dot; pass it with `presenceLabel` to show one. */
  presence?: undefined;
  /** Read only with `presence`. */
  presenceLabel?: string | undefined;
}

/**
 * Props for {@link Avatar}: its own props, `presence` with `presenceLabel` or neither, and
 * the `<span>` attributes it passes through.
 */
export type AvatarProps = Omit<HTMLAttributes<HTMLSpanElement>, keyof AvatarOwnProps | "presence" | "presenceLabel" | "role"> &
  AvatarOwnProps &
  (AvatarPresenceProps | AvatarNoPresenceProps);

/** The props AvatarGroup adds to the `<div>` attributes it passes through. */
export interface AvatarGroupOwnProps {
  /** What the group is, for screen readers: "Cooks on this recipe". Required, so the group has a name. */
  label: string;
  /** The `Avatar`s, in order. */
  children: ReactNode;
  /** Shows at most this many avatars, then a "+N" count for the rest. @default unlimited */
  max?: number | undefined;
  /**
   * How many there are in all, when you pass only the first few avatars (a recipe with
   * 120 cooks). The "+N" count is `total` minus the avatars shown.
   * @claim "How many there are in all" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::AvatarGroup > counts from total when more people exist than avatars passed)
   */
  total?: number | undefined;
  /** What screen readers hear for the "+N" count, for other languages. @default (count) => `${count} more` */
  moreLabel?: ((count: number) => string) | undefined;
  /**
   * The size of every avatar in the group, and of the count. @default "md"
   *
   * @claim "The size of every avatar in" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::AvatarGroup > passes its size to every avatar and the count)
   */
  size?: AvatarSize | (string & { 'Use "xs", "sm", "md", "lg", "xl", "2xl" or "3xl"': never }) | undefined;
  /** Layout only: margins, grid placement (`mt-4`). Appearance classes warn in development. */
  className?: string | undefined;
  ref?: Ref<HTMLDivElement> | undefined;
}

/** Props for {@link AvatarGroup}: its own props and the `<div>` attributes it passes through. */
export type AvatarGroupProps = Omit<HTMLAttributes<HTMLDivElement>, keyof AvatarGroupOwnProps | "role"> & AvatarGroupOwnProps;

// Each size sets the box and the initials' type size together. The box reads the fixed-size tokens, so a
// density that changes --spacing leaves the avatar its size.
const sizes = {
  xs: "size-ouro-6 text-[0.625rem]",
  sm: "size-ouro-8 text-xs",
  md: "size-ouro-10 text-sm",
  lg: "size-ouro-12 text-base",
  xl: "size-ouro-16 text-xl",
  "2xl": "size-ouro-18 text-2xl",
  "3xl": "size-ouro-28 text-4xl",
} as const;

// The width of a team's second edge and of the hole between a group's slices, by size: only a square or a group
// draws them, so no other avatar carries the class.
const edges = {
  xs: "[--ouro-edge:0.105rem]",
  sm: "[--ouro-edge:0.14rem]",
  md: "[--ouro-edge:0.175rem]",
  lg: "[--ouro-edge:0.21rem]",
  xl: "[--ouro-edge:0.28rem]",
  "2xl": "[--ouro-edge:0.315rem]",
  "3xl": "[--ouro-edge:0.49rem]",
} as const;

// How far each avatar after the first slides under the one before, by the group's size: 4px for 24 to 47px,
// 8px for 48 to 95px and 12px from 96px, the common design-system scale. A share of the avatar's fixed size, so
// --spacing leaves the overlap where it is.
const overlaps = {
  xs: "*:not-first:-ms-ouro-1",
  sm: "*:not-first:-ms-ouro-1",
  md: "*:not-first:-ms-ouro-1",
  lg: "*:not-first:-ms-ouro-2",
  xl: "*:not-first:-ms-ouro-2",
  "2xl": "*:not-first:-ms-ouro-2",
  "3xl": "*:not-first:-ms-ouro-3",
} as const;

const sizeNames = Object.keys(sizes).map((name) => `"${name}"`).join(", ");

// A team's second edge peeks out behind it, up and to the end, cut off by a gap in the
// surface's color. An agent's tile is white in light mode and a slightly lighter surface in
// dark, with a hairline over its art.
const squareEdgeClass =
  "[--ouro-edge-color:color-mix(in_oklab,var(--foreground)_20%,transparent)] dark:[--ouro-edge-color:color-mix(in_oklab,var(--foreground)_30%,transparent)] shadow-[0_0_0_1.4px_var(--ouro-avatar-ring,var(--background)),var(--ouro-edge-x,var(--ouro-edge))_calc(var(--ouro-edge)*-1)_0_0_var(--ouro-edge-color)] rtl:[--ouro-edge-x:calc(var(--ouro-edge)*-1)]";
const agentTileClass =
  "bg-white dark:bg-[color-mix(in_oklab,white_14%,var(--background))] after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:border after:border-black/7 after:content-[''] dark:after:border-white/12 forced-colors:after:border-[CanvasText]";

// The presence dot: its whole size, the ring (padding in the surface's color) and where its
// center falls, near the circle's edge at the lower end corner.
const presenceBoxes = {
  xs: "size-[8px] -end-[2.1px]",
  sm: "size-[9px] -end-[2px]",
  md: "size-[11px] -end-[2.3px]",
  lg: "size-[13px] -end-[2.7px]",
  xl: "size-[18px] -end-[3.9px]",
  "2xl": "size-[20px] -end-[4.3px]",
  "3xl": "size-[31px] -end-[6.6px]",
} as const;
const presenceBottoms = {
  xs: "-bottom-[2.1px]",
  sm: "-bottom-[2px]",
  md: "-bottom-[2.3px]",
  lg: "-bottom-[2.7px]",
  xl: "-bottom-[3.9px]",
  "2xl": "-bottom-[4.3px]",
  "3xl": "-bottom-[6.6px]",
} as const;

// Where the dot's center falls (--ouro-bite-c, from the lower end corner) and the radius of
// its ring (--ouro-bite-r): the avatar's surface is cut away there, so what lies behind the
// avatar shows through the gap, as a ring in the surface's color could not. ouro-base cuts it from
// the surface's clip path, only while a dot is drawn (data-ouro-bite). They are written inline, not as
// a utility class per size, so the stylesheet does not carry fourteen rules for them.
const biteSizes = {
  xs: ["1.9px", "5.5px"],
  sm: ["2.5px", "6.1px"],
  md: ["3.2px", "7.5px"],
  lg: ["3.8px", "8.9px"],
  xl: ["5.1px", "12.2px"],
  "2xl": ["5.7px", "13.6px"],
  "3xl": ["8.9px", "21.1px"],
} as const;
// Below 40px the dot's marks are drawn bolder, so they still read on an 8 or 9px dot.
const plainSizes: readonly AvatarSize[] = ["xs", "sm"];

// Each hue tints the surface and colors the initials: ouro-base mixes each hue toward the theme's
// background (--ouro-avatar-tint-*) and foreground (--ouro-avatar-ink-*) once, on the root and on .dark,
// so the pair keeps at least 4.5:1 in light and dark and no avatar evaluates a color-mix() of its own.
// A tint is its surface class and its ink.
type Tint = readonly [fill: string, ink: string];
const hues: readonly Tint[] = [
  ["bg-(--ouro-avatar-tint-1)", "text-(--ouro-avatar-ink-1)"],
  ["bg-(--ouro-avatar-tint-2)", "text-(--ouro-avatar-ink-2)"],
  ["bg-(--ouro-avatar-tint-3)", "text-(--ouro-avatar-ink-3)"],
  ["bg-(--ouro-avatar-tint-4)", "text-(--ouro-avatar-ink-4)"],
  ["bg-(--ouro-avatar-tint-5)", "text-(--ouro-avatar-ink-5)"],
  ["bg-(--ouro-avatar-tint-6)", "text-(--ouro-avatar-ink-6)"],
  ["bg-(--ouro-avatar-tint-7)", "text-(--ouro-avatar-ink-7)"],
  ["bg-(--ouro-avatar-tint-8)", "text-(--ouro-avatar-ink-8)"],
] as const;
const brand: Tint = ["bg-(--ouro-avatar-tint-brand)", "text-(--ouro-avatar-ink-brand)"];
const neutral: Tint = ["bg-secondary", "text-secondary-foreground"];

const shapes = ["circle", "square", "agent"] as const;
const agentKinds = ["as-person", "own"] as const;
const agentWords = { "as-person": "agent acting as the person", own: "agent with its own identity" } as const;

const colors = ["colorful", "brand", "neutral"] as const;
const presences = ["available", "busy", "away", "do-not-disturb", "offline", "out-of-office", "unknown"] as const;

/** The group's size, which its avatars take. */
const GroupSize = createContext<AvatarSize | undefined>(undefined);

// Stryker disable next-line ArrowFunction: React only calls the cleanup, so one that returns undefined behaves the same.
const subscribeNever = () => () => {};

/**
 * The picture's status: `idle` without one, `loading` while the browser fetches it, then `loaded`
 * or `error`. The picture is drawn once it has loaded, so the initials show until then and after a
 * failure. A picture the browser has already shows on the first paint, and so does one the app marked
 * ready with `markPicturesReady`.
 */
function useImageStatus(src: string | undefined): { status: "idle" | "loading" | "loaded" | "error"; onError: () => void } {
  // In server HTML and while it hydrates, no picture is ready: the initials, as the server drew them.
  const ready = useSyncExternalStore(
    subscribeNever,
    () => isPictureKnown(src as string),
    // Stryker disable next-line ArrowFunction: undefined reads as false where ready is read.
    () => false,
  );
  // Once this mounted Avatar has observed `src` ready, keep it loaded even if eviction or trimming drops `src`.
  const [held, setHeld] = useState<string | undefined>(undefined);
  const readySrc = src !== held ? (src && ready ? src : undefined) : held;
  if (readySrc !== held) setHeld(readySrc);
  // The status of the picture last asked for: an avatar with no picture never sets state, so it never draws twice.
  const [fetched, setFetched] = useState<{ src: string; status: "loading" | "loaded" | "error" } | null>(null);
  const failed = fetched?.src === src && fetched?.status === "error";
  const settledReady = !failed && (ready || (!!src && readySrc === src));
  const onError = () => {
    forgetPicture(src as string);
    setFetched({ src: src as string, status: "error" });
  };
  useLayoutEffect(() => {
    if (!src || settledReady || failed) return;
    let current = true;
    let shown: "loading" | "loaded" | "error" | undefined;
    // A status the avatar already shows sets no state, so a cached picture's late load event draws nothing again.
    const settle = (status: "loading" | "loaded" | "error") => {
      if (!current || status === shown) return;
      shown = status;
      setFetched({ src, status });
    };
    const image = new window.Image();
    image.onload = () => {
      // A picture with no width is one the browser cannot draw, so the initials stay.
      if (image.naturalWidth > 0) {
        rememberPicture(src, image);
        settle("loaded");
      } else settle("error");
    };
    image.onerror = () => settle("error");
    image.src = src;
    // Before paint, so a picture already in the browser's cache is there on the avatar's first frame.
    // An image is complete as its address is set only when the browser holds that picture ready; a failed one is complete too, with no width.
    settle(image.complete && image.naturalWidth > 0 ? "loaded" : "loading");
    return () => {
      current = false;
    };
  }, [src, settledReady, failed]);
  if (src === undefined) return { status: "idle", onError };
  if (!src || failed) return { status: "error", onError };
  if (settledReady) return { status: "loaded", onError };
  if (fetched?.src === src) return { status: fetched.status, onError };
  return { status: "idle", onError };
}

// An agent with no icon or picture shows this neutral agent shape (a hexagon within a hexagon) in its hue, not an initial.
// Never a sparkle: that says "AI" for every product alike. An app that has its agent's own mark passes it as `icon`.
const AGENT_GLYPH: ReactNode = (
  <svg viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden="true" data-ouro-avatar-glyph="">
    <path d="M12 2.5l8.2 4.75v9.5L12 21.5l-8.2-4.75v-9.5zM12 5l-6 3.5v7L12 19l6-3.5v-7zM12 9.2l2.4 1.4v2.8L12 14.8l-2.4-1.4v-2.8z" />
  </svg>
);

function agentCornerGlyph(own: boolean): JSX.Element {
  return (
    <svg data-slot="avatar-agent-glyph" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false" width="70%" height="70%">
      <path d="M12 2l2.4 6.6L21 11l-6.6 2.4L12 20l-2.4-6.6L3 11l6.6-2.4z" />
      {own && <path d="M19 16l.9 2.1L22 19l-2.1.9L19 22l-.9-2.1L16 19l2.1-.9z" />}
    </svg>
  );
}

// The corner mark's two drawings, built once: an own agent adds a second, smaller sparkle.
const AGENT_CORNER_GLYPHS = [agentCornerGlyph(false), agentCornerGlyph(true)] as const;

function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = (word: string | undefined) => firstCharacter(word ?? "").toUpperCase();
  return first(words[0]) + (words.length > 1 ? first(words.at(-1)) : "");
}

/**
 * One member's slice of a group's avatar: their picture once it loads, else their initial (one
 * letter, which a slice has room for) in their hue. A quarter's letter is smaller than a half's.
 */
function GroupSlice({ member, tint, quarter, singleMember }: { member: AvatarMember; tint: Tint | undefined; quarter: boolean; singleMember: boolean }): JSX.Element {
  const { status: image, onError } = useImageStatus(member.src);
  const loaded = image === "loaded";
  const icon = singleMember && member.icon !== null ? member.icon : undefined;
  const iconShown = !loaded && icon !== undefined;
  const memberColor = singleMember && member.color !== undefined ? oneOf(colors, member.color) ?? "colorful" : undefined;
  const memberTint =
    memberColor === "neutral"
      ? neutral
      : memberColor === "brand"
        ? brand
        : memberColor === "colorful"
          ? hueOf(member.idForColor ?? member.name)
          : undefined;
  const [fill, ink] = memberTint ?? tint ?? hueOf(member.idForColor ?? member.name);
  return (
    <span
      data-ouro-avatar-slice=""
      data-ouro-allow="near-miss"
      data-ouro-allow-why="The slices are one avatar cut apart by a hairline hole, so they sit closer than a gap by design."
      data-image={image}
      // Its initial is drawn from this element's own attribute, so an unloaded slice is one element, not two.
      data-ouro-avatar-initials={loaded || iconShown ? undefined : firstCharacter(member.initials ?? initialsOf(member.name)) || undefined}
      className={cn(
        "relative flex min-h-0 min-w-0 items-center justify-center overflow-hidden",
        fill,
        ink,
        quarter ? "text-[0.75em]" : "row-span-2",
        iconShown && "*:size-[55%]",
        // Forced colours paint every fill as the page, so each slice keeps an edge of its own (in CanvasText, as forced colours draw every border).
        "forced-colors:border",
        !loaded && !iconShown && "before:block before:whitespace-nowrap before:content-[attr(data-ouro-avatar-initials)] before:[text-box:trim-both_cap_alphabetic]",
      )}
    >
      {loaded ? <img src={member.src} alt="" onError={onError} className="size-full object-cover" /> : iconShown ? icon : null}
    </span>
  );
}

/**
 * One of the hues for a key, the same on the server and in the browser: an FNV hash, mixed by
 * MurmurHash3's finalizer and scaled from its top bits. Without the mix, keys that differ only
 * in their last character (sequential ids) barely move the top bits, and all take one hue.
 * @claim "an FNV hash, mixed by MurmurHash3's" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar colors > maps each name to its hue, the same in every browser and on the server)
 * @claim "Without the mix, keys that differ" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar colors > spreads ids that differ only in their last character across the hues)
 */
function hueOf(key: string): Tint {
  let hash = 0x811c9dc5;
  for (const char of key.trim().toLowerCase()) {
    hash ^= char.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hues[Math.floor(((hash >>> 0) / 2 ** 32) * hues.length)]!;
}

function checkSize(size: unknown): AvatarSize | undefined {
  return typeof size === "string" && Object.hasOwn(sizes, size) ? (size as AvatarSize) : undefined;
}

function oneOf<T extends string>(values: readonly T[], value: unknown): T | undefined {
  return (values as readonly unknown[]).includes(value) ? (value as T) : undefined;
}

/** The dev message for a size that is not one of Ouro UI's. */
function sizeWarning(component: string, size: unknown): readonly [string, string] {
  const written = typeof size === "string" ? `size="${size}"` : `size={${String(size)}}`;
  const fix = typeof size === "string" ? (sizeFor(`text-${size}`, ["xs", "sm", "md", "lg", "xl", "2xl", "3xl"]) ?? "md") : "md";
  return [`${written} is not a size; use ${sizeNames}`, `<${component} size="${fix}">`];
}

function avatarHint(token: string): string {
  if (token.startsWith("rounded")) return 'shape="square"';
  const size = sizeFor(token, ["xs", "sm", "md", "lg", "xl", "2xl", "3xl"]);
  if (size) return `size="${size}"`;
  return `remove "${token}"; Avatar colors its initials from the name, or pass color="neutral"`;
}

// Each state's dot reads its own --ouro-presence-* custom property before the general tone it
// shipped with, so an app (a Teams-themed one, drawing Away as amber rather than Ouro's warning
// orange) can re-point one state's color without changing every other use of that tone. Unset,
// every dot draws exactly as it did before these existed.
const available = "fill-(--ouro-presence-available,var(--success))";
const availableInk = "stroke-(--ouro-presence-available-foreground,var(--success-foreground))";
const busy = "fill-(--ouro-presence-busy,var(--destructive))";
const busyInk = "fill-(--ouro-presence-busy-foreground,var(--destructive-foreground))";
const away = "fill-(--ouro-presence-away,var(--warning))";
const awayInk = "stroke-(--ouro-presence-away-foreground,var(--warning-foreground))";
const offline = "stroke-(--ouro-presence-offline,var(--muted-foreground))";
const outOfOffice = "stroke-(--ouro-presence-out-of-office,var(--primary))";

// The dot's outline is the avatar's own squircle (corner-shape: superellipse(2), |x|^4 + |y|^4 = r^4 on this 16-unit viewBox),
// drawn as four cubic Bézier quarters (0.9185r handles, within 0.03px of the exact curve at 11px) so every engine shows the same shape
// and Linux WebKit's non-composited and composited rasterizers agree: a 48-vertex straight-line polygon switched rasterizers across layers (#6160).
// r is 8 for the filled dot and 7 for the ring's centerline.
const dotFill = "M16 8C16 15.35 15.35 16 8 16C0.65 16 0 15.35 0 8C0 0.65 0.65 0 8 0C15.35 0 16 0.65 16 8Z";
const dotRing = "M15 8C15 14.43 14.43 15 8 15C1.57 15 1 14.43 1 8C1 1.57 1.57 1 8 1C14.43 1 15 1.57 15 8Z";

/** The presence dot's glyph: a shape per state, so color is not the only cue. */
function presenceGlyph(presence: AvatarPresence, plain: boolean): JSX.Element {
  // Every state draws its mark at every size, not just from 40px up (ourostack/ouro-ui#3805 for
  // available and away): a bare ring at 8 or 9px reads as an empty checkbox. At the 8 and 9px dot sizes, the mark's own stroke widens from 1.75 to 2.5 of this
  // 16-unit viewBox's units so it still anti-aliases to a crisp, bold edge rather than fading, as
  // measured on the actual 8px and 9px dots; 40px and up, where the thinner weight already reads
  // clearly, keeps the original weight so its baseline stays unchanged. Do not disturb's bar is a
  // filled rect rather than a stroke for the same reason, at every size, as it always was.
  const line = { fill: "none", strokeWidth: plain ? 2.5 : 1.75, strokeLinecap: "round", strokeLinejoin: "round" } as const;
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false" className="block size-full">
      {presence === "available" && (
        <>
          <path data-ouro-presence-shape="" d={dotFill} className={available} />
          <path d="M4.75 8.25 7 10.5l4.25-4.5" {...line} className={availableInk} />
        </>
      )}
      {presence === "busy" && <path data-ouro-presence-shape="" d={dotFill} className={busy} />}
      {presence === "do-not-disturb" && (
        <>
          <path data-ouro-presence-shape="" d={dotFill} className={busy} />
          <rect x="5" y="7" width="6" height="2" rx="1" className={busyInk} />
        </>
      )}
      {presence === "away" && (
        <>
          <path data-ouro-presence-shape="" d={dotFill} className={away} />
          <path d="M8 4.5v3.75l2.5 1.5" {...line} className={awayInk} />
        </>
      )}
      {presence === "offline" && (
        <>
          <path data-ouro-presence-shape="" d={dotRing} {...line} strokeWidth={2} className={offline} />
          <path d="m5.75 5.75 4.5 4.5m0-4.5-4.5 4.5" {...line} className={offline} />
        </>
      )}
      {presence === "out-of-office" && (
        <>
          <path data-ouro-presence-shape="" d={dotRing} {...line} strokeWidth={2} className={outOfOffice} />
          <path d="M11 8H5.25M7.5 5.5 5 8l2.5 2.5" {...line} className={outOfOffice} />
        </>
      )}
    </svg>
  );
}

const glyphStates = ["available", "busy", "do-not-disturb", "away", "offline", "out-of-office"] as const;
// Drawn once, so mounting or updating an Avatar allocates neither a glyph component nor its SVG tree.
const PRESENCE_GLYPHS = Object.fromEntries(
  glyphStates.map((state) => [state, [presenceGlyph(state, false), presenceGlyph(state, true)] as const]),
) as Record<(typeof glyphStates)[number], readonly [JSX.Element, JSX.Element]>;

// Stryker disable next-line ArrayDeclaration: the slices are read only for a group, so what a non-group holds here is never drawn.
const NO_SLICES: readonly never[] = [];

/**
 * A person's picture, or their initials until it loads or when it fails, in a color picked
 * from the name. `name` is required: screen readers hear it, and the initials come from it.
 * `presence` adds a status dot that says what it shows (`presenceLabel`),
 * `shape="square"` marks a team, a channel, an app or a bot, and `shape="agent"` an AI
 * agent. `members` draws a group chat from its members' pictures or initials, so a group chat
 * never looks like a channel. Server HTML holds the initials, and the picture replaces
 * them at full strength the moment it loads, with no fade: a picture already in the browser's
 * cache is there on the avatar's first frame.
 *
 * The initials are drawn, not written: CSS generated content from a data attribute, which
 * paints exactly as text did but is no text in the page. So a link or button that wraps the
 * avatar and names itself (`<a aria-label="Ana Lind's profile">`) shows no visible text its
 * name must hold, and passes axe's `label-content-name-mismatch` (WCAG 2.5.3, Label in Name);
 * without a name of its own, it takes the avatar's: the person's name, never the letters. In a
 * test, find an avatar by its role and name (`getByRole("img", { name: "Ana Lind" })`), not by
 * its letters.
 *
 * Use `AvatarGroup` instead to show several people side by side (the cooks on a recipe), and
 * `Badge` for a status label that isn't a person.
 *
 * @claim "so a group chat never looks like a channel" registry/ouro/components/ouro/conversation-list/conversation-list.test.tsx verify:testExists(registry/ouro/components/ouro/conversation-list/conversation-list.test.tsx::ConversationList group chats > draws a group chat's avatar from its members, at the list's size)
 * @claim "with no fade" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar > draws a picture already in the cache at full strength on its first frame, with no fade)
 * @group Display
 * @see https://ui.ouroboros.bot/docs/avatar
 *
 * @example
 * <Avatar name="Ana Lind" src={user.photoUrl} presence="busy" presenceLabel="In a meeting" />
 * <Avatar name="Grace Hopper" size="lg" idForColor={user.id} />
 * <Avatar name="Design reviews" shape="square" />
 * <Avatar name="The whole crew" members={crew.map((person) => ({ name: person.name, src: person.photoUrl }))} />
 * <Avatar name="Halden" shape="agent" src={agent.photoUrl} />
 * <span className="flex items-center gap-2"><Avatar name={user.name} alt="" size="sm" />{user.name}</span>
 * @claim "in a color picked from the name" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar colors > picks the same hue for the same name, and spreads names across the hues)
 * @claim "which paints exactly as text did" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar's drawn letters > look exactly as written text did, in every size, shape, color and the group's count (%s))
 * @claim "and passes axe's `label-content-name-mismatch`" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar inside a link or button that has its own name > a link named "Ana Lind's profile" around %s has no label-content-name-mismatch) verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar inside a link or button that has its own name > the same link around initials written as text fails the rule, so the check can fail)
 * @claim "without a name of its own" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar inside a link or button that has its own name > names a link with no label of its own by the person's name, not the letters)
 */
export function Avatar(props: AvatarProps): JSX.Element {
  const {
    name: nameProp,
    nameLoadingLabel = "Name loading",
    src,
    alt,
    initials,
    icon,
    shape: shapeProp,
    agent: agentProp,
    color: colorProp,
    idForColor,
    presence: presenceProp,
    presenceLabel,
    size: sizeProp,
    members,
    membersLabel = groupChatWith,
    className,
    style,
    // Guard props (hint types), dropped here so they never reach the DOM.
    children,
    fallback,
    participants,
    people,
    users,
    ...rest
  } = props;
  const name = nameProp ?? "";
  const nameLoading = nameProp === null;
  // A group chat: drawn from its members, with no shape and no presence of its own.
  const group = !nameLoading && members !== undefined && members.length > 0;
  const misnamedMembers = participants !== undefined ? "participants" : people !== undefined ? "people" : users !== undefined ? "users" : undefined;
  const groupSize = useContext(GroupSize);
  // A size, shape, color or presence that is not one of Ouro UI's (a type error) warns and renders the default.
  const size = groupSize ?? checkSize(sizeProp) ?? "md";
  const shape = group ? "circle" : (oneOf(shapes, shapeProp) ?? "circle");
  const agent = group ? undefined : oneOf(agentKinds, agentProp);
  const color = oneOf(colors, colorProp);
  // A team has no presence: a square draws no dot and says none; nor does a group.
  const presence = shape === "square" || shape === "agent" || group ? undefined : oneOf(presences, presenceProp);
  const { status: image, onError } = useImageStatus(src);
  useAppearanceClassNameCheck(
    "Avatar",
    className,
    process.env.NODE_ENV !== "production" ? avatarHint : /* istanbul ignore next @preserve -- production only */ "",
  );
  useDevWarnings(
    "Avatar",
    process.env.NODE_ENV !== "production"
      ? () => [
          nameProp === undefined && ["name is missing, so screen readers hear nothing", '<Avatar name="Ana Lind" src={url} />'],
          !groupSize && sizeProp !== undefined && !checkSize(sizeProp) && sizeWarning("Avatar", sizeProp),
          !group &&
            shapeProp === "group" && [
              'shape="group" is not a shape; a group chat is drawn from its members',
              `<Avatar name="${name}" members={[{ name: "Ana Lind", src: ana }, { name: "Ben Ito" }]} />`,
            ],
          agentProp !== undefined &&
            !oneOf(agentKinds, agentProp) && [
              `agent="${String(agentProp)}" is not a kind; use "as-person" or "own"`,
              `<Avatar name="${name}" agent="${/own|bot/i.test(String(agentProp)) ? "own" : "as-person"}" />`,
            ],
          shapeProp !== undefined &&
            shapeProp !== "group" &&
            !oneOf(shapes, shapeProp) && [
              `shape="${String(shapeProp)}" is not a shape; use "circle", "square", "agent"`,
              `<Avatar shape="${/agent|hex/i.test(String(shapeProp)) ? "agent" : "square"}">`,
            ],
          group &&
            shapeProp !== undefined && [
              `a group chat is drawn from its members, so shape="${String(shapeProp)}" does nothing; a channel or team is shape="square" with no members`,
              `<Avatar name="${name}" members={members} />`,
            ],
          group &&
            presenceProp !== undefined && ["a group chat shows no presence, so members draws no dot", `<Avatar name="${name}" members={members} />`],
          members !== undefined &&
            members.length === 0 && [
              "members is empty, so the avatar shows the group's initials",
              `<Avatar name="${name}" members={[{ name: "Ana Lind", src: ana }, { name: "Ben Ito" }]} />`,
            ],
          misnamedMembers !== undefined && [`${misnamedMembers} is not a prop; a group chat's people are members`, '<Avatar name="Crew" members={[{ name: "Ana Lind", src: ana }]} />'],
          !group &&
            (shape === "square" || shape === "agent") &&
            presenceProp !== undefined && [
              shape === "square" ? "a team shows no presence, so a square draws no dot" : "an agent has no human presence indicator",
              `<Avatar name="${name}" shape="${shape}" />`,
            ],
          colorProp !== undefined &&
            !oneOf(colors, colorProp) && [`color="${String(colorProp)}" is not a color; use "colorful", "brand", "neutral"`, '<Avatar color="colorful">'],
          group &&
            members!.length === 1 &&
            members![0]!.color !== undefined &&
            !oneOf(colors, members![0]!.color) && [
              `members[0].color="${String(members![0]!.color)}" is not a color; use "colorful", "brand", "neutral"`,
              `<Avatar name="${name}" members={[{ name: "${members![0]!.name}", color: "colorful" }]} />`,
            ],
          presenceProp !== undefined &&
            shape !== "square" &&
            shape !== "agent" &&
            !presence && [
              `presence="${String(presenceProp)}" is not a presence; use ${presences.map((value) => `"${value}"`).join(", ")}`,
              '<Avatar presence="do-not-disturb" presenceLabel="Do not disturb">',
            ],
          presence &&
            !presenceLabel && [
              "presenceLabel is missing, so screen readers hear no presence",
              `<Avatar presence="${presence}" presenceLabel="${presence[0]!.toUpperCase()}${presence.slice(1).replaceAll("-", " ")}">`,
            ],
          children !== undefined && ["Avatar takes name and initials, not children", '<Avatar name="Ana Lind" initials="AL" />'],
          fallback !== undefined && ["fallback is not a prop", '<Avatar name="Ana Lind" initials="AL" />'],
        ]
      : /* istanbul ignore next @preserve -- production only */ undefined,
  );
  // A presence's words follow the name, so a screen reader hears "Ana Lind, Busy"; with
  // alt="" (the name written beside it) only the presence is read.
  const drawn = presence !== undefined && presence !== "unknown";
  const spoken = presence ? presenceLabel || presence.replaceAll("-", " ") : "";
  const groupWords = group ? membersLabel(members!.map((member) => member.name)) : "";
  const label = [alt ?? (nameLoading ? nameLoadingLabel : [name, groupWords].filter(Boolean).join(", ")), spoken, agent && agentWords[agent]].filter(Boolean).join(", ");
  // Two slices below 40px, three from 40px up: a quarter of a smaller avatar is too small to tell who it is.
  const slices = group ? members!.slice(0, plainSizes.includes(size) ? 2 : 3) : NO_SLICES;
  const glyph = icon !== undefined && icon !== null ? icon : shape === "agent" ? AGENT_GLYPH : undefined;
  const iconShown = glyph !== undefined;
  // A loading name shimmers unless the avatar was given something to draw; an agent draws no initials. A group's members wait for its name.
  const shimmers = nameLoading && (!!members?.length || !(icon || (initials && shape !== "agent")));
  const tint = color === "neutral" ? neutral : color === "brand" ? brand : hueOf(idForColor ?? name);
  const [fill, ink] = tint;
  const letters = image === "loaded" || group || shimmers || iconShown ? undefined : (initials ?? initialsOf(name));
  return (
    <span
      {...rest}
      style={drawn ? ({ "--ouro-bite-c": biteSizes[size][0], "--ouro-bite-r": biteSizes[size][1], ...style } as CSSProperties) : style}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
      data-ouro="avatar"
      data-image={image}
      data-shape={group ? "group" : shape}
      data-presence={presence}
      data-agent={agent}
      data-name-loading={nameLoading ? "" : undefined}
      className={cn(
        // Its surface and dot are placed by their own offsets, so the root aligns nothing: no alignment classes to style.
        "relative box-border inline-flex shrink-0 align-middle",
        // No leading-none: every size sets a text-* that carries its own line-height, and tailwind-merge 3.7.0 drops leading-* after it while 3.7.1 keeps it.
        "font-medium select-none",
        // Where the engine draws corner-shape, the box is the surface's own squircle, so the edge and ring follow it. Elsewhere its corner
        // is a circle at 0.65 of that radius, a circle close to the squircle, so a shadow follows it.
        shape === "circle"
          ? "rounded-[24%] supports-[corner-shape:squircle]:rounded-[44%] supports-[corner-shape:squircle]:[corner-shape:squircle]"
          : "rounded-[13%] supports-[corner-shape:squircle]:rounded-[24%] supports-[corner-shape:squircle]:[corner-shape:squircle]",
        agent && "[clip-path:none]",
        shape === "square" && squareEdgeClass,
        !shimmers && !group && ink,
        sizes[size],
        (shape === "square" || group) && edges[size],
        className,
      )}
    >
      <span
        data-ouro-avatar-surface=""
        data-ouro-bite={drawn ? "" : undefined}
        // The initials are drawn by the surface's own ::before, from this attribute, not written as text, so a
        // control that wraps the avatar has no visible text its name must contain (WCAG 2.5.3); the avatar's name
        // is its aria-label. One element, not two: a list of people pays for every element an avatar draws.
        data-ouro-avatar-initials={letters}
        className={cn(
          "absolute inset-0",
          shape === "circle" ? "rounded-[44%]" : "rounded-[24%]",
          // A group's slices: a half each, or a half and two quarters, with a hole between them, clipped to the
          // squircle where corner-shape draws it as where the clip path does. Its own picture fills the one cell.
          group ? "grid grid-rows-2 gap-[max(1px,calc(var(--ouro-edge)*0.6))] overflow-hidden" : "flex items-center justify-center",
          shape === "agent" ? agentTileClass : !shimmers && !group && fill,
          group && image !== "loaded" && slices.length > 1 && "grid-cols-2",
          image !== "loaded" && iconShown && !shimmers && !group && "*:size-[55%]",
          (shimmers || image === "loaded") && "overflow-hidden",
          // Trimmed to the letters' cap height and baseline, so the letters themselves sit in the middle, not their
          // line with its room for accents and descenders.
          letters !== undefined && "whitespace-nowrap before:content-[attr(data-ouro-avatar-initials)] before:[text-box:trim-both_cap_alphabetic]",
        )}
      >
        {image === "loaded" ? (
          <img src={src} alt="" onError={onError} className="row-span-2 size-full object-cover" />
        ) : group ? (
          slices.map((member, index) => (
            <GroupSlice
              key={index}
              member={member}
              tint={color === "neutral" ? neutral : color === "brand" ? brand : undefined}
              quarter={index > 0 && slices.length > 2}
              singleMember={members!.length === 1}
            />
          ))
        ) : shimmers ? (
          // The avatar's own box and corners, so it is the avatar's exact shape; the presence dot stays whole outside it.
          <Skeleton className="size-full [border-radius:inherit]" />
        ) : (
          iconShown && glyph
        )}
      </span>
      {agent && (
        <span
          data-ouro-avatar-agent=""
          data-slot="avatar-agent"
          data-ouro-allow="nested-frame"
          data-ouro-allow-why="An overlay mark that overhangs the avatar's upper end corner, not a frame drawn inside it."
          className={cn(
            "pointer-events-none absolute box-border flex items-center justify-center rounded-[44%] supports-[corner-shape:squircle]:[corner-shape:squircle] bg-primary text-primary-foreground outline-2 outline-(--ouro-avatar-ring,var(--background)) -top-[6%]",
            presenceBoxes[size],
          )}
        >
          {AGENT_CORNER_GLYPHS[agent === "own" ? 1 : 0]}
        </span>
      )}
      {presence && (
        <span
          data-ouro-avatar-presence=""
          className={cn("pointer-events-none absolute box-border flex", presenceBoxes[size], presenceBottoms[size], !drawn && "invisible")}
        >
          {drawn && PRESENCE_GLYPHS[presence as (typeof glyphStates)[number]][plainSizes.includes(size) ? 1 : 0]}
        </span>
      )}
    </span>
  );
}

/**
 * Avatars stacked with a slight overlap, such as the cooks on a recipe, with a "+N"
 * count after `max`. Its `label` names the group for screen readers, and its `size`
 * applies to every avatar in it. The overlap grows with the size: 4px for avatars from 24 to 47px,
 * 8px from 48 to 95px and 12px from 96px.
 *
 * Use a list of `Avatar`s with names beside them instead when readers need to see who
 * each person is, and `<Avatar members>` for a group chat's avatar, which keeps to one avatar's size.
 *
 * The "+N" count is drawn like Avatar's initials, not written, and screen readers hear
 * `moreLabel`, so a button that wraps the group and names itself shows no text its name must hold.
 *
 * @group Display
 * @see https://ui.ouroboros.bot/docs/avatar
 *
 * @example
 * <AvatarGroup label="Cooks" max={3} size="sm">
 *   {cooks.map((cook) => <Avatar key={cook.id} name={cook.name} src={cook.photoUrl} />)}
 * </AvatarGroup>
 * @claim "The overlap grows with the size: 4px for avatars from 24 to 47px, 8px from 48 to 95px and 12px from 96px." registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::AvatarGroup > overlaps by a step that grows with the size)
 * @claim "Its `label` names the group for" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar > shows initials from the name, and the name to screen readers)
 * @claim "Its `label` names the group for" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::AvatarGroup > stacks avatars in a labeled group, overlapping)
 * @claim "count is drawn like Avatar's initials" registry/ouro/components/ouro/avatar/avatar.test.tsx verify:testExists(registry/ouro/components/ouro/avatar/avatar.test.tsx::Avatar inside a link or button that has its own name > a button named for the group around an AvatarGroup and its +N count has no label-content-name-mismatch)
 */
export function AvatarGroup(props: AvatarGroupProps): JSX.Element {
  const { label, children, max, total, moreLabel = (count: number) => `${count} more`, size: sizeProp, className, ...rest } = props;
  const size = checkSize(sizeProp) ?? "md";
  const avatars = Children.toArray(children);
  const shown = max !== undefined && max >= 1 ? avatars.slice(0, max) : avatars;
  const more = Math.max(total ?? 0, avatars.length) - shown.length;
  useAppearanceClassNameCheck(
    "AvatarGroup",
    className,
    process.env.NODE_ENV !== "production"
      ? (token: string) => `<div className="${token}"><AvatarGroup /></div>`
      : /* istanbul ignore next @preserve -- production only */ "",
  );
  useDevWarnings(
    "AvatarGroup",
    process.env.NODE_ENV !== "production"
      ? () => [
          max !== undefined && max < 1 && [`max={${max}} hides every avatar`, "<AvatarGroup max={3}>"],
          total !== undefined &&
            total < avatars.length && [`total={${total}} is less than the ${avatars.length} avatars passed`, `<AvatarGroup total={${avatars.length}}>`],
          sizeProp !== undefined && !checkSize(sizeProp) && sizeWarning("AvatarGroup", sizeProp),
          avatars.some((child) => !isValidElement(child)) && [
            "AvatarGroup holds Avatars",
            '<AvatarGroup label="Cooks"><Avatar name="Ana Lind" /></AvatarGroup>',
          ],
        ]
      : /* istanbul ignore next @preserve -- production only */ undefined,
  );
  // Each avatar after the first overlaps the one before; a ring in the surface's color
  // (--ouro-avatar-ring, else the page's background) keeps them apart.
  return (
    <div
      {...rest}
      role="group"
      aria-label={label}
      data-ouro="avatar-group"
      className={cn("flex items-center *:shadow-[0_0_0_2px_var(--ouro-avatar-ring,var(--background))]", overlaps[size], className)}
    >
      <GroupSize value={size}>{shown}</GroupSize>
      {more > 0 && (
        <span
          data-ouro-avatar-more=""
          className={cn(
            "relative box-border inline-flex shrink-0 items-center justify-center rounded-[44%] bg-muted font-medium leading-none text-foreground",
            sizes[size],
          )}
        >
          <span aria-hidden="true" data-ouro-avatar-count={`+${more}`} className="before:content-[attr(data-ouro-avatar-count)]" />
          <span className="sr-only">{moreLabel(more)}</span>
        </span>
      )}
    </div>
  );
}
