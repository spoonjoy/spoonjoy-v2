export { drawScrollThumbs, scrollThumbsRef, scrollOwed };

/** The thumb's look: the muted foreground at half strength, as a capsule, and the system's text colour in forced colours. */
const scrollThumbClass = "pointer-events-none absolute rounded-full bg-muted-foreground opacity-50 forced-colors:bg-[CanvasText]";

// The thumb's thickness, its inset from the scroller's edges, and its shortest length, in CSS px.
const thickness = 4;
const inset = 2;
const shortest = 24;
// The longest a thumb waits for its surface to settle before it first shows, in ms, so a list streaming from the start
// still shows one.
const settleLimit = 500;
// The longest a thumb waits for a scroll its surface says is still to come, in ms, so one that never comes still shows it.
const owedLimit = 2000;

/**
 * The attribute a scroller carries while its first scroll is still to come, as a MessageList whose find opens at its
 * match does while the find's code loads and until the match is in view. Its scroll thumbs don't first show until the
 * attribute goes, or two seconds pass, so a thumb is never drawn at the place the surface is about to leave.
 *
 * @example
 * scroller.setAttribute(scrollOwed, "");
 * @claim "Its scroll thumbs don't first show until the attribute goes" registry/ouro/lib/ouro/scroll-thumb.test.ts verify:testExists(registry/ouro/lib/ouro/scroll-thumb.test.ts::drawScrollThumbs > waits for a scroll its surface says is still to come before its thumb first shows)
 * @claim "or two seconds pass" registry/ouro/lib/ouro/scroll-thumb.test.ts verify:testExists(registry/ouro/lib/ouro/scroll-thumb.test.ts::drawScrollThumbs > still shows its thumb when a scroll its surface said was to come never does)
 * @internal
 */
const scrollOwed = "data-ouro-scroll-owed";

/**
 * Draws Ouro's scroll thumbs beside an Ouro scroll surface, so a person can see that it scrolls, how much it hides and
 * where they are in it, where the browser shows them nothing: a macOS, iOS or Android overlay scrollbar takes no room
 * and draws nothing while the page is still, and a scroller with `scrollbar-width: none` has none at all.
 *
 * A thumb shows on each axis that scrolls (`auto` or `scroll` overflow with more than a pixel hidden) and has no
 * scrollbar of the browser's taking room, so a classic scrollbar (Windows, or macOS set to always show them) stands
 * alone. It sits just inside the scroller's inline-end edge (its bottom edge across), its track clear of the nearest rounded corners, as
 * long as the share of the content in view and no shorter than 24px, and moves as the content scrolls, right to left too.
 *
 * The thumbs are elements after the scroller in its parent, placed against their containing block, so they never
 * scroll with the content or add to it. Each is `aria-hidden` and marked `data-ouro-scroll-affordance`. They measure
 * only when the browser reports a resize, after its layout, never while React commits; a scroll reads only how far
 * the content is scrolled and moves each thumb with a translation, with no layout, written once every scroll listener
 * has run and before that frame is drawn, which the thumb folds into its place when the scroll ends, so nothing at rest
 * holds a compositing layer. A thumb first shows once a whole frame has passed with no resize or new child, or after
 * half a second of them, placed from the scroll then, so a surface that scrolls itself before its first frame (as TimeGrid opens at now) never shows
 * its thumb at the top first, and one whose content settles over its first frames (as MessageList lays out its rows) never
 * shows it on the way. A surface whose first scroll is still to come marks itself with `scrollOwed`, and its thumbs wait
 * for that too. Returns the function that stops them and takes them away.
 *
 * Internal: Ouro UI's scroll surfaces call it; apps don't need to.
 *
 * @example
 * useLayoutEffect(() => drawScrollThumbs(viewportRef.current!), []);
 * @claim "A thumb shows on each axis that scrolls" registry/ouro/lib/ouro/scroll-thumb.test.ts verify:testExists(registry/ouro/lib/ouro/scroll-thumb.test.ts::drawScrollThumbs > shows a thumb on each axis that scrolls, sized by the share in view and placed by the scroll)
 * @claim "so a classic scrollbar (Windows, or macOS set to always show them) stands alone" registry/ouro/lib/ouro/scroll-thumb.test.ts verify:testExists(registry/ouro/lib/ouro/scroll-thumb.test.ts::drawScrollThumbs > draws none beside a scrollbar of the browser's that takes room, and none where nothing scrolls)
 * @claim "its track clear of the nearest rounded corners" registry/ouro/lib/ouro/scroll-thumb.test.ts verify:testExists(registry/ouro/lib/ouro/scroll-thumb.test.ts::drawScrollThumbs > keeps its track clear of the rounded corners of the nearest box around the scroller that has them)
 * @claim "Each is `aria-hidden` and marked `data-ouro-scroll-affordance`." registry/ouro/lib/ouro/scroll-thumb.test.ts verify:testExists(registry/ouro/lib/ouro/scroll-thumb.test.ts::drawScrollThumbs > shows a thumb on each axis that scrolls, sized by the share in view and placed by the scroll)
 * @claim "written once every scroll listener has run and before that frame is drawn" registry/ouro/lib/ouro/scroll-thumb.test.ts verify:testExists(registry/ouro/lib/ouro/scroll-thumb.test.ts::drawScrollThumbs > writes nothing in a scroll listener, so a surface's own listener after it reads the scroll position with no style to recompute)
 * @claim "They measure only when the browser reports a resize" registry/ouro/lib/ouro/scroll-thumb.test.ts verify:testExists(registry/ouro/lib/ouro/scroll-thumb.test.ts::drawScrollThumbs > moves the thumb of a thousand-row list in the frame it scrolls in, reading only how far it is scrolled)
 * @claim "and one whose content settles over its first frames (as MessageList lays out its rows) never shows it on the way" registry/ouro/lib/ouro/scroll-thumb.test.ts verify:testExists(registry/ouro/lib/ouro/scroll-thumb.test.ts::drawScrollThumbs > never draws a thumb on the way while the surface's content settles over its first frames)
 * @claim "so a surface that scrolls itself before its first frame (as TimeGrid opens at now) never shows its thumb at the top first" registry/ouro/lib/ouro/scroll-thumb.test.ts verify:testExists(registry/ouro/lib/ouro/scroll-thumb.test.ts::drawScrollThumbs > never draws a thumb where the scroll isn't, when the surface scrolls itself before its first frame is drawn)
 * @claim "no shorter than 24px" registry/ouro/lib/ouro/scroll-thumb.test.ts verify:testExists(registry/ouro/lib/ouro/scroll-thumb.test.ts::drawScrollThumbs > keeps a long scroll's thumb at least 24px long)
 * @claim "right to left too" registry/ouro/lib/ouro/scroll-thumb.test.ts verify:testExists(registry/ouro/lib/ouro/scroll-thumb.test.ts::drawScrollThumbs > sits on the inline-end edge and runs from the inline start, right to left too)
 * @claim "so they never scroll with the content or add to it" registry/ouro/lib/ouro/scroll-thumb.test.ts verify:testExists(registry/ouro/lib/ouro/scroll-thumb.test.ts::drawScrollThumbs > follows content that changes, adds nothing to it, and takes the thumbs away when stopped)
 * @claim "a macOS, iOS or Android overlay scrollbar takes no room" https://developer.mozilla.org/en-US/docs/Web/CSS/scrollbar-gutter verify:urlOk(https://developer.mozilla.org/en-US/docs/Web/CSS/scrollbar-gutter)
 */
function drawScrollThumbs(scroller: HTMLElement): () => void {
  const axes = ["y", "x"] as const;
  const thumbs = {} as Record<(typeof axes)[number], HTMLElement>;
  for (const axis of axes) {
    thumbs[axis] = Object.assign(document.createElement("span"), { className: scrollThumbClass, hidden: true, ariaHidden: "true" });
    Object.assign(thumbs[axis].dataset, { slot: "scroll-thumb", ouroScrollAffordance: axis });
  }
  scroller.after(thumbs.y, thumbs.x);
  // What a scroll needs, measured after layout, by axis: how far the content scrolls, how far the thumb travels, whether
  // it travels from the end (across a right-to-left scroller), where its track starts, and how far along it the thumb's
  // own place was last set.
  const travel = { y: [0, 0, false, 0, 0], x: [0, 0, false, 0, 0] } as Record<(typeof axes)[number], [number, number, boolean, number, number]>;
  const along = (axis: (typeof axes)[number]) => {
    const [hidden, distance, reverse] = travel[axis];
    const done = Math.min(1, Math.abs(axis === "y" ? scroller.scrollTop : scroller.scrollLeft) / hidden);
    return distance * (reverse ? 1 - done : done);
  };
  // A scroll reads only its offsets and moves each thumb with a translation, which needs no layout. Scroll events come
  // before the frame's animation callbacks, so writing there moves the thumb in the frame it scrolls in, and a surface's
  // own scroll listener after this one reads the scroll position with no style change to work out first: in WebKit one
  // made first put MessageList's place-keeping out of step with the browser's own scroll anchoring (#5486).
  let drawing = 0;
  let ended = false;
  const draw = (end: boolean) => () => {
    ended ||= end;
    drawing ||= requestAnimationFrame(() => {
      drawing = 0;
      if (ended) rest();
      else move();
      ended = false;
    });
  };
  const move = () => {
    for (const axis of axes) {
      // Stryker disable next-line ConditionalExpression: a hidden thumb draws nothing, whatever its translation.
      if (thumbs[axis].hidden) continue;
      const by = along(axis) - travel[axis][4];
      thumbs[axis].style.translate = axis === "y" ? `0 ${by}px` : `${by}px 0`;
    }
  };
  // Once the scroll ends, each thumb takes its place for good and lets go of the translation, so nothing at rest holds a
  // compositing layer.
  const rest = () => {
    for (const axis of axes) {
      if (thumbs[axis].hidden) continue;
      const at = (travel[axis][4] = along(axis));
      thumbs[axis].style[axis === "y" ? "top" : "left"] = `${travel[axis][3] + at}px`;
      thumbs[axis].style.translate = "";
    }
  };
  // A surface settles over its first frames: it can scroll itself after the first measure and before its first frame is
  // drawn (TimeGrid opens at now in its own resize report, which comes after the thumbs', and its scroll event comes only
  // in the next frame), and its content can keep changing size as it lays out (MessageList's window of rows). So the
  // thumbs show first once a whole frame has passed with no resize report or new child, or once `settleLimit` has passed
  // for a list that streams from the start: placed then, from the scroll as it is by that frame, they are never drawn
  // where the surface was still on its way from.
  let placed = false;
  let placing = 0;
  let stirred: boolean | undefined;
  let since = 0;
  const settle = (now: number) => {
    // Stryker disable next-line EqualityOperator: no frame lands exactly on the limit.
    const owed = scroller.hasAttribute(scrollOwed) && now - since < owedLimit;
    // Stryker disable next-line EqualityOperator: no frame lands exactly on the limit.
    if (owed || (stirred && now - since < settleLimit)) {
      stirred = false;
      placing = requestAnimationFrame(settle);
      return;
    }
    placed = true;
    for (const axis of axes) thumbs[axis].hidden = !shows[axis];
    rest();
  };
  // Something moved on the surface: until its thumbs first show, they wait for a frame with nothing more. The wait is
  // asked for once, and `placing` keeps its frame after, so once they show a stir asks for nothing.
  const stir = () => {
    stirred = true;
    if (placing) return;
    since = performance.now();
    placing = requestAnimationFrame(settle);
  };
  // Whether each axis shows a thumb, as the last measure found: written by every measure before the frame that reads it.
  const shows = {} as Record<(typeof axes)[number], boolean>;
  // Sizes each thumb and sets where it rests at the start of the scroll. Called only from the resize observer, after layout.
  const measure = () => {
    const style = getComputedStyle(scroller);
    // The thumbs are the scroller's siblings, placed against the same box as it, so its offset is theirs: from the
    // padding box of a positioned box around them, as it is scrolled, or from the page where there is none.
    const left = scroller.offsetLeft + scroller.clientLeft;
    const top = scroller.offsetTop + scroller.clientTop;
    const rtl = style.direction === "rtl";
    // The track keeps clear of the rounded corners of the scroller, or of the nearest box around it that has them, as a
    // native scroll track does: the computed radius's first value, the top start corner's, stands for its corners.
    let corner = 0;
    for (let each: Element | null = scroller; each && !corner; each = each.parentElement) corner = parseFloat(getComputedStyle(each).borderRadius);
    for (const axis of axes) {
      const element = thumbs[axis];
      const down = axis === "y";
      const client = down ? scroller.clientHeight : scroller.clientWidth;
      const hidden = (down ? scroller.scrollHeight : scroller.scrollWidth) - client;
      // A scrollbar of the browser's that takes room is the box across that axis less its client area and borders.
      // Stryker disable next-line all: headless Chromium, where mutation testing runs, hides every scrollbar, so none takes room there; WebKit's test pins this with a scrollbar that takes room.
      const borders = down ? parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth) : parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
      // Stryker disable next-line all: as above.
      const native = (down ? scroller.offsetWidth - scroller.clientWidth : scroller.offsetHeight - scroller.clientHeight) - borders > 0.5;
      // A one pixel threshold only absorbs rounding.
      // Stryker disable next-line EqualityOperator: no test content is exactly one pixel longer than its box.
      shows[axis] = hidden > 1 && /auto|scroll/.test(down ? style.overflowY : style.overflowX) && !native;
      element.hidden = !shows[axis] || !placed;
      // Stryker disable next-line ConditionalExpression: a hidden thumb's size and travel are never read, since a scroll and its end skip it, and the hidden attribute keeps it out of view whatever its style says.
      if (!shows[axis]) continue;
      const end = Math.max(inset, Math.min(corner || 0, client / 4));
      const track = client - end * 2;
      // Whole pixels, so content that grows under the thumb moves it a pixel at a time, never by a fraction.
      const length = Math.round(Math.min(track, Math.max(track * (client / (client + hidden)), shortest)));
      const x = down ? (rtl ? left + inset : left + scroller.clientWidth - inset - thickness) : left + end;
      const y = down ? top + end : top + scroller.clientHeight - inset - thickness;
      travel[axis] = [hidden, track - length, !down && rtl, down ? y : x, 0];
      element.style.cssText = `left:${x}px;top:${y}px;width:${down ? thickness : length}px;height:${down ? length : thickness}px`;
    }
    rest();
    stir();
  };
  // The scroller resizes with its parent, its content changes size as children grow or come and go, and its place in
  // the containing block moves with its parent. A resize report comes after the browser's layout and before it paints,
  // so the thumbs are measured from a layout already done, in the frame that shows the change. Content that streams into
  // a child reports through that child's size, so nothing below the scroller's own children is watched. A child can
  // come from another observer's callback, mid-delivery, where a box observed afresh at or above the depth being
  // delivered is skipped with a loop error, so new children are observed a frame later, once for a burst. The scroller's
  // own padding changes its content box, and a child's padding only its border box (MessageList's room for a floating
  // foot), so the scroller is watched by its content box and the rest by their border boxes (#5815).
  const resize = new ResizeObserver(measure);
  let frame = 0;
  const observe = () => {
    frame = 0;
    // Stryker disable next-line CallExpression: observing the same boxes again only adds the new children; a child taken away and left observed reports for a box no thumb reads.
    resize.disconnect();
    for (const box of [scroller, scroller.parentElement!, ...scroller.children]) resize.observe(box, box === scroller ? {} : { box: "border-box" });
  };
  const children = new MutationObserver(() => {
    stir();
    frame ||= requestAnimationFrame(observe);
  });
  observe();
  children.observe(scroller, { childList: true });
  const scrolled = draw(false);
  const stopped = draw(true);
  // Stryker disable next-line ObjectLiteral,BooleanLiteral: passive only tells the browser the listener never cancels the scroll, which none does.
  scroller.addEventListener("scroll", scrolled, { passive: true });
  scroller.addEventListener("scrollend", stopped);
  return () => {
    resize.disconnect();
    children.disconnect();
    scroller.removeEventListener("scroll", scrolled);
    scroller.removeEventListener("scrollend", stopped);
    cancelAnimationFrame(frame);
    cancelAnimationFrame(drawing);
    cancelAnimationFrame(placing);
    thumbs.y.remove();
    thumbs.x.remove();
  };
}

/**
 * `drawScrollThumbs` as a ref: pass it to an Ouro scroll surface's element, and React 19 stops the thumbs when the
 * element goes.
 *
 * Internal: Ouro UI's scroll surfaces use it; apps don't need to.
 *
 * @example
 * <BaseSelect.List ref={scrollThumbsRef} className="overflow-y-auto" />
 * @claim "and React 19 stops the thumbs when the element goes" registry/ouro/lib/ouro/scroll-thumb.test.ts verify:testExists(registry/ouro/lib/ouro/scroll-thumb.test.ts::scrollThumbsRef > draws the thumbs for the element it is given, and takes them away when React lets it go)
 */
function scrollThumbsRef(element: HTMLElement | null): (() => void) | undefined {
  return element ? drawScrollThumbs(element) : undefined;
}
