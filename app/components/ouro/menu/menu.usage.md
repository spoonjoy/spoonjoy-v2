# Menu

Generated from the source beside it and installed with it, so the two match.

A list of actions that opens from a button, from a right-click or long press, or from a menubar, with one API for all three. Items take a shortcut (shown with `Kbd`), `tone="destructive"` and `href`, and there are checkbox items, radio groups, labelled groups, submenus and separators. Below 640px a dropdown is a bottom sheet; a context menu opens at the pointer at every width.

```tsx
import { Menu } from "@/components/ouro/menu/menu";

<Menu trigger={<Button variant="outline">Actions</Button>}>
  <MenuItem onClick={edit} shortcut={["mod", "e"]}>Edit</MenuItem>
  <MenuItem href="/recipes/1/print">Print</MenuItem>
  <MenuSeparator />
  <MenuItem tone="destructive" onClick={remove}>Delete</MenuItem>
</Menu>
<Menu contextTrigger={<RecipeCard recipe={recipe} />} items={[{ label: "Copy link", onClick: copy }]} />
<Menu anchor={{ x: event.clientX, y: event.clientY }} open={open} onOpenChange={setOpen} aria-label="Actions for Ana's message" returnFocus={row} items={entries} />
```

- Use `Select` instead to pick a value for a form, `Popover` for a panel with fields or text, and `Command` for a searchable list of every action in the app.

Pass `trigger` for a dropdown, `contextTrigger` for a context menu, `label` for a menu in a `MenuBar`, or `anchor` with `open` for a menu the app opens itself, at an element or a point, such as one menu shared by every row of a list. Give the entries as children or as `items` data. To give the trigger a tooltip too, put the Tooltip inside `trigger`: `trigger={<Tooltip content="More actions"><Button aria-label="More">…</Button></Tooltip>}`.

Props (* is required):
- children: ReactNode. The entries as `MenuItem`, `MenuCheckboxItem`, `MenuRadioGroup`, `MenuGroup`, `MenuSub` and `MenuSeparator`.
- className: string. Layout only, applied to the menu panel: width (`w-*`; at least 12rem by default) and margins. The phone sheet keeps its full width. Appearance classes warn in development.
- closeLabel: string. The text of the item that ends the phone sheet and closes it, for screen-reader and switch users, who cannot swipe or tap the backdrop. Default "Close".
- collisionBoundary: Element | Element[] | DOMRect = 'clipping-ancestors'. The area the popup is confined to, in place of its clipping ancestors (the default): an element such as the pane it opens in, so a long item stays short of that element's own edge even where the element itself does not clip (a `position: fixed` popup is not confined by an ancestor's `overflow: hidden` alone).
- collisionPadding: number = 8. Space to keep between the popup and the edge of `collisionBoundary` (or the viewport, with the default boundary).
- items: readonly MenuEntry[]. The entries as data, in place of children: `items={[{ label: "Edit", onClick: edit }, { type: "separator" }]}`.
- onOpenChange: ((open: boolean) => void). Called when the menu opens or closes.
- open: boolean. Whether the menu is open, to control it; pass `onOpenChange` with it.

And the props of exactly one of these; mixing them is a type error.

Anchor. A menu the app opens itself, at an element or a point: one menu that many rows share, opened from each row's own button, right-click or keys.
- align: "start" | "center" | "end" = "start". How the menu lines up with the trigger along that side.
- anchor*: MenuAnchor. Where the menu opens: beside an element (`side` and `align` place it), beside a box measured once (`{ getBoundingClientRect: () => box }`, for an element that goes as the menu opens), or at a point in the window, `{ x, y }`, as a right-click's `clientX` and `clientY`.
- aria-label*: string. What screen readers hear for the menu, in place of a button's name: "Actions for Ana's message".
- id: string. Optional id for the menu popup, so the button that opened it can point `aria-controls` at it.
- modal: boolean = true. Whether the open menu holds the page: it locks the page's scroll, and a click outside only closes it.
- returnFocus: HTMLElement | null. Where focus goes when the menu closes (Escape, an item chosen), such as the row it opened for. An item that moved focus itself, as one opening a dialog does, keeps it there.
- side: "top" | "bottom" | "left" | "right" = "bottom". The side of the trigger the menu sits on; it flips when there is no room.

Bar menu. A menu in a `MenuBar`: `label` is its button's text.
- align: "start" | "center" | "end" = "start". How the menu lines up with the trigger along that side.
- label*: string. The text of the menu's button in the `MenuBar`: `<Menu label="File">`.
- side: "top" | "bottom" | "left" | "right" = "bottom". The side of the trigger the menu sits on; it flips when there is no room.

Context. A context menu: right-click or long-press on `contextTrigger` opens it at the pointer.
- contextTrigger*: ReactElement. The area that opens the menu on right-click, or on a long press on touch screens: `contextTrigger={<div>…</div>}`.

Dropdown. A dropdown: `trigger` opens it. Below 640px it is a bottom sheet.
- align: "start" | "center" | "end" = "start". How the menu lines up with the trigger along that side.
- modal: boolean = true. Whether the open menu holds the page: it locks the page's scroll, and a click outside only closes it.
- side: "top" | "bottom" | "left" | "right" = "bottom". The side of the trigger the menu sits on; it flips when there is no room.
- trigger*: ReactElement. The button that opens the menu, usually a Button: `trigger={<Button>Actions</Button>}`.

```ts
type MenuAnchor = Element | { getBoundingClientRect: () => DOMRect } | { x: number; y: number };
interface MenuCheckboxEntry {
  type: "checkbox";
  label: string;
  checked?: boolean | undefined;
  defaultChecked?: boolean | undefined;
  onCheckedChange?: ((checked: boolean) => void) | undefined;
  shortcut?: MenuShortcut | undefined;
  disabled?: boolean | undefined;
  /** The id of the agent action it performs, set as `data-ax-action` on it, as on an item. */
  axAction?: string | undefined;
}
type MenuEntry =
  | MenuItemEntry
  | MenuCheckboxEntry
  | MenuRadioEntry
  | MenuGroupEntry
  | MenuSubmenuEntry
  | { type: "separator" };
interface MenuGroupEntry {
  type: "group";
  label: string;
  items: readonly MenuEntry[];
}
interface MenuItemEntry {
  type?: "item" | undefined;
  /** The item's text. */
  label: string;
  /** An icon before the text, as a `MenuItem` shows one in its children: an `<svg>` drawn at 16px in the item's color. It is decoration: screen readers hear the label alone. */
  icon?: ReactNode;
  /** Runs when the item is chosen, by click, tap or Enter. The menu then closes. */
  onClick?: (() => void) | undefined;
  /** Makes the item a link, through `OuroProvider`'s router link for an internal path. */
  href?: string | undefined;
  /** The keys of the item's shortcut, shown at its end: `["mod", "e"]`. It does not bind them. */
  shortcut?: MenuShortcut | undefined;
  /** `"destructive"` for an action that deletes or cannot be undone. */
  tone?: "destructive" | undefined;
  /** Shown, but cannot be chosen. */
  disabled?: boolean | undefined;
  /** Why the item can't be chosen now, as `MenuItem`'s `disabledReason`: the item stays reachable with the arrow keys, shows the reason as its tooltip and description, and choosing it does nothing and leaves the menu open. */
  disabledReason?: string | undefined;
  /** The id of the agent action this item performs, set as `data-ax-action` on it, so the component that declares the action finds its control: `axAction: "mute"`. */
  axAction?: string | undefined;
}
interface MenuRadioEntry {
  type: "radio";
  /** Names the group: "Sort by". */
  label?: string | undefined;
  value?: string | undefined;
  defaultValue?: string | undefined;
  onValueChange?: ((value: string) => void) | undefined;
  options: ReadonlyArray<{ value: string; label: string; shortcut?: MenuShortcut | undefined; disabled?: boolean | undefined }>;
}
type MenuShortcut = readonly string[];
interface MenuSubmenuEntry {
  type: "submenu";
  label: string;
  items: readonly MenuEntry[];
  /** An icon before the label, as an item's `icon`, so the words line up with the items beside it: an `<svg>` drawn at 16px in the item's color, which screen readers skip. */
  icon?: ReactNode;
  disabled?: boolean | undefined;
  /** The text of the item that goes back from the submenu in the phone sheet. Default "Back". */
  backLabel?: string | undefined;
}
```

# MenuBar

A row of menus, as at the top of a desktop app: File, Edit, View. The arrow keys move between the menus, and once one is open, hovering another switches to it instantly. Each child is a `Menu` with a `label`. Below 640px each menu opens as a bottom sheet.

```tsx
import { MenuBar } from "@/components/ouro/menu/menu";

<MenuBar aria-label="Recipe editor">
  <Menu label="File">
    <MenuItem onClick={save} shortcut={["mod", "s"]}>Save</MenuItem>
  </Menu>
  <Menu label="Edit">
    <MenuItem onClick={undo} shortcut={["mod", "z"]}>Undo</MenuItem>
  </Menu>
</MenuBar>
```

- Use `Menu` with `trigger` instead for a single menu button, and `Tabs` or navigation links to move between pages.

Props (* is required):
- children*: ReactNode. The menus, each `<Menu label="File">…</Menu>`.
- className: string. Layout only: margins and width. Appearance classes warn in development.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.

# MenuCheckboxItem

An on/off setting in a `Menu`, with a check mark when it is on. Toggling it keeps the menu open, so several settings can change in one go.

```tsx
import { MenuCheckboxItem } from "@/components/ouro/menu/menu";

<MenuCheckboxItem checked={showNotes} onCheckedChange={setShowNotes}>Show notes</MenuCheckboxItem>
```

- Use `MenuRadioItem` instead for one choice of several, and `Switch` for a setting on the page.

Props (* is required):
- axAction: string. The id of the agent action it performs, set as `data-ax-action` on it, as on a `MenuItem`.
- checked: boolean. Whether it is on, to control it; pass `onCheckedChange` with it.
- children*: ReactNode. The setting's text.
- defaultChecked: boolean. Whether it starts on, uncontrolled.
- disabled: boolean. Shown, but cannot be toggled.
- onCheckedChange: ((checked: boolean) => void). Called with the new state when it is toggled.
- shortcut: MenuShortcut. The keys of its shortcut, shown at its end: `["mod", "b"]`.

```ts
type MenuShortcut = readonly string[];
```

# MenuGroup

Items under a label in a `Menu`, such as "Recipe" and "Account" sections.

```tsx
import { MenuGroup } from "@/components/ouro/menu/menu";

<MenuGroup label="Recipe">
  <MenuItem onClick={edit}>Edit</MenuItem>
  <MenuItem onClick={duplicate}>Duplicate</MenuItem>
</MenuGroup>
```

- Use `MenuSeparator` instead to divide items without a label, and `MenuRadioGroup` for one choice of several.

Props (* is required):
- children*: ReactNode. The group's items.
- label*: string. Names the group, shown above its items. It is always required.

# MenuItem

One action in a `Menu`: `onClick` runs it, `href` makes it a link, `shortcut` shows its keys and `tone="destructive"` marks an action that cannot be undone.

```tsx
import { MenuItem } from "@/components/ouro/menu/menu";

<MenuItem onClick={edit} shortcut={["mod", "e"]}>Edit</MenuItem>
<MenuItem href="/recipes/1/print">Print</MenuItem>
<MenuItem tone="destructive" onClick={remove}>Delete</MenuItem>
```

- Use `MenuCheckboxItem` instead for an on/off setting, and `MenuRadioItem` for one choice of several.

Props (* is required):
- axAction: string. The id of the agent action the item performs, set as `data-ax-action` on it, so the component that declares the action finds its control: `<MenuItem axAction="mute">`.
- children*: ReactNode. The item's text, or text with an icon.
- current: boolean. Marks a link item as the page being shown (`aria-current="page"`, a medium-weight label with a bar at the start edge, which the highlight does not have), for a menu of pages. It does nothing on an item without `href`.
- disabled: boolean. Shown, but cannot be chosen.
- disabledReason: string. Why the item can't be chosen now. Passing a reason keeps the item in the arrow keys' reach with `aria-disabled`, shows the reason as its tooltip on hover and focus and as its description, and choosing it does nothing and leaves the menu open. It wins over `disabled`. `undefined` leaves the item on and keeps its place. A link cannot be disabled, so with a reason `href` is dropped. Use `disabled` alone when the reason is obvious.
- href: string. Makes the item a link: an internal path goes through `OuroProvider`'s router link, an absolute URL is a plain `<a>`. The menu closes when it is followed.
- onClick: ((event: MouseEvent<HTMLElement>) => void). Runs when the item is chosen, by click, tap or Enter. The menu then closes.
- shortcut: MenuShortcut. The item's keyboard shortcut, as `Kbd` shows it: `["mod", "e"]` is ⌘E on Apple platforms and Ctrl+E elsewhere. It only shows the keys; bind them in your app.
- tone: "destructive". `"destructive"` for an action that deletes or cannot be undone.

```ts
type MenuShortcut = readonly string[];
```

# MenuRadioGroup

One choice of several in a `Menu`, such as a sort order: its `MenuRadioItem`s show a mark on the chosen one, and choosing keeps the menu open.

```tsx
import { MenuRadioGroup } from "@/components/ouro/menu/menu";

<MenuRadioGroup label="Sort by" value={sort} onValueChange={setSort}>
  <MenuRadioItem value="name">Name</MenuRadioItem>
  <MenuRadioItem value="date">Date added</MenuRadioItem>
</MenuRadioGroup>
```

- Use `MenuCheckboxItem` instead for settings that are each on or off, and `RadioGroup` for a choice on the page.

Props (* is required):
- children*: ReactNode. The `MenuRadioItem`s.
- defaultValue: string. The value chosen at first, uncontrolled.
- label: string. Names the group, shown above it: "Sort by".
- onValueChange: ((value: string) => void). Called with the value of the item chosen.
- value: string. The chosen value, to control it; pass `onValueChange` with it.

# MenuRadioItem

One choice in a `MenuRadioGroup`, marked when it is the group's value.

```tsx
import { MenuRadioItem } from "@/components/ouro/menu/menu";

<MenuRadioItem value="name">Name</MenuRadioItem>
```

- Use `MenuItem` instead for an action.

Props (* is required):
- children*: ReactNode. The choice's text.
- disabled: boolean. Shown, but cannot be chosen.
- shortcut: MenuShortcut. The keys of its shortcut, shown at its end.
- value*: string. The value the group reports when this item is chosen.

```ts
type MenuShortcut = readonly string[];
```

# MenuSeparator

A line between items in a `Menu`, to set apart a group of actions such as the destructive ones at the end.

```tsx
import { MenuSeparator } from "@/components/ouro/menu/menu";

<MenuItem onClick={edit}>Edit</MenuItem>
<MenuSeparator />
<MenuItem tone="destructive" onClick={remove}>Delete</MenuItem>
```

- Use `MenuGroup` instead when the items need a label.

# MenuSub

A nested menu in a `Menu`: an item that opens more items beside it, on hover, click or the arrow key. On a phone it is a sheet over its menu, with a Back item at its top.

```tsx
import { MenuSub } from "@/components/ouro/menu/menu";

<MenuSub label="Share">
  <MenuItem onClick={copyLink}>Copy link</MenuItem>
  <MenuItem href={mailto}>Email</MenuItem>
</MenuSub>
```

- Use `MenuGroup` instead when the items fit in the menu under a label: nested menus are harder to reach.

Props (* is required):
- backLabel: string = "Back". The label of the item at the top of the submenu on a phone, where the submenu is a sheet over its menu, that goes back to it.
- children*: ReactNode. The submenu's items.
- disabled: boolean. The item cannot open the submenu.
- icon: ReactNode. An icon before the label, as `MenuItem` shows one in its children, so the submenu's words line up with its neighbours'.
- label*: string. The text of the item that opens the submenu.
