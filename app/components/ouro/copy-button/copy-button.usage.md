# CopyButton

Generated from the source beside it and installed with it, so the two match.

A button that puts a piece of text on the clipboard: an API key, a link, a command. On a click it copies `value`, then for two seconds shows a check and says "Copied", and screen readers hear the same, politely, once. When the browser refuses, it shows a cross and "Browser blocked copying" for two seconds, with the whole of `failedMessage` ("The browser blocked copying. Select the text and copy it by hand.") as its tooltip, and screen readers hear that whole sentence once. It uses the Clipboard API, and a text selection where that is not available.

```tsx
import { CopyButton } from "@/components/ouro/copy-button/copy-button";

<CopyButton value={apiKey} label="Copy key" />
<CopyButton value={url} label="Copy link" hideLabel variant="plain" />
```

- Use `CodeBlock` instead for code or a command shown with its own copy button.

Props (* is required):
- className: string. Layout only: margins, grid placement (`ms-auto`). Appearance classes warn in development.
- copiedLabel: string = "Copied". What the button says, and screen readers hear, once the text is on the clipboard.
- failedLabel: string = "Browser blocked copying". What the button says for two seconds when the browser refused to copy: short, so the button keeps its width.
- failedMessage: string = "The browser blocked copying. Select the text and copy it by hand.", or `failedLabel` when only that is given. What screen readers hear, and the button's tooltip says while it shows `failedLabel`, when the browser refused to copy: what happened and what to do instead.
- hideLabel: boolean. Shows only the icon; the label stays the button's name for screen readers. For a corner of a code block or a field.
- label: string = "Copy". The button's label, and its name for screen readers when `hideLabel` is set.
- onCopy: ((value: string) => void). Called with the text once it is on the clipboard.
- ref: Ref<HTMLButtonElement>. Reaches the rendered element.
- size: "sm" | "md" | "lg" = "sm". Control size, as Button's.
- value*: CopyValue<MouseEvent<HTMLButtonElement>>. The text the button puts on the clipboard. A function runs inside the press with its click event and returns the text or a promise of it. Its owner reports value errors; a rejection copies nothing and resets the button. Promised values do not use the selection fallback.
- variant: "solid" | "soft" | "outline" | "plain" = "outline". Visual weight, as Button's.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.

```ts
type CopyValue<A = void> = string | ((arg: A) => string | Promise<string>);
```
