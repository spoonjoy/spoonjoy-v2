# ConfirmDialog

Generated from the source beside it and installed with it, so the two match.

Asks the user to confirm an action, with Cancel focused first. It is always a centered dialog, on phones too, and an outside press does not dismiss it. The actions stack full width on phones, the confirm action at the bottom, nearest the thumb.

```tsx
import { ConfirmDialog } from "@/components/ouro/dialog/confirm-dialog";

<ConfirmDialog
  title="Delete recipe?"
  description="This can't be undone."
  confirmLabel="Delete"
  tone="destructive"
  onConfirm={() => deleteRecipe(id)}
  trigger={<Button tone="destructive" variant="soft">Delete</Button>}
/>
```

- Use `Dialog` instead when the user has more to do than confirm or cancel.

Use `tone="destructive"` for destructive actions, and return a promise from `onConfirm` to show progress until the action finishes. Cancel and Escape close the dialog even while the action runs, and its result is then ignored. Cancel does not stop an action that has already started; make `onConfirm` cancellable or idempotent if that matters.

Props (* is required):
- cancelLabel: string = "Cancel". The cancel button's label. Cancel has focus when the dialog opens.
- confirmLabel*: string. The confirm button's label: the action, not "OK" (`confirmLabel="Delete"`).
- description: ReactNode. What happens if the user confirms: `description="This can't be undone."`.
- finalFocus: RefObject<HTMLElement | null>. Where focus goes after a confirmed action closes the confirmation. Any other close (Cancel, Escape, or your app setting `open` to false) returns focus to the trigger, even after an earlier confirm. When `onConfirm` removes the trigger, point this at what replaces it (give a heading `tabIndex={-1}`): `finalFocus={headingRef}`. It can be something the action first shows, such as an Alert (with `tabIndex={-1}` too) that says the recipe is deleted, even when your new screen replaces the one this dialog is on. Show that screen before `onConfirm` finishes, and not in `startTransition`, which draws it after this dialog has closed.
- onConfirm*: () => void | Promise<void>. Runs the action. Return a promise to keep the dialog open while it runs: the confirm button shows `loading` until it settles. When it resolves the dialog closes; when it rejects (or `onConfirm` throws) the dialog stays open so the user can retry or cancel. Cancel and Escape still close it while pending, so a stuck action never traps the user, and the result is then ignored. Cancel does not stop an action that has already started; make `onConfirm` cancellable or idempotent if that matters. If the action removes the trigger (a delete), pass `finalFocus` to what replaces it, such as the next item or the page heading.
- title*: string. The question, which names the dialog: `title="Delete recipe?"`.
- tone: "primary" | "destructive" = "primary". The confirm button's color role. Use `destructive` for destructive actions.

And the props of exactly one of these; mixing them is a type error.

Controlled. A controlled ConfirmDialog: you own `open` and update it in `onOpenChange`.
- onOpenChange*: (open: boolean) => void. Called with `false` when the user cancels (Cancel or Escape) and when `onConfirm` finishes.
- open*: boolean. Whether the confirmation is open.

With trigger. An uncontrolled ConfirmDialog: `trigger` opens it.
- trigger*: ReactElement. The element that opens the confirmation, usually a Button: `trigger={<Button tone="destructive">Delete</Button>}`.
