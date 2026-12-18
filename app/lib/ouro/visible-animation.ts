export { visibleAnimation };

type RegisterAnimation = (element: SVGSVGElement) => () => void;
const paused = "data-ouro-animation-paused";
const documents = new WeakMap<Document, RegisterAnimation>();

/**
 * Keeps an active loading icon still while its box is hidden. Inactive icons take no ref.
 * CSS handles explicit hidden subtrees; computed ancestor opacity and zero-size boxes need a
 * shared observer. Registration reads no layout; the first native size report resumes a shown
 * icon before paint. Updates read no layout either. There is no timer or frame loop at rest. A listener only asks for
 * a read, which waits for the frame's layout, and is skipped while all icons are inert or have no size.
 * @claim "A listener only asks for a read, which waits for the frame's layout" registry/ouro/lib/ouro/visible-animation.test.ts verify:testExists(registry/ouro/lib/ouro/visible-animation.test.ts::visibleAnimation > reads no visibility inside a listener, and reads once after the layout for a burst of events)
 * @claim "is skipped while all icons are inert or have no size." registry/ouro/lib/ouro/visible-animation.test.ts verify:testExists(registry/ouro/lib/ouro/visible-animation.test.ts::visibleAnimation > reads no visibility on an event while every icon is inert or has no size)
 * @claim "Inactive icons take no ref." registry/ouro/components/ouro/sync-status/sync-status.tsx verify:fileLine(registry/ouro/components/ouro/sync-status/sync-status.tsx, /ref=\{animated && state === "saving" \? visibleAnimation : undefined\}/)
 * @claim "CSS handles explicit hidden subtrees; computed ancestor opacity and zero-size boxes need a shared observer." registry/ouro/components/ouro/spinner/spinner.test.tsx verify:testExists(registry/ouro/components/ouro/spinner/spinner.test.tsx::Spinner > pauses its loading animation while hidden and resumes when shown)
 * @claim "There is no timer or frame loop at rest." registry/ouro/lib/ouro/visible-animation.test.ts verify:testExists(registry/ouro/lib/ouro/visible-animation.test.ts::visibleAnimation > pauses after a fade out and resumes during a fade in, without a loop at rest)
 * @claim "Registration reads no layout; the first native size report resumes a shown icon before paint." registry/ouro/lib/ouro/visible-animation.test.ts verify:testExists(registry/ouro/lib/ouro/visible-animation.test.ts::visibleAnimation > registers without reading layout and resumes before its first shown frame)
 * @claim "Updates read no layout either." registry/ouro/lib/ouro/visible-animation.test.ts verify:testExists(registry/ouro/lib/ouro/visible-animation.test.ts::visibleAnimation > reads no layout on later updates, taking sizes from the resize observer)
 * @internal
 */
function visibleAnimation(element: SVGSVGElement): () => void {
  const document = element.ownerDocument;
  const window = document.defaultView!;
  let register = documents.get(document);
  if (!register) {
    const elements = new Set<SVGSVGElement>();
    const shown = new WeakMap<Element, number>();
    const update = () => {
      const states = [...elements].map((icon) => [icon, !shown.get(icon) || icon.closest("[inert]") != null || !icon.checkVisibility({ visibilityProperty: true, opacityProperty: true })] as const);
      states.forEach(([icon, hidden]) => icon.toggleAttribute(paused, hidden));
    };
    // A change or event only asks for a read; the read runs once the frame's layout is done, so it forces no style or layout inside a listener.
    let postLayout: ResizeObserver | null = null;
    const runPostLayout = () => {
      const once = new ResizeObserver(() => {
        postLayout = null;
        once.disconnect();
        update();
      });
      postLayout = once;
      once.observe(document.documentElement);
    };
    const live = () => [...elements].some((icon) => shown.get(icon) && icon.closest("[inert]") == null);
    const schedule = () => {
      if (!frame && !postLayout) frame = window.requestAnimationFrame(tick);
    };
    const liveIcons = () => [...elements].filter((icon) => shown.get(icon) && icon.closest("[inert]") == null);
    const beside = (icon: Element) => {
      const parent = icon.parentElement;
      return parent && parent !== document.documentElement && parent !== document.body ? parent : null;
    };
    // A change can only alter an icon's visibility from the icon, its ancestors or the elements beside it.
    const affectsLiveIcon = (element: Element | null) => {
      const icons = liveIcons();
      if (!element) return icons.length > 0;
      const parent = beside(element);
      return icons.some((icon) => element.contains(icon) || icon.contains(element) || parent?.contains(icon));
    };
    // Moving between two elements matters only where an ancestor of an icon holds one and not the other.
    const hoverOrFocusAffectsLiveIcon = (target: Node | null, related: Node | null) =>
      liveIcons().some((icon) => {
        const parent = beside(icon);
        if (parent?.contains(target)) return true;
        for (let ancestor: Element | null = icon; ancestor; ancestor = ancestor.parentElement) {
          const hasTarget = ancestor.contains(target);
          const hasRelated = ancestor.contains(related);
          if (hasTarget !== hasRelated) return true;
        }
        return false;
      });
    const onEvent = (event?: Event) => {
      const type = event?.type;
      if (type === "pointerover" || type === "pointerout" || type === "focusin" || type === "focusout") {
        if (hoverOrFocusAffectsLiveIcon(event!.target as Node | null, (event as FocusEvent | PointerEvent).relatedTarget as Node | null)) schedule();
      } else if (type === "input" || type === "change") {
        if (affectsLiveIcon(event!.target instanceof Element ? event!.target : null)) schedule();
      } else if (live()) schedule();
    };
    const mutations = new MutationObserver((records) => {
      // Only a stylesheet's text can change what a box shows; other text is content.
      const hit = ({ type, attributeName, target }: MutationRecord) => {
        const element = target instanceof Element ? target : target.parentElement;
        if (attributeName === paused) return false;
        if (attributeName === "inert") return true;
        // A text node that has left the page has no element to read.
        if (!element || element.closest("[inert]")) return false;
        return element.tagName === "STYLE" || (type !== "characterData" && affectsLiveIcon(element));
      };
      if (records.some(hit)) schedule();
    });
    mutations.observe(document.documentElement, { attributes: true, childList: true, characterData: true, subtree: true });
    const resize = new ResizeObserver((entries) => {
      entries.forEach(({ target, contentRect: { width, height } }) => shown.set(target, width * height));
      update();
    });
    // During a fade the mutation sees its starting opacity, not the value on later frames.
    const transitions = new Set<Element>();
    let frame = 0;
    const prune = () => {
      transitions.forEach((target) => [...elements].some((icon) => target.contains(icon)) || transitions.delete(target));
      if (!transitions.size) {
        window.cancelAnimationFrame(frame);
        frame = 0;
      }
    };
    const tick = () => {
      frame = 0;
      runPostLayout();
      if (transitions.size) frame = window.requestAnimationFrame(tick);
    };
    const transition = ({ target, type, propertyName }: Event & Partial<TransitionEvent>) => {
      if (!["opacity", "visibility"].includes(propertyName!) || !(target instanceof Element)) return;
      if (type === "transitionrun") {
        if (![...elements].some((icon) => target.contains(icon))) return;
        transitions.add(target);
        if (!frame) frame = window.requestAnimationFrame(tick);
      } else {
        transitions.delete(target);
        prune();
        onEvent();
      }
    };
    const events = ["toggle", "focusin", "focusout", "pointerover", "pointerout", "input", "change", "animationend", "animationcancel"];
    for (const event of events) document.addEventListener(event, onEvent, true);
    for (const event of ["transitionrun", "transitionend", "transitioncancel"]) document.addEventListener(event, transition, true);
    window.addEventListener("resize", onEvent);
    register = (icon) => {
      elements.add(icon);
      icon.toggleAttribute(paused, true);
      resize.observe(icon);
      return () => {
        elements.delete(icon);
        prune();
        resize.unobserve(icon);
        icon.removeAttribute(paused);
        if (!elements.size) {
          postLayout?.disconnect();
          postLayout = null;
          mutations.disconnect();
          resize.disconnect();
          for (const event of events) document.removeEventListener(event, onEvent, true);
          for (const event of ["transitionrun", "transitionend", "transitioncancel"]) document.removeEventListener(event, transition, true);
          window.removeEventListener("resize", onEvent);
          documents.delete(document);
        }
      };
    };
    documents.set(document, register);
  }
  return register(element);
}
