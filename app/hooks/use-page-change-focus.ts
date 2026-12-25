import { useEffect, useRef } from "react";
import { useLocation } from "react-router";
import { announceIndependent } from "~/lib/ouro/announce";

/**
 * Tells a screen reader which page a link opened, as a browser does for a page it loads: it says the new page's title.
 * When the control that had focus went with the old page, focus moves to the new page's content, so Tab starts there.
 * A page that puts focus somewhere itself, or a link to a place on it, keeps that.
 */
export function usePageChangeFocus(): void {
  const { pathname, hash } = useLocation();
  const shown = useRef(pathname);
  useEffect(() => {
    if (shown.current === pathname) return;
    shown.current = pathname;
    if (!hash && document.activeElement === document.body) document.getElementById("main")?.focus({ preventScroll: true });
    // Its own region, so a message the new page says for itself is heard too; it goes at the next page.
    return announceIndependent(document.title);
  }, [pathname, hash]);
}
