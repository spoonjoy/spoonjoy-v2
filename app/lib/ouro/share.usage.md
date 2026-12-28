# share

Generated from the source beside it and installed with it, so the two match.

Shares a link through the system's share sheet, or copies it where there is none, and says which happened. Call it from a click: browsers open the share sheet only for one. It never throws.

```tsx
import { share } from "@/lib/ouro/share";

const result = await share({ url: location.href, title: document.title });
if (result === "copied") toast("Link copied");
```

- Use `ShareButton` instead for the whole button, with its "Link copied" confirmation.

Parameters (* is required):
- data*: ShareContent

Returns `Promise<ShareResult>`.

```ts
interface ShareContent {
  /** The address to share. */
  url: string;
  /** A title for it, where the receiving app takes one. */
  title?: string | undefined;
  /** A line about it, where the receiving app takes one. */
  text?: string | undefined;
}
type ShareResult = "shared" | "copied" | "cancelled" | "failed";
```

# canShare

Whether the browser has a share sheet for this data: most phones and Safari do, most desktop browsers do not.

```tsx
import { canShare } from "@/lib/ouro/share";

const label = canShare({ url }) ? "Share" : "Copy link";
```

Parameters (* is required):
- data*: ShareContent

Returns `boolean`.

```ts
interface ShareContent {
  /** The address to share. */
  url: string;
  /** A title for it, where the receiving app takes one. */
  title?: string | undefined;
  /** A line about it, where the receiving app takes one. */
  text?: string | undefined;
}
```

# copyText

Puts text on the clipboard: through the Clipboard API, or a text selection where the page may not use it (plain http, an older browser). Resolves whether it worked; never throws.

```tsx
import { copyText } from "@/lib/ouro/share";

if (await copyText(url)) toast("Link copied");
```

Parameters (* is required):
- text*: string

Returns `Promise<boolean>`.
