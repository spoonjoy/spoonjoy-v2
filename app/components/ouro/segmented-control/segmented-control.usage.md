# SegmentedControl

Generated from the source beside it and installed with it, so the two match.

An iOS-style segmented control: a row of equal segments (more rows when the labels need them) with a raised thumb that slides to the checked one, for switching how one view shows its content in place, such as list or grid. Exactly one segment is checked. Screen readers hear a radio group, and the arrow keys check the next segment as they do for radio buttons. Segments are 44px tall on touch screens, and `name` submits the value with a form.

```tsx
import { SegmentedControl } from "@/components/ouro/segmented-control/segmented-control";

<SegmentedControl
  label="View"
  hideLabel
  items={[
    { value: "list", label: "List" },
    { value: "grid", label: "Grid" },
  ]}
  value={view}
  onValueChange={setView}
/>
```

- Use `Tabs` instead when each choice shows different content with its own panel.
- Use links in a `<nav>` instead when each choice is its own page.
- Use a `RadioGroup` instead for a form value that is submitted.

A switch laid over content can keep out of the way with `revealOnHover`: with a mouse it shows only while the pointer rests on it or focus is in it.

Props (* is required):
- className: string. Layout only: margins, grid placement (`mt-4`). Appearance classes warn in development.
- defaultValue: string = the first item with neither `disabled` nor a `disabledReason`. The segment pressed first, when the component keeps its own state. If the app later takes the pressed segment away, the first one that can be pressed takes its place, and stays pressed if the old one comes back.
- disabled: boolean. Disables every segment.
- fullWidth: boolean. Stretches the control to the width of its container, with the segments sharing it equally.
- glass: boolean. Draws the control as a Liquid Glass capsule for a window toolbar, in the theme's glass behind blur, with a glass thumb. The checked segment shows its label and count while the others show their `icon`, so give the segments an `icon`. It turns solid under reduced transparency or more contrast.
- hideLabel: boolean. Hides the label visually; it still names the control for screen readers. Set it on a view switcher whose segments say what it is.
- items*: readonly SegmentedControlItem[]. The segments, in order. Keep to two to five.
- label*: string. Names the choice ("View"). Shown above the control unless `hideLabel` is set; screen readers always hear it.
- name: string. Submits the checked segment's value under this name with the form it sits in, unless the control is `disabled`.
- onValueChange: ((value: string) => void). Called with the new segment's value when the person presses a segment. Pressing the pressed one does nothing. Without `value`, also called when the pressed segment goes away and another is pressed in its place, and, without `defaultValue` too, when a control that started with nothing to press gets a segment. The segment pressed on mount is not reported, nor is a `defaultValue` whose segment comes later.
- ref: Ref<HTMLDivElement>. Reaches the group element (`role="radiogroup"`).
- revealOnHover: boolean. For a secondary control laid over content, such as a switch on a slide: on a screen with a mouse the control stays transparent, keeping its room, until the pointer rests on it or focus is in it, then fades in. On a touch screen it shows from the start. Screen readers reach it while it is transparent too, and keyboard focus shows it. Pass `false` to show it again, as when the page's controls are turned on.
- value: string. The pressed segment's value, when you control it. Pair it with `onValueChange`.

```ts
interface SegmentedControlItem {
  /** Identifies the segment: `value`, `defaultValue` and `onValueChange` use it. Unique within the control. */
  value: string;
  /** The segment's text. Keep it to one short word; every segment gets the width of the longest. */
  label: string;
  /** An icon before the label. With `glass`, an unchecked segment shows only this, and the label stays for screen readers. */
  icon?: ReactNode | undefined;
  /** A count shown in a small pill after the label (unread messages, matches). Large counts are compact in the reader's locale; screen readers hear the full count. */
  count?: number | undefined;
  /** Called when the person right-clicks the segment, presses the context-menu key or ⇧F10 on it. `at` is the pointer's position, or the segment itself for a key. The browser's own menu is replaced only when this is set. */
  onContextMenu?: ((at: { x: number; y: number } | HTMLElement) => void) | undefined;
  /** Called when the person double-clicks the segment. */
  onDoubleClick?: (() => void) | undefined;
  /** Shows the segment but keeps it from being pressed. */
  disabled?: boolean | undefined;
  /** Why this segment can't be checked now. */
  disabledReason?: string | undefined;
}
```
