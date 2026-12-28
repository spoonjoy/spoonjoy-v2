# SyncStatus

Generated from the source beside it and installed with it, so the two match.

One line that says where the person's changes are: Saved, Saving…, Offline (kept on this device) or Not saved (the server refused the changes), each with its icon, and Retry while there is a problem. Screen readers hear it only when a problem starts and when it clears, so every save is not narrated. It keeps the height of its longest state, so a change never moves the page. When Retry goes away while it has focus (the save it started is under way), focus moves to the status line, so the person stays where they were rather than at the top of the page.

```tsx
import { SyncStatus } from "@/components/ouro/sync-status/sync-status";

<SyncStatus status={navigator.onLine ? (pending ? "saving" : "saved") : "offline"} onRetry={flush} />
```

- Use `toast()` instead to confirm a single action, and `Alert` for a problem that blocks the page.

Pass `queue` to show the writes that wait to be sent while the connection is away: the line counts them and a list of pending items sits under it, each with Cancel when `onCancel` is given. The app's data layer stores and sends the writes, including across a reload.

Props (* is required):
- className: string. Layout only: margins, placement (`mt-3`). Appearance classes warn in development.
- labels: SyncStatusLabels. The words for each state.
- onCancel: ((id: string) => void). Adds a Cancel button to the waiting writes and is called with the write's `id`. The app drops the write from its queue.
- onRetry: (() => void). Shows Retry while `offline` or `error`, and is called when it is pressed.
- queue: readonly QueuedWrite[]. The writes that wait to be sent, which the app's data layer stores and sends. They show as a count in the line and as a list of pending items under it, and the root carries `data-ouro-queued` with the count, so an agent reads the same queue the person sees.
- ref: Ref<HTMLDivElement>. Reaches the rendered element.
- status*: "error" | "saved" | "saving" | "offline". `saved` once changes reached the server, `saving` while they travel, `offline` while they wait on this device, `error` when the server refused them.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.

```ts
interface QueuedWrite {
  /** Names the write to `onCancel`. Unique within the queue. */
  id: string;
  /** What the write does, in the person's words (`Rename trail`). */
  label: string;
}
interface SyncStatusLabels {
  /** Once changes reached the server. @default "Saved" */
  saved?: string | undefined;
  /** While changes travel. @default "Saving…" */
  saving?: string | undefined;
  /** While changes wait on this device. @default "Offline: changes are kept on this device" */
  offline?: string | undefined;
  /** When the server refused the changes. @default "Not saved: the server refused the changes" */
  error?: string | undefined;
  /** The retry button's label. @default "Retry" */
  retry?: string | undefined;
  /** How many writes wait, with `{count}` where the number goes. @default "{count} waiting" */
  waiting?: string | undefined;
  /** A waiting write's cancel button, which also names the write. @default "Cancel" */
  cancel?: string | undefined;
}
```
