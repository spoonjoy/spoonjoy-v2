# Dialog

Generated from the source beside it and installed with it, so the two match.

A dialog that presents itself for the screen: a centered dialog on wider screens and a bottom sheet you can drag away on phones (below 640px). It handles focus, Escape, outside presses, scroll locking and a close button. Once open, a centered dialog keeps its top edge where it opened while its content grows or shrinks, as a macOS sheet does, and moves up only as far as it must to stay on the screen.

```tsx
import { Dialog } from "@/components/ouro/dialog/dialog";

<Dialog title="Edit recipe" trigger={<Button>Edit</Button>}>
  <RecipeForm />
</Dialog>
<Dialog
  title="Save to cookbook"
  open={open}
  onOpenChange={setOpen}
  footer={<Button onClick={() => setOpen(false)}>Done</Button>}
>
  <CookbookList />
</Dialog>
```

- Use `ConfirmDialog` instead to confirm an action, and `Sheet` instead when the panel should slide in from an edge at every width.
- Use the page itself (`AuthLayout`) instead for a step the person must take, such as signing in or a first run's setup: a person can always put a Dialog away, and what they find behind it must hold the way forward.

Use `trigger` for a dialog a button opens, or `open` with `onOpenChange` to control it.

Props (* is required):
- actions: ReactNode. Controls in the header beside the close button, separate from the footer. They remain available when the title is hidden, in both presentations.
- children*: ReactNode. The body. It scrolls when the dialog is taller than the screen.
- className: string. Layout only, applied to the panel: margins (`mt-4`). Use `size` for width. Your classes win over Ouro UI's. Appearance classes warn in development.
- closeLabel: string = "Close". The label of the close button, an icon button in the top corner, centered or as a sheet. Screen-reader users on phones (who have no Escape key) can always reach it.
- closeOnOutsidePress: boolean = true. Whether a press outside the dialog, on its backdrop, closes it. `false` keeps it open, for a dialog holding work a stray press would lose; Escape and the close button still close it, and focus still returns to the trigger. It names the same thing as `Sheet`'s `closeOnOutsidePress`.
- description: ReactNode. A short line under the title, read out when the dialog opens.
- footer: ReactNode. The actions row: a row at the end on wider screens, stacked full width on phones. Put the primary action last, so it sits on the right on wider screens and at the bottom, nearest the thumb, on phones: `footer={<><Button variant="outline" tone="secondary">Cancel</Button><Button>Save</Button></>}`. Mark the primary action `default` (`<Button default onClick={save}>Save</Button>`) and Return presses it from the dialog's fields, as a Mac dialog's default button does.
- hideTitle: boolean. Hides the title visually. It still names the dialog for screen readers.
- onOpenChangeComplete: ((open: boolean) => void). Called with `true` once the open has finished and with `false` once the close has finished, its exit transition included, centered or as a sheet. Use it to unmount a dialog the app keeps mounted while it leaves: render it with `open={show}` and drop it in `onOpenChangeComplete={(open) => !open && setMounted(false)}`.
- presentation: "auto" | "dialog" | "sheet" = "auto". `auto` renders a centered dialog from the `sm` breakpoint (640px) up and a bottom sheet you can drag away below it. The server renders the dialog form and corrects it on hydration. A dialog that is closed at load shows nothing until it opens, so nothing shifts; one that is open at load (a route such as `?edit=1`) shows as the centered dialog on a phone until hydration swaps it to the sheet.
- size: "sm" | "md" | "lg" | "xl" | "2xl" | "auto" | "full" = "auto". The centered dialog's width. By default (`auto`) it fits its content and the screen: at least 32rem, so a form or a short question keeps a comfortable width, and at most 70% of the screen, from 40rem up to 56rem, so a gallery or a table grows on a big screen. Running text (paragraphs, headings, list items, labels, `Text`) counts as at most a readable 65ch, so text alone does not widen the dialog. Beside a table or a gallery that does, stacked text fills the dialog's width; text in a row, and text with a width or side margin of its own, keeps its measure. Bare text in a `div` measures as one long line, so put prose in a `<p>`. `xl` (56rem), `2xl` (72rem) and `full` (the viewport) raise the cap for wide content. `sm` (24rem), `md` (32rem) and `lg` (40rem) pin a fixed width whatever the content. Every size narrows to the viewport less its 1rem margins (or the safe area).
- title*: string. Names the dialog for screen readers and shows at its top. Always required; hide it with `hideTitle`.

And the props of exactly one of these; mixing them is a type error.

Controlled. A controlled Dialog: you own `open` and update it in `onOpenChange`.
- onOpenChange*: (open: boolean, reason?: DialogOpenChangeReason) => void. Called with `false` when the user dismisses the dialog, and with why as a second argument: `"close-press"` for the close button, `"escape-key"`, `"outside-press"` or `"swipe"`.
- open*: boolean. Whether the dialog is open. When a touch or pen tap opened it (on your own button, say), the centered dialog focuses itself rather than its first input, so no software keyboard pops up; after a key press it focuses the first control. Keep the Dialog mounted and change `open`: one that mounts already open after a press or a key (`{editing && <Dialog open … />}`) appears and leaves without its transitions, and says so in development.

With trigger. An uncontrolled Dialog: `trigger` opens it.
- trigger*: ReactElement. The element that opens the dialog, usually a Button: `trigger={<Button>Edit</Button>}`.

```ts
type DialogOpenChangeReason = SheetOpenChangeReason;
type SheetOpenChangeReason =
  | "escape-key"
  | "outside-press"
  | "close-press"
  | "close-watcher"
  | "focus-out"
  | "swipe"
  | "trigger-press"
  | "imperative-action"
  | "none";
```

For a layout these props can't express, see the parts in `dialog-parts.tsx`.
