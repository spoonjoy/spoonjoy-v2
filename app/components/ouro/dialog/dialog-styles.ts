export { dialogSizes, dialogSizeWarning, guardDialogFocusListeners };
export type { DialogSize };

// Value lists and dev-message helpers shared by Dialog and its parts, apart from the
// components so each component file exports only components (React Fast Refresh). The
// export list comes first because the shadcn CLI drops comments before a file's first statement.

/**
 * A centered dialog's width. By default (`auto`) it fits its content and the screen: at least 32rem, so a form or a short
 * question keeps a comfortable width, and at most 70% of the screen, from 40rem up to 56rem, so a gallery or a table grows
 * on a big screen. Running text (paragraphs, headings, list items, labels, `Text`) counts as at most a readable 65ch, so
 * text alone does not widen the dialog. Beside a table or a gallery that does, stacked text fills the dialog's width; text in
 * a row, and text with a width or side margin of its own, keeps its measure. Bare text in a `div` measures as one long
 * line, so put prose in a `<p>`. `xl` (56rem), `2xl` (72rem) and
 * `full` (the viewport) raise the cap for wide content. `sm` (24rem), `md` (32rem) and `lg` (40rem) pin a fixed width
 * whatever the content. Every size narrows to the viewport less its 1rem margins (or the safe area).
 *
 * @claim "By default (`auto`) it fits" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::centered dialog > fits size %s to its content, from 32rem up to %ipx)
 * @claim "By default (`auto`) it fits" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::centered dialog > follows the screen by default: a wide table makes it %ipx wide on a %ipx screen)
 * @claim "Running text (paragraphs, headings, list" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::centered dialog > keeps running text at a readable 65ch in size %s, so text alone does not widen it)
 * @claim "Running text (paragraphs, headings, list" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::centered dialog > lets the app's own max-width class on a paragraph win over the 65ch measure)
 * @claim "Beside a table or a gallery that" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::centered dialog > fills the dialog's width with running text beside a wide table in size %s)
 * @claim "Beside a table or a gallery that" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::centered dialog > keeps text in a row, and text with its own width or side margin, at its measure beside a wide table)
 * @claim "`xl` (56rem), `2xl` (72rem) and" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::centered dialog > caps size %s at %ipx wide)
 * @claim "`sm` (24rem), `md` (32rem) and" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::centered dialog > keeps size %s at %ipx whatever the content)
 * @claim "Every size narrows to the viewport" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::centered dialog > keeps size %s inside a 390px phone's 16px margins when presentation is dialog)
 */
type DialogSize = "auto" | "sm" | "md" | "lg" | "xl" | "2xl" | "full";

/**
 * The seven sizes, for checking a `size` prop. Shared with `Dialog`.
 *
 * @internal
 * @claim "The seven sizes, for checking a" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::Dialog parts > renders the auto DialogPopup for a size that is not one of Ouro UI's, and warns once with the fix)
 */
const dialogSizes: readonly DialogSize[] = ["auto", "sm", "md", "lg", "xl", "2xl", "full"];

/**
 * The dev message for a size that is not one of {@link dialogSizes}. Development only.
 *
 * @internal
 */
function dialogSizeWarning(size: string, fix: string): readonly [string, string] {
  return [`size="${size}" is not a size; use ${dialogSizes.map((name) => `"${name}"`).join(", ")}`, fix];
}

const isCapture = (options?: boolean | AddEventListenerOptions): boolean => (typeof options === "boolean" ? options : Boolean(options?.capture));

/**
 * Keeps Base UI's focus manager from reading styles on a dialog popup for nothing: its bubbling `focusin` listener
 * (dead under the popup's own focus restore) is left off, and its bubbling `focusout` listener is skipped while
 * the popup is closing. Capture listeners and an open popup's `focusout` are left as they are. Returns the undo.
 * @internal
 */
function guardDialogFocusListeners(popup: HTMLElement): () => void {
  const ownAdd = Object.getOwnPropertyDescriptor(popup, "addEventListener");
  const ownRemove = Object.getOwnPropertyDescriptor(popup, "removeEventListener");
  const nativeAdd = popup.addEventListener.bind(popup);
  const nativeRemove = popup.removeEventListener.bind(popup);
  const skipped = new WeakSet<EventListenerOrEventListenerObject>();
  const wrapped = new WeakMap<EventListenerOrEventListenerObject, EventListener>();
  popup.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) => {
    if (!listener) return;
    if (isCapture(options)) return nativeAdd(type, listener, options);
    if (type === "focusin") return void skipped.add(listener);
    if (type !== "focusout") return nativeAdd(type, listener, options);
    let guarded = wrapped.get(listener);
    if (!guarded) {
      guarded = (event: Event) => {
        if (popup.hasAttribute("data-closed") || popup.hasAttribute("data-ending-style")) return;
        if (typeof listener === "function") listener.call(popup, event);
        else listener.handleEvent(event);
      };
      wrapped.set(listener, guarded);
    }
    return nativeAdd(type, guarded, options);
  }) as typeof popup.addEventListener;
  popup.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) => {
    if (!listener) return;
    if (isCapture(options)) return nativeRemove(type, listener, options);
    if (type === "focusin" && skipped.delete(listener)) return;
    return nativeRemove(type, type === "focusout" ? (wrapped.get(listener) ?? listener) : listener, options);
  }) as typeof popup.removeEventListener;
  return () => {
    if (ownAdd) Object.defineProperty(popup, "addEventListener", ownAdd);
    else delete (popup as { addEventListener?: unknown }).addEventListener;
    if (ownRemove) Object.defineProperty(popup, "removeEventListener", ownRemove);
    else delete (popup as { removeEventListener?: unknown }).removeEventListener;
  };
}
