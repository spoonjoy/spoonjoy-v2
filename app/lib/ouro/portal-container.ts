"use client";

export { PortalScope, usePageEnd, usePortalContainer };
export type { PortalContainerProps };

import { createContext, createElement, useContext, useLayoutEffect, useState, useSyncExternalStore, type JSX, type ReactNode, type RefObject } from "react";
import { devWarn } from "~/lib/ouro/dev";
import { holdPageScroll } from "~/lib/ouro/page-scroll-hold";
import { useOuro } from "~/lib/ouro/use-ouro";

// Where a floating layer (Select, Menu, Combobox, Popover, Tooltip, HoverCard,
// NavigationMenu) portals to: OuroProvider's portalContainer, so it can sit inside a
// landmark, unless it opens from inside another Ouro UI portal. A Base UI `container`
// overrides its own nesting, which keeps a popup opened in a dialog inside that dialog.

/** True inside an Ouro UI portal. */
const InsidePortal = createContext(false);

/**
 * Wraps what renders inside an Ouro UI portal, so a popup opened from it portals into it
 * rather than into the app's portalContainer.
 *
 * @internal
 */
function PortalScope({ children }: { children: ReactNode }): JSX.Element {
  return createElement(InsidePortal, { value: true }, children);
}

/** Where the Enter and the Space that are down, or were last, were pressed: the innermost portal around it, or null for the page. */
const pressedIn: Record<string, Element | null> = { Enter: null, " ": null };

/**
 * Keeps one press of Enter or Space, from key down to release, where it began. Enter clicks a button as it goes down and again at
 * each repeat; a repeated Space readies a native button to click on release, and Base UI clicks a button that isn't a native one at
 * any Space release. So when a press closes a popup, or opens one, and moves focus with it, the rest of that press would act on what
 * has focus next: open the popup again from the button that opened it, or press a button in the popup that just opened. In another
 * layer than the press began in, a repeat reaches nothing and a release clicks nothing.
 *
 * @claim "Enter clicks a button as it" registry/ouro/components/ouro/menu/menu.test.tsx verify:testExists(registry/ouro/components/ouro/menu/menu.test.tsx::Dialog closed from a menu inside it > stays closed while the %s that chose the item is held and let go, and opens at a fresh press) verify:testExists(registry/ouro/components/ouro/menu/menu.test.tsx::Dialog closed from a menu inside it > stays closed when the %s that chose the item is let go on an opener that isn't a button, held or tapped)
 */
function keepPressInItsLayer(event: KeyboardEvent) {
  if (!Object.hasOwn(pressedIn, event.key)) return;
  const layer = event.target instanceof Element ? event.target.closest("[data-base-ui-portal]") : null;
  if (event.type === "keydown" && !event.repeat) pressedIn[event.key] = layer;
  else if (layer !== pressedIn[event.key]) {
    event.preventDefault();
    // A release is still heard, by whatever tracks which keys are down.
    if (event.type === "keydown") event.stopPropagation();
  }
}

/** The page's lasting last element, which layers share. */
let pageEnd: HTMLElement | undefined;

/**
 * Keeps an empty `<template>` in `<body>` after the app, from when a layer that portals there first mounts, open
 * or closed, and for good. Without it the app's root is the last child until a layer opens and again once it
 * closes, and WebKit then restyles everything in the app when any rule reads `:where(.x > :not(:last-child))`, as
 * Tailwind's `space-y-*` and `divide-*` do. A layer mounted closed adds it before its first paint; one that
 * mounts as it opens still costs that one restyle. A layer inside another portal, or given a container, adds none.
 * It also keeps a held Enter or Space in the layer it was pressed in, for every layer and whatever button opens it.
 * Returns whether the layer is inside another portal.
 *
 * @internal
 * @claim "Keeps an empty" registry/ouro/lib/ouro/portal-container.test.tsx verify:testExists(registry/ouro/lib/ouro/portal-container.test.tsx::usePageEnd > keeps the app from being the last child of body before, while and after a layer is open)
 * @claim "Without it the app's root is" registry/ouro/lib/ouro/portal-container.test.tsx verify:testExists(registry/ouro/lib/ouro/portal-container.test.tsx::usePageEnd > keeps the app from being the last child of body before, while and after a layer is open)
 * @claim "A layer inside another portal, or given a container, adds none" registry/ouro/lib/ouro/portal-container.test.tsx verify:testExists(registry/ouro/lib/ouro/portal-container.test.tsx::usePageEnd > adds nothing for a layer inside another portal, or one that renders into a container)
 * @claim "It also keeps a held Enter or Space" registry/ouro/lib/ouro/portal-container.test.tsx verify:testExists(registry/ouro/lib/ouro/portal-container.test.tsx::a held Enter or Space > reaches nothing in another layer than the one it was pressed in, and a fresh press does)
 * @claim "WebKit then restyles everything in the" https://github.com/ourostack/ouro-ui/issues/2742 verify:urlOk(https://github.com/ourostack/ouro-ui/issues/2742)
 * @claim "`space-y-*` and `divide-*` do" https://tailwindcss.com/docs/margin#adding-space-between-children verify:urlOk(https://tailwindcss.com/docs/margin#adding-space-between-children)
 */
function usePageEnd(elsewhere?: unknown): boolean {
  const nested = useContext(InsidePortal);
  // The page keeps one listener for each event however many layers add it, and they stay: the key can outlast the layer it closed.
  useLayoutEffect(
    () => {
      document.addEventListener("keydown", keepPressInItsLayer, true);
      document.addEventListener("keyup", keepPressInItsLayer, true);
    },
    // Stryker disable next-line ArrayDeclaration: equivalent; any constant dependency list runs this once, at mount.
    [],
  );
  // After every render: it is one check, and puts back an element something else cleared away.
  useLayoutEffect(() => {
    if (!nested && !elsewhere && !pageEnd?.isConnected) document.body.append((pageEnd = document.createElement("template")));
  });
  return nested;
}

/** The props {@link usePortalContainer} gives a Base UI `Portal`. */
interface PortalContainerProps {
  container: HTMLElement | undefined;
  ref: (node: HTMLDivElement | null) => void;
}

// Nothing announces a ref's element, so the subscription does nothing; its cleanup does nothing either.
// Stryker disable next-line ArrowFunction: React only calls the cleanup, so one that returns undefined behaves the same.
const subscribeNever = () => () => {};

const resolve = (container: HTMLElement | RefObject<HTMLElement | null> | undefined) => (container && "current" in container ? (container.current ?? undefined) : container);

/**
 * What landmarks are made of: an element in one of them is reached by moving by landmark. A
 * header or footer inside an article, aside, main, nav or section is not one. A dialog is exempt,
 * as it is announced when it opens.
 */
const landmark =
  'main, nav, aside, header:not(:is(article, aside, main, nav, section) header), footer:not(:is(article, aside, main, nav, section) footer), form[aria-label], form[aria-labelledby], section[aria-label], section[aria-labelledby], [role="main"], [role="navigation"], [role="complementary"], [role="banner"], [role="contentinfo"], [role="region"], [role="search"], [role="form"], [role="dialog"], [role="alertdialog"]';

/**
 * The props for a floating layer's Base UI `Portal`: OuroProvider's `portalContainer`, and
 * in development a ref that warns when the open popup lands outside every landmark of a
 * page that has a `<main>`. Inside another Ouro UI portal it gives no container and never warns. With
 * `holdPage`, for a layer that takes focus (Menu, Popover, Select, Combobox), the ref also
 * keeps the page where it is while the layer is open (`holdPageScroll`), inside another
 * portal too; such a layer spreads `holdPageAtPress` on its trigger, so the hold starts at the
 * press that opens it.
 *
 * @internal
 * @claim "The props for a floating layer's" registry/ouro/lib/ouro/portal-container.test.tsx verify:testExists(registry/ouro/lib/ouro/portal-container.test.tsx::usePortalContainer > renders a popup into OuroProvider's portalContainer, given as an element)
 * @claim "The props for a floating layer's" registry/ouro/lib/ouro/portal-container.test.tsx verify:testExists(registry/ouro/lib/ouro/portal-container.test.tsx::usePortalContainer > warns once, in development, when a popup opens outside every landmark of a page that has a main)
 * @claim "Inside another Ouro UI portal it" registry/ouro/lib/ouro/portal-container.test.tsx verify:testExists(registry/ouro/lib/ouro/portal-container.test.tsx::usePortalContainer > renders a popup opened from inside another popup into that popup's portal, not the portalContainer)
 * @claim "the ref also keeps the page where it is while the layer is open" registry/ouro/lib/ouro/portal-container.test.tsx verify:testExists(registry/ouro/lib/ouro/portal-container.test.tsx::usePortalContainer > holdPage > with holdPage, keeps the page where it is while the layer is open, and lets it go once it closes)
 * @claim "so the hold starts at the press that opens it" registry/ouro/components/ouro/menu/menu.test.tsx verify:fileLine(registry/ouro/components/ouro/menu/menu.test.tsx, /stays open and stops the page where it is, pressed mid-scroll/)
 */
function usePortalContainer(component: string, holdPage = false): PortalContainerProps {
  const { portalContainer } = useOuro();
  // Base UI reads its container once, as the portal mounts. A ref's element can commit after this
  // popup's portal (a popup open at once, ahead of <div ref={popups} /> in the page), so the element
  // is passed, and passed again once the ref holds it: React reads the snapshot again after commit
  // and renders again when it changed.
  const container = useSyncExternalStore(
    subscribeNever,
    () => resolve(portalContainer),
    () => undefined,
  );
  const nested = usePageEnd(container);
  // One ref callback for the layer's life: its component and holdPage are fixed where it calls this, and moving it
  // into or out of a portal mounts it anew.
  const [ref] = useState(() => {
    let letGo: (() => void) | undefined;
    return (node: HTMLDivElement | null) => {
      letGo?.();
      letGo = holdPage && node ? holdPageScroll(node) : undefined;
      /* istanbul ignore else @preserve -- the else path exists only in production bundles; scripts/dev-strip.test.mjs covers it */
      if (process.env.NODE_ENV !== "production") {
        if (nested || !node || !document.querySelector('main, [role="main"]') || node.parentElement!.closest(landmark)) return;
        devWarn(
          component,
          "the open popup renders outside every landmark, so screen reader users who move by landmark miss it",
          "<OuroProvider portalContainer={popups}> around the app, with <div ref={popups} /> inside <main>",
        );
      }
    };
  });
  // Inside another portal (a dialog's, say) Base UI keeps the layer there itself.
  return { container: nested ? undefined : container, ref };
}
