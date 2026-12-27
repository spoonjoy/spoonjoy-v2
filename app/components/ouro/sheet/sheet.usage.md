# Sheet

Generated from the source beside it and installed with it, so the two match.

A panel that slides in from an edge and is dragged back to dismiss: the mobile form of a dialog. It stretches when pulled past its edge, its backdrop lightens as it is dragged away, and it springs back on release. It handles focus, Escape, scroll locking, safe areas and the software keyboard.

```tsx
import { Sheet } from "@/components/ouro/sheet/sheet";

<Sheet title="Save to cookbook" trigger={<Button>Save</Button>}>
  <CookbookList />
</Sheet>
<Sheet title="Filters" open={open} onOpenChange={setOpen} snapPoints={[0.5, 1]}>
  <FilterForm />
</Sheet>
```

- Use `Dialog` instead when the content should be a centered dialog on larger screens; it renders this sheet on phones.
- Use the page itself (`AuthLayout`) instead for a step the person must take, such as signing in: a person can always put a Sheet away, and Ouro check's `dismissable-step` fails one over a blank page, or over a signed-out page with no way to sign in.

Use `trigger` for a sheet a button opens, or `open` with `onOpenChange` to control it.

Props (* is required):
- actions: ReactNode. Controls in the header beside the close button, separate from the footer. They remain available when the title is hidden.
- children*: ReactNode. The body. It scrolls when it is taller than the sheet.
- className: string. Layout only, applied to the sheet panel: width and margins (`max-w-lg`, `mx-auto`). Your classes win over Ouro UI's. Appearance classes warn in development.
- closeLabel: string = "Close". The label of the sheet's close button: an icon button in the top corner, in view, with a 44px target on a touch screen, as Dialog's is, so a mouse user sees how to close the sheet and a phone's screen reader (which has no Escape key) can always close it. It is the last control in the sheet. Escape and a press on the backdrop close it too. With `hideTitle` the button sits over the body's top corner, so leave that corner clear.
- closeOnOutsidePress: boolean = `true` for a modal sheet, `false` with `modal={false}`. Whether a press outside the sheet closes it. With `modal={false}`, `true` makes the panel beside the page close when the person presses the page, so a press on another row both closes it and reaches that row. Tab out of it closes it too, so a keyboard closes it as a press does, and focus stays where it went; your code moving focus out leaves it open. Menus, popovers and dialogs opened from inside the sheet are part of it, so a press in one of them leaves the sheet open. `false` on a modal sheet keeps it open when its backdrop is pressed.
- description: ReactNode. A short line under the title, read out when the sheet opens.
- footer: ReactNode. The actions row, stacked full width on phones; primary action last.
- hideTitle: boolean. Hides the title visually. It still names the dialog for screen readers.
- initialFocus: boolean | RefObject<HTMLElement | null> = the sheet's first control, or the sheet itself. What takes focus as the sheet opens. `false` leaves focus where it is: for a non-modal sheet the page opens beside what the person is doing, such as a details panel a press in a grid opens once its content is read, so their keys stay where they were. A ref puts focus on that element inside the sheet.
- keepMounted: boolean = false. Keeps the closed sheet and its content mounted in the page, hidden (`display: none`, out of the tab order, pointer hit-testing and accessibility tree), so opening only shows it and its children keep their state while closed.
- modal: boolean = true. Whether the sheet shuts off the rest of the page while it is open. `false` makes it a panel beside a page the person keeps using, such as a live preview of a look: no backdrop, no focus trap and no scroll lock, the page stays at full strength and in reach, and a press or focus on the page leaves the sheet open, unless you pass `closeOnOutsidePress`. Escape, with focus in the sheet, and its close button, shown at its top corner, close it.
- scrim: boolean = false. With `modal={false}`, lays a layer over the page behind the sheet that paints nothing and passes presses through, so a press on the page still reaches it and, with `closeOnOutsidePress`, closes the sheet. It tints nothing: the page stays in use, and a tint would lower its text's contrast. The sheet's hairline and shadow set it apart. A modal sheet has its backdrop already, so this does nothing there.
- side: "top" | "bottom" | "left" | "right" = "bottom". The edge the sheet slides in from and is dragged back to.
- snapPoints: SheetSnapPoint[]. Heights a bottom or top sheet rests at, smallest first: fractions of the viewport (`0.5`), `px` or `rem`. `snapPoints={[0.5, 1]}` opens at half height and drags up to full. Without snap points the sheet fits its content.
- title*: string. Names the sheet for screen readers and shows at its top. Always required; hide it with `hideTitle`.

And the props of exactly one of these; mixing them is a type error.

Controlled. A controlled Sheet: you own `open` and update it in `onOpenChange`.
- onOpenChange*: (open: boolean) => void. Called with `false` when the user dismisses the sheet (swipe, Escape, outside press).
- open*: boolean. Whether the sheet is open.

With trigger. An uncontrolled Sheet: `trigger` opens it.
- trigger*: ReactElement. The element that opens the sheet, usually a Button: `trigger={<Button>Save</Button>}`.

```ts
type SheetSnapPoint = number | `${number}px` | `${number}rem`;
```

For a layout these props can't express, see the parts in `sheet-parts.tsx`.
