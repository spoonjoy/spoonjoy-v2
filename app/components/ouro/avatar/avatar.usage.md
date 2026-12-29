# Avatar

Generated from the source beside it and installed with it, so the two match.

A person's picture, or their initials until it loads or when it fails, in a color picked from the name. `name` is required: screen readers hear it, and the initials come from it. `presence` adds a status dot that says what it shows (`presenceLabel`), `shape="square"` marks a team, a channel, an app or a bot, and `shape="agent"` an AI agent. `members` draws a group chat from its members' pictures or initials, so a group chat never looks like a channel.

```tsx
import { Avatar } from "@/components/ouro/avatar/avatar";

<Avatar name="Ana Lind" src={user.photoUrl} presence="busy" presenceLabel="In a meeting" />
<Avatar name="Grace Hopper" size="lg" idForColor={user.id} />
<Avatar name="Design reviews" shape="square" />
<Avatar name="The whole crew" members={crew.map((person) => ({ name: person.name, src: person.photoUrl }))} />
<Avatar name="Halden" shape="agent" src={agent.photoUrl} />
<span className="flex items-center gap-2"><Avatar name={user.name} alt="" size="sm" />{user.name}</span>
```

- Use `AvatarGroup` instead to show several people side by side (the cooks on a recipe), and `Badge` for a status label that isn't a person.

The initials are drawn, not written: CSS generated content from a data attribute, which paints exactly as text did but is no text in the page. So a link or button that wraps the avatar and names itself (`<a aria-label="Ana Lind's profile">`) shows no visible text its name must hold, and passes axe's `label-content-name-mismatch` (WCAG 2.5.3, Label in Name); without a name of its own, it takes the avatar's: the person's name, never the letters. In a test, find an avatar by its role and name (`getByRole("img", { name: "Ana Lind" })`), not by its letters.

Props (* is required):
- agent: "as-person" | "own". Marks that an agent acted, with a small sparkle on the upper end corner, and says which kind after the name ("Ana Lind, agent acting as the person"): `"as-person"` and `"own"` draw different marks, so the kind is not told by color alone. Use `shape="agent"` instead when the avatar is the agent itself.
- alt: string. What screen readers hear, when it should differ from `name`. Pass `alt=""` when the name is already written next to the avatar, so it isn't read twice.
- className: string. Layout only: margins, grid placement (`ms-2`). Appearance classes warn in development; use `size`.
- color: "colorful" | "brand" | "neutral" = "colorful". How the initials are colored. `"colorful"` picks one of eight hues from `idForColor` (else `name`), so the same person always gets the same one, and the initials keep at least 4.5:1 against it in light and dark. `"brand"` tints with the theme's primary; `"neutral"` is the plain secondary surface. The hues are the theme tokens `--avatar-1` to `--avatar-8` (`ouro-base`).
- icon: ReactNode. An icon to show in place of the initials, such as a calendar for a meeting or a note for notes to self. It is decorative: the avatar's label stays `name`.
- idForColor: string. What `color="colorful"` picks the hue from, when it should not be `name`: a stable id, so people who share a name can differ and a rename keeps the color.
- initials: string. The letters to show instead of the ones taken from `name`, such as "AnL". Like the initials taken from `name`, they are drawn (CSS generated content), not written as text.
- members: readonly AvatarMember[]. A group chat's members, which draw the avatar as the group: the person's squircle cut into slices, one per member shown, with a gap between them that lets what lies behind show through. Below 40px it shows the first two, side by side; from 40px up, the first three (one half and two quarters). Each slice is the member's picture, or their initial in their own hue. One member fills the whole avatar.
- membersLabel: ((names: readonly string[]) => string) = "group chat with" the first two names, then the rest's count ("and 2 others"). The words screen readers hear after a group's name, for other languages, from its members' names.
- name*: string | null. The person's or thing's name. Screen readers hear it, and the initials come from it (the first letters of the first and last words) until the image loads, or when it fails. Required, so no avatar is silent. Pass `null` while the name is still loading: the avatar keeps its size and shape and shimmers as a Skeleton, and screen readers hear `nameLoadingLabel`. The avatar draws an `icon` or `initials` it was given instead of shimmering.
- nameLoadingLabel: string = "Name loading". What screen readers hear while `name` is `null`, for other languages.
- ref: Ref<HTMLSpanElement>. Reaches the rendered element.
- shape: "circle" | "agent" | "square" = "circle". `"circle"` for a person (a squircle), `"square"` for a team, a channel, an app or a bot (a squircle with a second edge peeking out behind it, and no presence dot), `"agent"` for an AI agent (a less-rounded tile, white in light mode, with the glyph in its own color and no presence indicator). The initials, icon or picture fill the shape, centered.
- size: "sm" | "md" | "lg" | "xs" | "xl" | "2xl" | "3xl" = "md". 24, 32, 40, 48, 64, 72 or 112px (`2xl` and `3xl` for profile pages); the initials and the presence dot grow with it. Inside an `AvatarGroup`, the group's size applies.
- src: string. The image URL. Until it loads, and if it fails, the initials show.

And the props of at most one of these; mixing them is a type error.

With presence and presenceLabel:
- presence*: "offline" | "available" | "busy" | "away" | "do-not-disturb" | "out-of-office" | "available-out-of-office" | "busy-out-of-office" | "do-not-disturb-out-of-office" | "unknown". The person's presence, as a dot on the lower end corner. Each state has its own shape and a named tone (available: success; busy and do not disturb: destructive; away: warning; offline: muted; out of office: primary). The avatar is cut away in a squircle round the dot (a bite), so whatever lies behind the avatar, a photo or a gradient too, shows through the gap.
- presenceLabel*: string. What the dot says, such as "Busy" or "In a meeting": screen readers hear it after the name ("Ana Lind, Busy"). Required with `presence`, so no dot is silent.

With presenceLabel:
- presenceLabel: string. Read only with `presence`.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.

```ts
type AvatarColor = "colorful" | "brand" | "neutral";
interface AvatarMember {
  /** The member's name: their initial comes from it, and screen readers hear it in the group's name. */
  name: string;
  /** The member's picture. Until it loads, and if it fails, their initial shows in their hue. */
  src?: string | undefined;
  /** What their hue is picked from, when it should not be `name`, as Avatar's `idForColor`. */
  idForColor?: string | undefined;
  /** The letters to take their initial from, when it should not come from `name`. */
  initials?: string | undefined;
  /** A decorative icon to show instead of the member's initials, as Avatar's `icon` does. A one-to-one chat shows it until the member's picture loads; multi-member slices ignore it. */
  icon?: ReactNode | undefined;
  /** The member's color mode. In a one-to-one chat it overrides Avatar's `color`; multi-member slices ignore it. The colorful mode picks from `idForColor` or their name. */
  color?: AvatarColor | undefined;
}
```

# AvatarGroup

Avatars stacked with a slight overlap, such as the cooks on a recipe, with a "+N" count after `max`. Its `label` names the group for screen readers, and its `size` applies to every avatar in it. The overlap grows with the size: 4px for avatars from 24 to 47px, 8px from 48 to 95px and 12px from 96px.

```tsx
import { AvatarGroup } from "@/components/ouro/avatar/avatar";

<AvatarGroup label="Cooks" max={3} size="sm">
  {cooks.map((cook) => <Avatar key={cook.id} name={cook.name} src={cook.photoUrl} />)}
</AvatarGroup>
```

- Use a list of `Avatar`s with names beside them instead when readers need to see who each person is, and `<Avatar members>` for a group chat's avatar, which keeps to one avatar's size.

The "+N" count is drawn like Avatar's initials, not written, and screen readers hear `moreLabel`, so a button that wraps the group and names itself shows no text its name must hold.

Props (* is required):
- children*: ReactNode. The `Avatar`s, in order.
- className: string. Layout only: margins, grid placement (`mt-4`). Appearance classes warn in development.
- label*: string. What the group is, for screen readers: "Cooks on this recipe". Required, so the group has a name.
- max: number = unlimited. Shows at most this many avatars, then a "+N" count for the rest.
- moreLabel: ((count: number) => string) = (count) => `${count} more`. What screen readers hear for the "+N" count, for other languages.
- ref: Ref<HTMLDivElement>. Reaches the rendered element.
- size: "sm" | "md" | "lg" | "xs" | "xl" | "2xl" | "3xl" = "md". The size of every avatar in the group, and of the count.
- total: number. How many there are in all, when you pass only the first few avatars (a recipe with 120 cooks). The "+N" count is `total` minus the avatars shown.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
