export { fillWidenedText };

// The running text a dialog caps at 65ch, without labels and legends: a wider label is a wider click target.
const running = "p,h1,h2,h3,h4,h5,h6,li,dt,dd,blockquote,figcaption,[data-ouro=text],[data-ouro-text]";
const mark = "data-ouro-fill";

/** Whether only the cap stops `text` from spanning the element that lays it out. */
function spans(text: HTMLElement): boolean {
  // Neither an unboxed parent nor an inline one has a width of its own.
  let parent = text.parentElement!;
  while (["contents", "inline"].includes(getComputedStyle(parent).display)) parent = parent.parentElement!;
  const style = getComputedStyle(text);
  // Text placed over a picture is sized by its insets.
  if (["absolute", "fixed"].includes(style.position)) return false;
  // The width as set, because the cap hides one wider than itself. A browser without computedStyleMap cannot say.
  if ("computedStyleMap" in text && !["auto", "100%"].includes(String(text.computedStyleMap().get("width")))) return false;
  const box = getComputedStyle(parent);
  const row = box.display.includes("flex") && box.flexDirection.startsWith("row");
  if (row || text.offsetWidth === 0 || parseFloat(style.marginInlineStart) !== 0 || parseFloat(style.marginInlineEnd) !== 0) return false;
  const inner = parent.clientWidth - parseFloat(box.paddingInlineStart) - parseFloat(box.paddingInlineEnd);
  // offsetWidth and clientWidth are whole pixels. The fixed sizes have no cap, so this is NaN there and marks nothing.
  return text.offsetWidth >= Math.min(inner, parseFloat(style.maxWidth)) - 1;
}

/**
 * Marks the running text in a dialog that should fill it with `data-ouro-fill`. The dialog caps text at 65ch so a long
 * line does not widen it, and CSS cannot lift that cap only once a table has: a `min-width: 100%` does, but it would push
 * a row's other items out and beat a width the app set. So only text that would span its container anyway is marked, by
 * its layout and not its class names. Text left unmarked keeps the cap.
 *
 * @claim "The dialog caps text at 65ch so a long line does not widen it" registry/ouro/components/ouro/dialog/dialog-parts.tsx verify:fileLine(registry/ouro/components/ouro/dialog/dialog-parts.tsx, /:max-w-\[65ch\]/)
 *
 * @internal
 */
function fillWidenedText(popup: HTMLElement): () => void {
  const fill = () => {
    // A closed dialog lays nothing out, and measuring one that is closing would hold up the frame that shows the press.
    // Either opens with the marks it had, and opening it measures again.
    if (popup.hidden || popup.hasAttribute("data-closed")) return;
    const texts = [...popup.querySelectorAll<HTMLElement>(running)];
    // With the dialog's own cap off, a max-width is the app's. Reading it lays nothing out, so no scroll position moves.
    for (const text of texts) text.setAttribute(mark, "measuring");
    const free = texts.filter((text) => getComputedStyle(text).maxWidth === "none");
    for (const text of texts) text.removeAttribute(mark);
    for (const text of free.filter(spans)) text.setAttribute(mark, "");
  };
  let frame = 0;
  // One measurement a frame, however much changed. A size change waits for the next one, because filling text changes the
  // heights that ResizeObserver reports.
  const refill = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(fill);
  };
  fill();
  const changes = new MutationObserver((records) => {
    if (records.some(({ attributeName }) => attributeName !== mark)) refill();
  });
  changes.observe(popup, { subtree: true, childList: true, characterData: true, attributes: true });
  // A wider dialog can turn a stack in it into a row, and so can a breakpoint in one that keeps its width.
  const size = new ResizeObserver(refill);
  size.observe(popup);
  window.addEventListener("resize", refill);
  // A pane in it that animated to a new width, or that a picture beside it made narrower. A load does not bubble.
  popup.addEventListener("transitionend", refill);
  popup.addEventListener("load", refill, true);
  return () => {
    changes.disconnect();
    size.disconnect();
    window.removeEventListener("resize", refill);
    popup.removeEventListener("transitionend", refill);
    popup.removeEventListener("load", refill, true);
    cancelAnimationFrame(frame);
  };
}
