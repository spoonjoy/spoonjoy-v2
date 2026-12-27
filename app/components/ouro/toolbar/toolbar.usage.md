# Toolbar

Generated from the source beside it and installed with it, so the two match.

A row of controls for one surface, such as an editor's formatting: Button commands and Toggle states, in groups with separators. It is one tab stop, and the arrow keys, Home and End move between its controls (the WAI-ARIA toolbar pattern). Icon-only controls show their label, and any shortcut as `Kbd`, in a tooltip. When the row is too narrow, the controls that do not fit move into a More menu at its end, toggles as checkbox items.

```tsx
import { Toolbar } from "@/components/ouro/toolbar/toolbar";

<Toolbar
  label="Formatting"
  keepFocus
  items={[
    { type: "toggle", label: "Bold", icon: BoldIcon, hideLabel: true, shortcut: ["mod", "b"], pressed: bold, onPressedChange: setBold },
    { type: "toggle", label: "Italic", icon: ItalicIcon, hideLabel: true, shortcut: ["mod", "i"], pressed: italic, onPressedChange: setItalic },
    { type: "separator" },
    { label: "Insert link", icon: LinkIcon, hideLabel: true, shortcut: ["mod", "k"], onClick: insertLink },
  ]}
/>
// Show the bar when the person uses the app's call shortcuts (⇧⌘M mutes, Ctrl+Shift+M off
// Apple platforms), and never for other keys, such as typing in the chat.
const [hidden, setHidden] = useState(false);
useEffect(() => {
  const onKey = (event: KeyboardEvent) => {
    if (!((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "m")) return;
    toggleMute();
    setHidden(false);
  };
  addEventListener("keydown", onKey);
  return () => removeEventListener("keydown", onKey);
}, []);
<Toolbar
  label="Call controls"
  floating
  autoHide={3000}
  hidden={hidden}
  onHiddenChange={setHidden}
  items={[{ type: "toggle", label: "Mute", icon: MicOffIcon, hideLabel: true, shortcut: ["shift", "mod", "m"], pressed: muted, onPressedChange: toggleMute }]}
/>
```

- Use `ToggleGroup` instead for toggles that share one value (text alignment), `ButtonGroup` for a few joined buttons that are one control, and `Menu` with `MenuBar` for an application's menus.

`keepFocus` leaves focus in a text editor when a control is pressed with a mouse or a finger, so its selection stays.

Props (* is required):
- autoHide: number. Fades the bar out after this many milliseconds of pointer rest, as a calling app's controls fade over video (`3000` is usual).
- autoHideArea: Element | RefObject<Element | null> | null. With `autoHide`: the element whose pointer moves bring the bar back, such as the call's stage, as an element or a ref.
- className: string. Layout only: margins, width, flex and grid placement (`flex-1`, `mt-2`). Appearance classes warn in development.
- disabled: boolean. Disables every control. They stay reachable with the arrow keys.
- end: ReactNode. A control at the bar's end that stays in the bar when the items move into More, such as a call's Leave button: `end={<Button tone="destructive">Leave</Button>}`.
- floating: boolean. Draws the bar as glass that floats over content, as a calling app's controls float over video: a translucent surface that blurs what is behind it, with a hairline edge, a soft shadow and rounded corners, all from the theme.
- hidden: boolean. With `autoHide`: whether the bar is faded, when your app controls it. Pair it with `onHiddenChange={setHidden}`, which asks for each fade and return, so the bar still fades after a rest and comes back on a pointer move.
- items*: readonly ToolbarEntry[]. The controls, in order: buttons, toggles, groups of them and separators.
- keepFocus: boolean. A press with a mouse or a finger leaves focus where it was, so a text editor beside the toolbar keeps its caret and selection. With nothing focused, the control takes focus as usual.
- label*: string. Names the toolbar for screen readers ("Formatting"). It is not shown.
- menu: readonly MenuEntry[]. Entries that sit in the More menu, after the controls that do not fit, such as a pane's rarer actions. With `menu`, the row keeps the More button and leaves room for it, so the controls stay reachable at any width.
- moreLabel: string = "More". The name of the button that opens the controls that do not fit, and its tooltip.
- onHiddenChange: ((hidden: boolean) => void). With `autoHide`: called with `true` as the bar starts to fade out and `false` as it starts to come back, so your layout can move into its space and back.
- ref: Ref<HTMLDivElement>. The toolbar element (`role="toolbar"`).
- size: "sm" | "md" | "lg" = "md". Every control's size, as Button's and Toggle's.

```ts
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
interface ToolbarButtonEntry extends ToolbarControlEntry {
  type?: "button" | undefined;
  /** Runs when the control is pressed, or chosen from the overflow menu. */
  onClick?: (() => void) | undefined;
}
type ToolbarEntry = ToolbarButtonEntry | ToolbarToggleEntry | ToolbarGroupEntry | { type: "separator" };
interface ToolbarGroupEntry {
  type: "group";
  /** Names the group for screen readers, and labels it in the overflow menu. */
  label: string;
  items: readonly (ToolbarButtonEntry | ToolbarToggleEntry)[];
}
interface ToolbarToggleEntry extends ToolbarControlEntry {
  type: "toggle";
  /** Whether it is on, when you control it. Pair it with `onPressedChange`. */
  pressed?: boolean | undefined;
  /** Whether it starts on, when the toolbar keeps its state. @default false */
  defaultPressed?: boolean | undefined;
  /** Called with the new state when it is pressed, or chosen from the overflow menu. */
  onPressedChange?: ((pressed: boolean) => void) | undefined;
}
```
