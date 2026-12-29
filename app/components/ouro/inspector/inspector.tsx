"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type JSX } from "react";
import { createPortal } from "react-dom";
import { Button } from "~/components/ouro/button/button";
import { actionsClass, frameClass, isPartOf, itemFor, labelClass, layerClass, linkClass, listClass, outlineClass, outlinesClass, pillClass, scanClass, statusClass, tagClass } from "~/components/ouro/inspector/inspector-styles";
import { Sheet } from "~/components/ouro/sheet/sheet";
import { squircleCorner, splitCornerRadii } from "~/lib/ouro/squircle-curve";
import { useDevWarnings } from "~/lib/ouro/use-dev-messages";
import { useReducedMotion } from "~/lib/ouro/use-reduced-motion";

/** Props for {@link Inspector}. */
export interface InspectorProps {
  /**
   * Whether X-ray is on: outlines over every Ouro component, and the bar with the list. Pair it with `onOpenChange`.
   *
   * @claim "Whether X-ray is on: outlines over" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > outlines every Ouro component on the page, each tagged with its item and linked to its docs)
   */
  open: boolean;
  /** Called with `false` when the person closes X-ray (its Close button, or Escape). */
  onOpenChange: (open: boolean) => void;
  /**
   * The address of an item's docs page, from its registry name, where each tag and the list link.
   * Without it they link to Ouro's public docs, `https://ui.ouroboros.bot/docs/<item>/`.
   * @claim "The address of an item's docs" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > outlines every Ouro component on the page, each tagged with its item and linked to its docs)
   */
  docsHref?: ((item: string) => string) | undefined;
  /** The address of the source that renders a component, if you publish it: the list shows a Source link where this returns one. */
  sourceHref?: ((item: string, element: Element) => string | undefined) | undefined;
  /** What X-ray is called, on its bar and as its list's title. Translate it here. @default "X-ray" */
  label?: string | undefined;
  /**
   * A registry item to point out, such as `"button"`: X-ray scrolls the first one in the page's `main` (or else the first anywhere) to the middle of the screen (at once with reduced motion) and draws its outline stronger, with its tag placed first. If that would scroll the control that opened X-ray off the screen, it scrolls only as far as keeps that control in view, and leaves the page where it is when the item already shows. Its bar says which item it shows, or that the page has none, and points one out when it appears.
   *
   * @claim "A registry item to point out" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > points out the spotlit item: scrolls the first one into view, draws its outline stronger and names it on the bar)
   * @claim "A registry item to point out" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > scrolls to the spotlit item at once with reduced motion)
   * @claim "A registry item to point out" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > prefers the first spotlit item in the page's main content to one in its header)
   * @claim "A registry item to point out" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector geometry > places the spotlit component's tag first, so it takes the best place)
   * @claim "Its bar says which item it" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > says when the page has no spotlit item, and points one out when it appears)
   */
  spotlight?: string | undefined;
  /**
   * Also outline the page's own controls (buttons, links, fields, checkboxes, switches, tabs and menu items outside Ouro components), whichever library draws them.
   * A tag says the control's role and accessible name, and the action it is bound to (its `data-ax-action`) where it has one; it is a plain label, since the control is not an Ouro item.
   * Use it on a page of another library's components, or to see which controls an agent's actions reach. Leave it off to outline Ouro components only.
   * @default false
   * @claim "Also outline the page's own controls" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > outlines a page's own controls by role and accessible name, with the action each is bound to, only when controls is set)
   */
  controls?: boolean | undefined;

  /** Not a prop. Ouro UI uses `open` with `onOpenChange`: `<Inspector open={xray} onOpenChange={setXray}>`. */
  isOpen?: { 'Use <Inspector open={xray} onOpenChange={setXray}>': never };
  /** Not a prop. `onOpenChange` gets `false` when X-ray closes: `onOpenChange={setXray}`. */
  onClose?: { 'Use onOpenChange={setXray}': never };
}

/** One component X-ray found: its root element, its registry item, and a key that stays with the element. */
interface Found {
  key: number;
  item: string;
  element: Element;
  /** For a control the page draws itself: its role, accessible name and the AX action it is bound to. */
  control?: { role: string; name: string; action: string | null };
}

const keys = new WeakMap<Element, number>();
let lastKey = 0;
const keyOf = (element: Element) => {
  let key = keys.get(element);
  if (key === undefined) {
    key = ++lastKey;
    keys.set(element, key);
  }
  return key;
};

/** Whatever a modal dialog shuts off from the page while it is open: Base UI hides it from assistive technology, or makes it inert. */
const shutOff = '[aria-hidden="true"], [inert]';

/** The invisible backdrop Base UI lays over the page under a modal overlay, to catch a press outside it. Ouro's own backdrops carry a `data-ouro` name. */
const catcher = '[role="presentation"][data-base-ui-inert]:not([data-ouro])';

/**
 * Whether a modal dialog is open in front of the page, so what it shuts off is out of reach: X-ray's
 * own layer is shut off with the page, by a dialog whose portal holds Base UI's backdrop (a modal
 * one; X-ray's own list aside). A popover leaves the page alone, and so does an open combobox list.
 */
const modalOpen = (own: Element) =>
  !!own.closest(shutOff) &&
  [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].some(
    (dialog) => !dialog.closest(shutOff) && !dialog.querySelector("[data-ouro-inspector-list]") && !!dialog.closest('[data-ouro$="-portal"]')?.querySelector(catcher),
  );

/**
 * Whether a person can see an element: it and everything around it are rendered, not `visibility: hidden`, and not fully transparent.
 * @claim "Whether a person can see an element" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > does not outline a component no one can see, and outlines it while hover or focus shows it)
 */
const seen = (element: Element) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true });

/**
 * The box a component shows on the screen: its own, or, where its own box has no area (a fixed
 * region its content is placed in, as a Toaster's is), the box its visible content fills, leaving
 * out a visually hidden child (`sr-only`, one pixel square). `null` while nothing in it shows, as in
 * a Toaster with no toast.
 * @claim "where its own box has no area" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector geometry > outlines a component whose own box has no area by the box its visible content fills, and not at all while nothing in it shows)
 * @claim "`null` while nothing in it shows" test/inspector-toaster.test.tsx verify:testExists(test/inspector-toaster.test.tsx::Inspector over a Toaster > outlines a Toaster only while it shows a toast, around its toasts)
 */
function shownBox(element: Element): DOMRect | null {
  const box = element.getBoundingClientRect();
  if (box.width > 0 && box.height > 0) return box;
  // Stryker disable next-line ArrayDeclaration: anything put in place of a child with nothing showing has no width or height, so the filter after it drops it as it drops nothing.
  const inside = [...element.children].filter(seen).flatMap((child) => shownBox(child) ?? []).filter((inner) => inner.width > 1 || inner.height > 1);
  // Stryker disable next-line ConditionalExpression: with nothing inside, the box below spans from +Infinity to -Infinity, and every caller drops a box that small.
  if (inside.length === 0) return null;
  const left = Math.min(...inside.map((inner) => inner.left));
  const top = Math.min(...inside.map((inner) => inner.top));
  return new DOMRect(left, top, Math.max(...inside.map((inner) => inner.right)) - left, Math.max(...inside.map((inner) => inner.bottom)) - top);
}

// A box rounded to whole pixels, so an edge drawn at its crisp `+0.5` offset lands on a device
// pixel's centre instead of straddling a row or column by whatever fraction the layout left the
// box at and blurring onto a line of text beside it (ourostack/ouro-ui#3361).
function pixelSnapped(box: DOMRect): DOMRect {
  const left = Math.round(box.left);
  const top = Math.round(box.top);
  return new DOMRect(left, top, Math.round(box.right) - left, Math.round(box.bottom) - top);
}

/**
 * Every visible Ouro component root in the page, in document order, but X-ray's own, one behind an
 * open dialog, one no one can see (fully transparent, as an action shown only on hover is until
 * then, or with nothing in it showing), and a part's root inside its own component (a Radio in its
 * RadioGroup counts once).
 * @claim "Every visible Ouro component root in" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > outlines every Ouro component on the page, each tagged with its item and linked to its docs)
 * @claim "Every visible Ouro component root in" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > does not outline itself, an overlay's wrappers, a hidden component or a part apart from its component)
 * @claim "one no one can see" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > does not outline a component no one can see, and outlines it while hover or focus shows it)
 * @claim "or with nothing in it showing" test/inspector-toaster.test.tsx verify:testExists(test/inspector-toaster.test.tsx::Inspector over a Toaster > outlines a Toaster only while it shows a toast, around its toasts)
 */
function findComponents(own: Element, modal: boolean): Found[] {
  const found: Found[] = [];
  for (const element of document.querySelectorAll("[data-ouro]")) {
    if (own.contains(element) || element.closest('[data-ouro="sheet"]')?.querySelector("[data-ouro-inspector-list]")) continue;
    const name = element.getAttribute("data-ouro")!;
    const item = itemFor(name);
    if (item === null || isPartOf(name, element.parentElement?.closest("[data-ouro]")) || (modal && element.closest(shutOff))) continue;
    if (!seen(element)) continue;
    const box = shownBox(element);
    // A visually hidden root (`sr-only`, one pixel square) has nothing to outline; a one-pixel line (a Separator) has.
    if (!box || (box.width <= 1 && box.height <= 1)) continue;
    found.push({ key: keyOf(element), item, element });
  }
  return found;
}

const controlSelector =
  'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="tab"], [role="menuitem"], [role="radio"], [role="combobox"], [role="slider"], [role="textbox"], [data-ax-action]';
const inputRoles: Record<string, string> = { checkbox: "checkbox", radio: "radio", range: "slider", button: "button", submit: "button", reset: "button", image: "button" };

/** A control's role: the one it declares, or the one its element has. */
function roleOf(element: Element): string {
  // Stryker disable next-line Regex: only the first word is kept, and it is the same whether the split is on each space or on a run of them.
  const declared = element.getAttribute("role")?.split(/\s+/)[0];
  if (declared) return declared;
  const tag = element.tagName.toLowerCase();
  if (tag === "a") return "link";
  if (tag === "select") return "combobox";
  if (tag === "input") return inputRoles[(element as HTMLInputElement).type] ?? "textbox";
  if (tag === "textarea") return "textbox";
  return "button";
}

/** A control's accessible name, the way a person's assistive technology reads it: aria-labelledby, aria-label, a label, its content, a button input's value, then title and placeholder. */
function nameOf(element: Element): string {
  const text = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
  const by = element.getAttribute("aria-labelledby");
  if (by) {
    // Stryker disable next-line Regex: an empty id names no element, so splitting on each space or on runs of them joins the same text.
    const joined = text(by.split(/\s+/).map((id) => document.getElementById(id)?.textContent).join(" "));
    if (joined) return joined;
  }
  const labelled = text(element.getAttribute("aria-label"));
  if (labelled) return labelled;
  // Stryker disable next-line ArrayDeclaration: a form-less element has no labels, and a stand-in text node has no textContent, so it joins to nothing either way.
  const fromLabel = text([...((element as HTMLInputElement).labels ?? [])].map((label) => label.textContent).join(" "));
  return fromLabel || text(element.textContent) || text(element instanceof HTMLInputElement && ["submit", "reset", "button"].includes(element.type) ? element.value : "") || text(element.getAttribute("title")) || text(element.getAttribute("placeholder")) || text(element.getAttribute("data-ax-action"));
}

/** The visible controls on the page outside Ouro components, in document order, skipping what `findComponents` skips. */
function findControls(own: Element, modal: boolean): Found[] {
  const found: Found[] = [];
  for (const element of document.querySelectorAll(controlSelector)) {
    if (own.contains(element) || element.closest("[data-ouro]") || (modal && element.closest(shutOff)) || !seen(element)) continue;
    const box = shownBox(element);
    if (!box || (box.width <= 1 && box.height <= 1)) continue;
    const role = roleOf(element);
    found.push({ key: keyOf(element), item: role, element, control: { role, name: nameOf(element), action: element.getAttribute("data-ax-action") } });
  }
  return found;
}

/**
 * The component X-ray points out: the first of the item in the page's main content, so a page's
 * own Switch comes before the one in its header, or else the first anywhere.
 */
function spotlitOf(components: Found[], spotlight: string | undefined): Found | undefined {
  const all = components.filter((component) => !component.control && component.item === spotlight);
  return all.find((component) => component.element.closest("main")) ?? all[0];
}

/** The part of the screen the page scrolls into: the viewport less the root's scroll-padding, which a phone's tab bar sets. */
function scrollport(): Edges {
  const style = getComputedStyle(document.documentElement);
  // The initial scroll-padding is auto, which counts as 0.
  const top = Number.parseFloat(style.scrollPaddingTop) || 0;
  const bottom = Number.parseFloat(style.scrollPaddingBottom) || 0;
  return { top, right: innerWidth, bottom: innerHeight - bottom, left: 0 };
}

/** Whether a box shows anywhere in the scrollport, which the page scrolls vertically. */
const showsIn = (box: Edges, port: Edges) => box.top < port.bottom && box.bottom > port.top;

/** Whether an element sits in a box that scrolls it, so the page's own scroll does not bring it into view. */
function insideScrollContainer(element: Element): boolean {
  // The walk stops at body: body's overflow carries over to the viewport, whose scroll is the page's own, so a body with
  // overflow-x hidden (and so overflow-y auto) scrolls nothing itself.
  for (let node = element.parentElement; node !== document.body; node = node.parentElement) {
    /* istanbul ignore if @preserve -- every element X-ray spotlights is in the page, so its walk meets body first */
    // Stryker disable next-line ConditionalExpression,BooleanLiteral: every element X-ray spotlights is in the page, so its walk meets body first; this guards one removed mid-walk.
    if (node === null) return false;
    if (/auto|scroll|overlay|hidden/.test(getComputedStyle(node).overflowY)) return true;
  }
  return false;
}

/**
 * Brings the spotlit element to the middle of the screen, as `block: "center"` does, but keeps the control that opened X-ray on screen (#2340): the scroll stops short of centring when it must, and leaves the page where it is when the element already shows.
 */
function pointAt(element: Element, behavior: ScrollBehavior) {
  const centre = () => element.scrollIntoView({ block: "center", inline: "nearest", behavior });
  const port = scrollport();
  const opener = document.activeElement;
  if (!(opener instanceof HTMLElement) || opener === document.body || opener === document.documentElement) return centre();
  const control = opener.getBoundingClientRect();
  if (!showsIn(control, port)) return centre();
  const target = element.getBoundingClientRect();
  if (showsIn(target, port)) return;
  if (insideScrollContainer(element)) return element.scrollIntoView({ block: "nearest", inline: "nearest", behavior });
  // How far `block: "center"` would scroll: the element's middle to the scrollport's middle.
  const centring = target.top + target.height / 2 - (port.top + port.bottom) / 2;
  if (control.top - centring >= port.top && control.bottom - centring <= port.bottom) return centre();
  // Scrolling down stops once the control's top reaches the scrollport's top; scrolling up, once its bottom reaches the bottom.
  // Stryker disable next-line EqualityOperator: centring is never 0 here, since an element whose middle is the scrollport's middle shows, and returned above.
  const delta = centring > 0 ? Math.min(centring, Math.max(0, control.top - port.top)) : Math.max(centring, -Math.max(0, port.bottom - control.bottom));
  window.scrollBy({ top: delta, behavior });
}

/** A box's edges on the screen. */
interface Edges {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * What X-ray reads once an update from a component or an ancestor: its position and direction, and the edges it clips its overflow to on each axis.
 *
 * @claim "What X-ray reads once an update" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > clips by each box a component's overflow belongs to, from the start edge on either axis)
 */
interface Ancestor {
  style: CSSStyleDeclaration;
  position: string;
  rtl: boolean;
  x: [number, number] | null;
  y: [number, number] | null;
}

const readAncestor = (element: Element, cache: Map<Element, Ancestor>): Ancestor => {
  let ancestor = cache.get(element);
  if (!ancestor) {
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    // Overflow clips to the padding box, inside the borders and any scrollbar.
    const left = box.left + element.clientLeft;
    const top = box.top + element.clientTop;
    ancestor = {
      style,
      position: style.position,
      rtl: style.direction === "rtl",
      x: style.overflowX === "visible" ? null : [left, left + element.clientWidth],
      y: style.overflowY === "visible" ? null : [top, top + element.clientHeight],
    };
    cache.set(element, ancestor);
  }
  return ancestor;
};

/**
 * The part of a component's box that its ancestors let show: the box cut to every ancestor up its
 * containing blocks that clips its overflow (a scrolling list, a card that hides its overflow).
 * A positioned box escapes the overflow of the ancestors between it and its containing block, and a
 * fixed one all of them.
 * @claim "The part of a component's box" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > hides the outline and tag of a component scrolled out of view inside a box, and clips one partly out)
 * @claim "The part of a component's box" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > clips by each box a component's overflow belongs to, from the start edge on either axis)
 * @claim "The part of a component's box" https://www.w3.org/TR/CSS2/visufx.html#overflow verify:urlOk(https://www.w3.org/TR/CSS2/visufx.html#overflow)
 * @claim "A positioned box escapes the overflow" https://www.w3.org/TR/CSS2/visufx.html#overflow verify:urlOk(https://www.w3.org/TR/CSS2/visufx.html#overflow)
 */
function visiblePart(element: Element, box: DOMRect, cache: Map<Element, Ancestor>): Edges {
  const part = { top: box.top, right: box.right, bottom: box.bottom, left: box.left };
  let position = readAncestor(element, cache).position;
  for (let parent = element.parentElement; parent && parent !== document.body && position !== "fixed"; parent = parent.parentElement) {
    const ancestor = readAncestor(parent, cache);
    if (position === "absolute" && ancestor.position === "static") continue;
    position = ancestor.position;
    if (ancestor.x) {
      part.left = Math.max(part.left, ancestor.x[0]);
      part.right = Math.min(part.right, ancestor.x[1]);
    }
    if (ancestor.y) {
      part.top = Math.max(part.top, ancestor.y[0]);
      part.bottom = Math.min(part.bottom, ancestor.y[1]);
    }
  }
  return part;
}

/**
 * The topmost element at a point on the screen, X-ray's own aside, and the invisible backdrop Base
 * UI lays over the page under a modal menu or list, which covers nothing a person sees. Ouro's own
 * backdrops, which dim the page, count.
 */
const topAt = (x: number, y: number, own: Element) => document.elementsFromPoint(x, y).find((element) => !own.contains(element) && !element.matches(catcher));

/**
 * The component an element is part of: for a control, the component it is a control of (a linked
 * card's link, stretched over the card from inside its heading, is the card's), and otherwise the
 * nearest one around it.
 */
function ownerOf(element: Element): Element | null {
  const control = element.closest("[data-ouro-control]")?.getAttribute("data-ouro-control");
  let owner = element.closest("[data-ouro]");
  while (owner && control !== undefined && itemFor(owner.getAttribute("data-ouro")!) !== control) owner = owner.parentElement!.closest("[data-ouro]");
  return owner;
}

/**
 * Whether something lies over a component where its tag goes, so the tag would sit on that
 * instead: at the component's corner by the tag, an element that is neither the component's own,
 * nor the page around it showing through, nor part of a component around it (a linked card's
 * link); or, over the tag itself (its centre, `tag`), an overlay's popup (a menu, a select list)
 * the component is not in.
 */
function covered(root: Element, part: Edges, rtl: boolean, tag: [number, number], own: Element): boolean {
  const start = (offset: number) => (rtl ? part.right - offset : part.left + offset);
  const corner = topAt(start(Math.min(4, (part.right - part.left) / 2)), part.top + Math.min(4, (part.bottom - part.top) / 2), own);
  if (corner && !root.contains(corner) && !corner.contains(root) && !ownerOf(corner)?.contains(root)) return true;
  // The tag's centre is on the screen, where the root element at least lies.
  const overlay = topAt(tag[0], tag[1], own)!.closest('[data-ouro$="-portal"]');
  return !!overlay && !overlay.contains(root);
}

// Every line of text a person can see on the screen, but X-ray's own.
function textLines(own: Element): Edges[] {
  // Stryker disable next-line ArrayDeclaration: a string in the list has no edges, so it crosses no edge and lies over no place.
  const lines: Edges[] = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement!;
    if (!node.textContent!.trim() || own.contains(parent) || !parent.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    range.selectNodeContents(node);
    for (const box of range.getClientRects()) {
      if (box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight) lines.push({ top: box.top, right: box.right, bottom: box.bottom, left: box.left });
    }
  }
  return lines;
}

// A focus indicator can be on the active control, a part inside it, or a box around it.
function* focusRings(): Generator<Edges> {
  const active = document.activeElement;
  if (!active || active === document.body || !active.matches(":focus-visible")) return;
  const owners = [active, ...active.querySelectorAll("*")];
  for (let parent = active.parentElement; parent && parent !== document.body; parent = parent.parentElement) owners.push(parent);
  function* segments(box: Edges, offset: number, width: number): Generator<Edges> {
    const inner = { left: box.left - offset, right: box.right + offset, top: box.top - offset, bottom: box.bottom + offset };
    const outer = { left: inner.left - width, right: inner.right + width, top: inner.top - width, bottom: inner.bottom + width };
    yield { left: outer.left, right: outer.right, top: outer.top, bottom: inner.top };
    yield { left: outer.left, right: outer.right, top: inner.bottom, bottom: outer.bottom };
    yield { left: outer.left, right: inner.left, top: inner.top, bottom: inner.bottom };
    yield { left: inner.right, right: outer.right, top: inner.top, bottom: inner.bottom };
  }
  for (const owner of owners) {
    if (!seen(owner)) continue;
    const style = getComputedStyle(owner);
    const box = owner.getBoundingClientRect();
    const width = Number.parseFloat(style.outlineWidth);
    if (style.outlineStyle !== "none" && width > 0) yield* segments(box, Number.parseFloat(style.outlineOffset), width);
    for (const shadow of style.boxShadow.split(/,(?![^()]*\))/)) {
      if (/\binset\b/.test(shadow)) continue;
      const lengths = shadow.split(" ").filter((part) => part.endsWith("px")).map(Number.parseFloat);
      const [x = 0, y = 0, blur = 0, spread = 0] = lengths;
      if (spread > 0 && blur <= 0.5) yield* segments({ left: box.left + x, right: box.right + x, top: box.top + y, bottom: box.bottom + y }, 0, spread);
    }
  }
}

// Whether two boxes share any area.
const overlap = (a: Edges, b: Edges) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

type RadiusLength = (value: string, side: number) => number;

function roundedFrame(box: DOMRect, style: CSSStyleDeclaration, radiusLength: RadiusLength): string | null {
  if (box.width <= 0 || box.height <= 0) return null;
  const names = ["top-left", "top-right", "bottom-right", "bottom-left"];
  const radii = names.map((name, index) => {
    const fallback = style.getPropertyValue(`--sq-${["tl", "tr", "br", "bl"][index]}`);
    const squircle = radiusLength(fallback, Math.max(box.width, box.height)) > 0;
    const value = squircle ? [fallback] : splitCornerRadii(style.getPropertyValue(`border-${name}-radius`));
    const x = value[0] ? radiusLength(value[0], box.width) : 0;
    const y = value[0] ? radiusLength(value[1] ?? value[0], box.height) : 0;
    return {
      x,
      y,
      squircle: squircle || /squircle|superellipse\(2\)/.test(style.getPropertyValue(`corner-${name}-shape`)),
    };
  });
  if (!radii.some(({ x }) => x > 0)) return null;
  const [tl, tr, br, bl] = radii;
  // CSS reduces every radius by the same factor when adjacent corners overlap.
  const scale = Math.min(1, box.width / (tl!.x + tr!.x), box.width / (bl!.x + br!.x), box.height / (tl!.y + bl!.y), box.height / (tr!.y + br!.y));
  const corners = radii.map(({ x, y, squircle }, index) => {
    const rx = Math.max(0, x * scale - 0.5);
    const ry = Math.max(0, y * scale - 0.5);
    const right = index === 1 || index === 2;
    const bottom = index >= 2;
    const point = (u: number, v: number) => [right ? box.width - 0.5 - u * rx : 0.5 + u * rx, bottom ? box.height - 0.5 - v * ry : 0.5 + v * ry];
    const points = squircleCorner.map(([u, v]) => point(u, v));
    if (index === 1 || index === 3) points.reverse();
    const start = points[0]!.join(" ");
    const end = points[6]!.join(" ");
    const curve = rx === 0 || ry === 0
      ? `L${end}`
      : squircle
        ? `C${points.slice(1, 4).map((p) => p.join(" ")).join(" ")}C${points.slice(4).map((p) => p.join(" ")).join(" ")}`
        : `A${rx} ${ry} 0 0 1 ${end}`;
    return { start, curve };
  });
  return corners.map(({ start, curve }, index) => `${index === 0 ? "M" : "L"}${start}${curve}`).join("") + "Z";
}

// The frame's four edges as an SVG path in the outline's own pixels, with a gap wherever a line of
// text crosses an edge, so a frame never draws over text and lowers its contrast.
function framePath(box: DOMRect, lines: Edges[]): string {
  const edges = [
    { across: true, at: box.top, from: box.left, to: box.right },
    { across: true, at: box.bottom - 1, from: box.left, to: box.right },
    { across: false, at: box.left, from: box.top, to: box.bottom },
    { across: false, at: box.right - 1, from: box.top, to: box.bottom },
  ];
  let path = "";
  for (const { across, at, from, to } of edges) {
    // The stretches of the edge a line of text crosses, a pixel wider on each side.
    const gaps = lines
      .filter((line) => (across ? line.top < at + 1 && line.bottom > at : line.left < at + 1 && line.right > at))
      .map((line) => (across ? [line.left - 1, line.right + 1] : [line.top - 1, line.bottom + 1]) as [number, number])
      .sort((a, b) => a[0] - b[0]);
    let start = from;
    for (const [gapStart, gapEnd] of [...gaps, [to, to] as [number, number]]) {
      const end = Math.min(gapStart, to);
      if (end > start) path += across ? `M${start - box.left} ${at - box.top + 0.5}H${end - box.left}` : `M${at - box.left + 0.5} ${start - box.top}V${end - box.top}`;
      start = Math.max(start, gapEnd);
    }
  }
  return path;
}

// Where a tag goes: the first place by its component's visible part, in this order, that is on the
// screen and clear of text, of the tags placed before it and of X-ray's bar: above the start
// corner, inside it, above the end corner, inside it, inside the bottom start corner, below it.
// Above and below are only where a scrolling box does not cut that edge. `null` when nowhere is
// clear, and the tag hides.
function tagPlace(box: DOMRect, part: Edges, rtl: boolean, size: [number, number], clear: Edges[]): { x: number; y: number; inside: boolean } | null {
  const [width, height] = size;
  const start = rtl ? part.right - width : part.left;
  const end = rtl ? part.left : part.right - width;
  const above = part.top <= box.top;
  const below = part.bottom >= box.bottom;
  const places = [
    above && { x: start, y: part.top - height, inside: false },
    { x: start, y: part.top, inside: true },
    above && { x: end, y: part.top - height, inside: false },
    { x: end, y: part.top, inside: true },
    { x: start, y: part.bottom - height, inside: true },
    below && { x: start, y: part.bottom, inside: false },
  ];
  for (const place of places) {
    // Stryker disable next-line ConditionalExpression: a place left out is false, whose edges are undefined, and no check below passes them.
    if (!place) continue;
    const at = { top: place.y, right: place.x + width, bottom: place.y + height, left: place.x };
    if (at.left >= 0 && at.right <= innerWidth && at.top >= 0 && at.bottom <= innerHeight && !clear.some((other) => overlap(at, other))) return place;
  }
  return null;
}

// Stryker disable next-line all: it only decides whether to set the list again, and the next frame reads the same elements either way.
const sameComponents = (a: Found[], b: Found[]) => a.length === b.length && a.every((entry, index) => entry.key === b[index]!.key && entry.item === b[index]!.item && entry.control?.name === b[index]!.control?.name && entry.control?.action === b[index]!.control?.action);

/** What a control's tag and list row say: its role and name, and the action it is bound to. */
const controlText = (control: NonNullable<Found["control"]>) => `${control.role}${control.name ? `: ${control.name}` : ""}${control.action ? ` → ${control.action}` : ""}`;

/** Whether anything in the page outside X-ray is still moving, so its outline follows it frame by frame. */
const moving = (own: Element) =>
  document.getAnimations().some((animation) => {
    const target = (animation.effect as KeyframeEffect | null)?.target;
    return animation.playState === "running" && Number.isFinite(animation.effect!.getComputedTiming().iterations) && !(target && own.contains(target));
  });

/** The events after which something may show or hide though nothing in the page changed: a pointer moving onto an element, and focus coming or going. */
const reveals = ["pointerover", "focusin", "focusout"];

const noSubscription = () => () => {};

/** Ouro's public docs page for an item. */
const ouroDocs = (item: string) => `https://ui.ouroboros.bot/docs/${item}/`;

/**
 * X-ray for a page built with Ouro HX: outlines every Ouro component on the page with its name,
 * linked to its docs, and lists them all for keyboard and screen reader users. Each tag names the
 * component's registry item; the bar at the bottom opens the list (a `Sheet`), every component in
 * document order with its "Docs" and, from `sourceHref`, "Source" links. Outlines follow
 * their components through scrolling, resizing, overlays and changes to the page, measured once a
 * frame at most; they never take a pointer, so the page stays usable underneath, and only the tags
 * do. X-ray shows only what a person can see and reach: a component no one can see (fully
 * transparent, as an action shown only on hover or focus is until then, or a Toaster with no toast)
 * has no outline until it shows, an outline is cut to the part a scrolling
 * box lets show, a tag hides while a menu or a list lies over it, the page behind an open modal
 * dialog is left alone, and a part (a Radio) counts with
 * its component (its RadioGroup). X-ray never draws over the page's text: an outline's edge breaks
 * where a line of text crosses it, and a tag sits where it covers no text and no other tag, or
 * hides. Its bar is a landmark named by `label`. Escape or Close turns it off, once Escape has
 * closed any other overlay. It renders nothing on the server. It opens with a scan: a band sweeps down
 * the screen, and the outlines show as it passes over them; with reduced motion they show at once.
 *
 * The bar floats above the bottom of the screen and above a `TabBar` that shows. To keep it clear of
 * other chrome the app pins to the bottom, set `--ouro-inspector-bottom` to the distance to keep,
 * such as `:root { --ouro-inspector-bottom: 6rem; }`.
 *
 * Use your browser's developer tools instead when you need more than which component is where;
 * the `data-ouro`, `data-ouro-control` and `data-ouro-part` attributes X-ray reads are there too.
 *
 * @group App setup
 * @see https://ui.ouroboros.bot/docs/inspector
 *
 * @example
 * const [xray, setXray] = useState(false);
 * <Switch label="X-ray" checked={xray} onCheckedChange={setXray} />
 * <Inspector open={xray} onOpenChange={setXray} />
 * <Inspector open={xray} onOpenChange={setXray} sourceHref={(item) => sourceOf(item)} />
 * @claim "It opens with a scan: a" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > opens with a scan down the screen that shows the outlines as it passes, and at once with reduced motion)
 * @claim "X-ray for a page built with" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > outlines every Ouro component on the page, each tagged with its item and linked to its docs)
 * @claim "Each tag names the component's registry" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > lists every component in document order in its sheet, with docs and source links)
 * @claim "Outlines follow their components through scrolling" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > follows its components as the page scrolls and resizes)
 * @claim "Outlines follow their components through scrolling" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > lets a click through an outline reach the control underneath, and only the tags take a pointer)
 * @claim "a component no one can see" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > does not outline a component no one can see, and outlines it while hover or focus shows it)
 * @claim "a component no one can see" test/inspector-toaster.test.tsx verify:testExists(test/inspector-toaster.test.tsx::Inspector over a Toaster > outlines a Toaster only while it shows a toast, around its toasts)
 * @claim "X-ray never draws over the page's" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > leaves every line of the page's text as readable as it was, in light and dark: outlines step around text, and tags sit clear of text and of each other)
 * @claim "The bar floats above the bottom" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > sits above a TabBar that shows, and above the distance the app sets)
 * @claim "Its bar is a landmark named" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > puts its bar in a landmark named by its label)
 */
export function Inspector(props: InspectorProps): JSX.Element | null {
  const {
    open,
    onOpenChange,
    docsHref = ouroDocs,
    sourceHref,
    label = "X-ray",
    spotlight,
    controls = false,
    // Guard props (hint types), dropped here so they never reach the DOM.
    isOpen,
    onClose,
  } = props;
  useDevWarnings(
    "Inspector",
    process.env.NODE_ENV !== "production"
      ? () => [
          !label && ["label is empty; it names the bar and its list", '<Inspector label="X-ray">'],
          isOpen !== undefined && ["isOpen is not a prop", "<Inspector open={xray} onOpenChange={setXray}>"],
          onClose !== undefined && ["onClose is not a prop; onOpenChange gets false when X-ray closes", "<Inspector open={xray} onOpenChange={setXray}>"],
        ]
      : /* istanbul ignore next @preserve -- production only */ undefined,
  );
  // The server has no page to measure, so X-ray appears once the page has hydrated.
  const client = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
  if (!open || !client) return null;
  return createPortal(<InspectorLayer key={String(controls)} onOpenChange={onOpenChange} docsHref={docsHref} sourceHref={sourceHref} label={label} spotlight={spotlight} controls={controls} />, document.body);
}

// The sweep of the whole screen, as a named token Ouro Feel reads; set inline, so no stylesheet carries a rule for it.
const scanDuration = { "--ouro-duration-scan": "600ms" } as CSSProperties;

/** X-ray while it is on: the outlines, the bar and its list. */
function InspectorLayer({
  onOpenChange,
  docsHref,
  sourceHref,
  label,
  spotlight,
  controls,
}: Pick<InspectorProps, "onOpenChange" | "sourceHref" | "spotlight" | "controls"> & { docsHref: (item: string) => string; label: string }): JSX.Element {
  const maskId = useId();
  const radiusProbe = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [outlines] = useState(() => new Map<number, HTMLElement>());
  const [found, setFound] = useState<Found[]>([]);
  // Whether X-ray has read the page once, so its bar never says a spotlit item is missing before it has looked.
  const [measured, setMeasured] = useState(false);
  // The spotlit item, read by `place`, which the measuring effect keeps from the first render.
  const spotlightRef = useRef(spotlight);
  useLayoutEffect(() => {
    spotlightRef.current = spotlight;
  });
  const [entering, setEntering] = useState(true);
  // Focus goes back where it was when X-ray closes from its own bar or Escape.
  const [returnFocus] = useState(() => document.activeElement);

  /**
   * Puts each outline over its component, cut to the part of it that shows: every box read first,
   * then every outline written, so the page lays out once. An outline with nothing showing hides,
   * and so does its tag.
   * @claim "Puts each outline over its component" registry/ouro/components/ouro/inspector/inspector.test.tsx verify:testExists(registry/ouro/components/ouro/inspector/inspector.test.tsx::Inspector > hides the outline and tag of a component scrolled out of view inside a box, and clips one partly out)
   * @claim "Puts each outline over its component" registry/ouro/components/ouro/inspector/inspector.tsx verify:fileLine(registry/ouro/components/ouro/inspector/inspector.tsx, /const\sboxes\s=\scomponents\.map\(\(component\)\s=>\spixelSnapped\(shownBox\(component\.element\)\s\?\?\snew\sDOMRect\(\)\)\)/)
   */
  const place = (all: Found[]) => {
    const own = layer.current!;
    const radiusLength: RadiusLength = (value, side) => {
      // Computed lengths may use exponent notation. Only mixed CSS math needs a layout:
      // resolve it in X-ray's contained probe, not by guessing at min()/clamp() or percentages.
      if (!value.includes("(")) return Number.parseFloat(value) * (value.endsWith("%") ? side / 100 : 1);
      const probe = radiusProbe.current!;
      probe.style.width = `${side}px`;
      const child = probe.firstElementChild as HTMLElement;
      child.style.width = value;
      return Number.parseFloat(getComputedStyle(child).width);
    };
    // An outline React has yet to render is placed once it has, from the layout effect below.
    const components = all.filter((component) => outlines.has(component.key));
    const ancestors = new Map<Element, Ancestor>();
    // A component that stopped showing since it was found (a toast gone) has no box, and hides until the next measure drops it.
    const boxes = components.map((component) => pixelSnapped(shownBox(component.element) ?? new DOMRect()));
    const parts = components.map((component, index) => visiblePart(component.element, boxes[index]!, ancestors));
    const shown = parts.map((part) => part.right > part.left && part.bottom > part.top);
    const lines = textLines(own);
    const rings = Array.from(focusRings());
    const obstructions = [...lines, ...rings];
    const tags = components.map((component) => outlines.get(component.key)!.lastElementChild as HTMLElement);
    const sizes = tags.map((tag): [number, number] => [tag.offsetWidth, tag.offsetHeight]);
    // Each tag keeps clear of the page's text and focus ring, of earlier tags, and of the bar.
    const bar = own.querySelector("section")!.getBoundingClientRect();
    const clear: Edges[] = [...lines, { top: bar.top, right: bar.right, bottom: bar.bottom, left: bar.left }];
    if (!own.contains(document.activeElement)) clear.push(...rings);
    // The spotlit component's tag is placed first, so it takes the best place.
    const chosen = spotlitOf(components, spotlightRef.current);
    const first = components.findIndex((component) => component === chosen);
    const order = components.map((_, index) => index);
    // Stryker disable next-line EqualityOperator: moving the first component to the front leaves the order as it was.
    if (first > 0) order.unshift(...order.splice(first, 1));
    // Stryker disable next-line ArrayDeclaration: every index is written below, over anything the list starts with.
    const places: ({ x: number; y: number; inside: boolean } | null)[] = [];
    for (const index of order) {
      const component = components[index]!;
      const spot = shown[index] ? tagPlace(boxes[index]!, parts[index]!, ancestors.get(component.element)!.rtl, sizes[index]!, clear) : null;
      if (spot) clear.push({ top: spot.y, right: spot.x + sizes[index]![0], bottom: spot.y + sizes[index]![1], left: spot.x });
      places[index] = spot;
    }
    const covers = components.map((component, index) => {
      const spot = places[index];
      return !!spot && covered(component.element, parts[index]!, ancestors.get(component.element)!.rtl, [spot.x + sizes[index]![0] / 2, spot.y + sizes[index]![1] / 2], own);
    });
    const paths = components.map((component, index) => roundedFrame(boxes[index]!, ancestors.get(component.element)!.style, radiusLength) ?? framePath(boxes[index]!, obstructions));
    const gaps = boxes.map((box) => obstructions.filter((line) => overlap(box, line)).map((line) => {
      const x = line.left - box.left - 1;
      const y = line.top - box.top - 1;
      return `M${x} ${y}h${line.right - line.left + 2}v${line.bottom - line.top + 2}H${x}Z`;
    }).join(""));
    components.forEach((component, index) => {
      const outline = outlines.get(component.key)!;
      const box = boxes[index]!;
      const part = parts[index]!;
      outline.style.transform = `translate(${box.left}px, ${box.top}px)`;
      outline.style.width = `${box.width}px`;
      outline.style.height = `${box.height}px`;
      outline.toggleAttribute("data-clipped", !shown[index]);
      const cut = [part.top - box.top, box.right - part.right, box.bottom - part.bottom, part.left - box.left];
      const frame = outline.firstElementChild as HTMLElement;
      frame.style.clipPath = cut.some(Boolean) ? `inset(${cut.join("px ")}px)` : "";
      frame.querySelector("path")!.setAttribute("d", paths[index]!);
      frame.querySelector("mask path")!.setAttribute("d", gaps[index]!);
      const tag = tags[index]!;
      const spot = places[index];
      tag.toggleAttribute("data-crowded", !spot);
      tag.toggleAttribute("data-inside", !!spot?.inside);
      tag.toggleAttribute("data-covered", covers[index]!);
      if (spot) tag.style.transform = `translate(${spot.x - box.left}px, ${spot.y - box.top}px)`;
    });
  };

  useEffect(() => {
    const own = layer.current!;
    let frame = 0;
    let backstop = 0;
    // The frames still to measure in before X-ray rests. The backstop pays for none: it runs outside a frame, where
    // WebKit can still read a style from before the last one (#478).
    let owed = 0;
    const observed = new Set<Element>();
    const resizes = new ResizeObserver(() => schedule());
    const update = (inFrame: boolean) => {
      // Whichever of the frame and the backstop runs first cancels the other: a frame left pending outlives its id here.
      cancelAnimationFrame(frame);
      frame = 0;
      clearTimeout(backstop);
      backstop = 0;
      const modal = modalOpen(own);
      // While a dialog shuts off the page, the bar (shut off with it) steps aside so it never covers the dialog.
      own.toggleAttribute("data-modal", modal);
      // The bar sits a gap above a TabBar that shows, measured from the layer, which fills the screen.
      const tabBar = [...document.querySelectorAll('[data-ouro="tab-bar"] > nav:not([data-closed])')]
        .map((bar) => bar.getBoundingClientRect())
        .find((box) => box.height > 0);
      if (tabBar) own.style.setProperty("--ouro-inspector-tab-bar", `${own.getBoundingClientRect().bottom - tabBar.top + 8}px`);
      else own.style.removeProperty("--ouro-inspector-tab-bar");
      const next = controls ? [...findComponents(own, modal), ...findControls(own, modal)] : findComponents(own, modal);
      for (const component of next) {
        if (observed.has(component.element)) continue;
        observed.add(component.element);
        resizes.observe(component.element);
      }
      setFound((current) => (sameComponents(current, next) ? current : next));
      setMeasured(true);
      place(next);
      // While anything moves, and once more the frame after: in the frame a transition ends, WebKit
      // can still read the element's style from before it ended, with no animation left running,
      // and nothing tells X-ray when the style catches up.
      const now = moving(own);
      if (inFrame) owed--;
      if (now) owed = 2;
      // A tab in the background has no frames, so there X-ray stops measuring on a timer until the tab shows.
      const timed = !document.hidden;
      if (owed > 0) queue(timed);
      // Outside an animation (a scroll, a resize, a mutation) the reposition above is a synchronous
      // write with no Animation object, so nothing but this attribute tells a test it happened (#3361).
      if (owed <= 0 || !timed) own.removeAttribute("data-ouro-settling");
    };
    const queue = (timed: boolean) => {
      if (!frame) frame = requestAnimationFrame(() => update(true));
      // A stalled compositor can drop a frame callback rather than merely delay it (#3314); this
      // backstop measures anyway so the page still outlines once the stall passes (#3740).
      if (timed && !backstop) backstop = window.setTimeout(() => update(false), 500);
    };
    const schedule = (frames = 1) => {
      owed = Math.max(owed, frames);
      // Stryker disable next-line StringLiteral: a test reads only whether the attribute is set, never its value.
      own.setAttribute("data-ouro-settling", "");
      queue(true);
    };
    const changed = () => schedule();
    // Twice: the first frame after a hover or focus change can still read the style from before it, with no transition started yet (#478).
    const revealed = () => schedule(2);
    // X-ray's own writes (each outline's position) are no change to the page.
    const mutations = new MutationObserver((records) => {
      if (records.some((record) => !own.contains(record.target))) schedule();
    });
    mutations.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    addEventListener("scroll", changed, { capture: true });
    addEventListener("resize", changed);
    document.addEventListener("visibilitychange", changed);
    // Hover and focus change what shows without changing the page: an action that appears on hover or focus.
    for (const type of reveals) addEventListener(type, revealed, true);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(backstop);
      // Stryker disable next-line StringLiteral: `own` is this layer's own element, coming down with
      // it (X-ray closes by unmounting), so clearing an attribute on an element about to leave the
      // page changes nothing a test, or anything else, can observe.
      own.removeAttribute("data-ouro-settling");
      mutations.disconnect();
      resizes.disconnect();
      removeEventListener("scroll", changed, { capture: true });
      removeEventListener("resize", changed);
      document.removeEventListener("visibilitychange", changed);
      for (const type of reveals) removeEventListener(type, revealed, true);
    };
    // `place` reads only the outlines map, which lives as long as the layer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Outlines React has just rendered are placed before the browser paints them.
  useLayoutEffect(() => place(found));

  // The first spotlit component comes to the middle of the screen once per item, when X-ray first finds it.
  const spotlit = spotlitOf(found, spotlight);
  const pointedAt = useRef<string | undefined>(undefined);
  const reduced = useReducedMotion();
  useEffect(() => {
    if (!spotlit || pointedAt.current === spotlit.item) return;
    pointedAt.current = spotlit.item;
    pointAt(spotlit.element, reduced ? "instant" : "smooth");
  }, [spotlit, reduced]);

  // The layer fades in from `@starting-style` while it carries `data-starting-style`, then drops it.
  useEffect(() => {
    const own = layer.current!;
    let live = true;
    void (async () => {
      void getComputedStyle(own).opacity;
      await new Promise((resolve) => requestAnimationFrame(resolve));
      await Promise.allSettled(own.getAnimations().map((animation) => animation.finished));
      if (live) setEntering(false);
    })();
    return () => {
      live = false;
    };
  }, []);

  const close = () => {
    const active = document.activeElement;
    if (returnFocus instanceof HTMLElement && returnFocus.isConnected && (active === document.body || layer.current!.contains(active))) returnFocus.focus();
    onOpenChange(false);
  };
  const closeRef = useRef(close);
  useLayoutEffect(() => {
    closeRef.current = close;
  });

  // Escape turns X-ray off, unless it closes something else first: X-ray's own list, or another
  // overlay. Overlays close on Escape as it bubbles to the document, and stop it or mark it handled,
  // so X-ray listens after them, on the window, and leaves an Escape anything has handled.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) closeRef.current();
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, []);

  const count = `${found.length} ${found.length === 1 ? "component" : "components"}`;
  return (
    <div
      data-slot="inspector"
      ref={layer}
      data-ouro="inspector"
      data-ouro-part="layer"
      data-starting-style={entering ? "" : undefined}
      className={layerClass}
      style={scanDuration}
    >
      <div ref={radiusProbe} data-slot="inspector-radius-probe" aria-hidden="true" className="invisible fixed top-0 start-0 h-0 overflow-hidden [contain:strict]">
        <div data-slot="inspector-radius-value" className="block min-w-0 max-w-none" />
      </div>
      <div
        data-slot="inspector-scan"
        aria-hidden="true"
        data-ouro-part="scan"
        className={scanClass}
        // Past the screen's foot the band has nothing left to show; hiding it as its slide ends keeps a browser that reads the old style for one more frame from moving it.
        onTransitionEnd={(event) => {
          if (event.propertyName === "translate") event.currentTarget.style.visibility = "hidden";
        }}
      />
      <div data-slot="inspector-outlines" aria-hidden="true" data-ouro-part="outlines" className={outlinesClass}>
        {found.map((component) => (
          <div
            data-slot="inspector-outline"
            key={component.key}
            ref={(element) => {
              if (element) outlines.set(component.key, element);
              else outlines.delete(component.key);
            }}
            data-ouro-inspector-outline=""
            data-spotlight={component === spotlit ? "" : undefined}
            className={outlineClass}
          >
            <div data-slot="inspector-frame" data-ouro-inspector-frame="" className={frameClass}>
              <svg data-slot="inspector-frame-svg" className="absolute inset-0 size-full overflow-visible">
                <path d="" mask={`url(#${maskId}-${component.key})`} />
                <defs>
                  <mask id={`${maskId}-${component.key}`} maskUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%" stroke="none">
                    <rect width="100%" height="100%" fill="white" />
                    <path d="" fill="black" />
                  </mask>
                </defs>
              </svg>
            </div>
            {component.control ? (
              <span data-slot="inspector-tag" data-ouro-control="inspector" data-ouro-part="tag" className={tagClass}>
                {controlText(component.control)}
              </span>
            ) : (
              <a data-slot="inspector-tag" data-ouro-control="inspector" data-ouro-part="tag" href={docsHref(component.item)} target="_blank" rel="noreferrer" tabIndex={-1} className={tagClass}>
                {component.item}
              </a>
            )}
          </div>
        ))}
      </div>
      <section data-slot="inspector-pill" aria-label={label} className={pillClass}>
        <span data-slot="inspector-label" aria-hidden="true" className={labelClass}>
          {label}
        </span>
        {spotlight !== undefined && (
          <span data-slot="inspector-status" role="status" className={statusClass}>
            {measured && (spotlit ? `Showing ${spotlight}` : `No ${spotlight} on this page`)}
          </span>
        )}
        <span data-slot="inspector-actions" className={actionsClass}>
          <Sheet
            title={label}
            description={controls ? "Every Ouro HX component and every other control on this page, in order." : "Every Ouro HX component on this page, in order."}
            trigger={
              <Button variant="plain" size="sm" data-ouro-control="inspector" data-ouro-part="list">
                {count}
              </Button>
            }
          >
            <ol data-slot="inspector-list" data-ouro-inspector-list="" className={listClass}>
              {found.map((component) => {
                if (component.control) {
                  return (
                    <li data-slot="inspector-list-item" key={component.key} className="flex min-h-9 items-center justify-between gap-3">
                      <code data-slot="inspector-list-name" className="font-mono text-sm leading-5 text-foreground">{controlText(component.control)}</code>
                    </li>
                  );
                }
                const source = sourceHref?.(component.item, component.element);
                return (
                  <li data-slot="inspector-list-item" key={component.key} className="flex min-h-9 items-center justify-between gap-3">
                    <code data-slot="inspector-list-name" className="font-mono text-sm leading-5 text-foreground">{component.item}</code>
                    <span data-slot="inspector-list-links" className="flex shrink-0 items-center gap-2">
                      <a data-slot="inspector-docs-link" data-ouro-control="inspector" data-ouro-part="docs" href={docsHref(component.item)} target="_blank" rel="noreferrer" className={linkClass}>
                        Docs<span data-slot="inspector-link-sr" className="sr-only"> for {component.item} (opens in a new tab)</span>
                      </a>
                      {source !== undefined && (
                        <a data-slot="inspector-source-link" data-ouro-control="inspector" data-ouro-part="source" href={source} target="_blank" rel="noreferrer" className={linkClass}>
                          Source<span data-slot="inspector-link-sr" className="sr-only"> of {component.item} (opens in a new tab)</span>
                        </a>
                      )}
                    </span>
                  </li>
                );
              })}
            </ol>
          </Sheet>
          <Button variant="plain" size="sm" data-ouro-control="inspector" data-ouro-part="close" onClick={close}>
            Close
          </Button>
        </span>
      </section>
    </div>
  );
}
