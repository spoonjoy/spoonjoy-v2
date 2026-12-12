export { visibleAnimation };

type RegisterAnimation = (element: SVGSVGElement) => () => void;
const paused = "data-ouro-animation-paused";
const documents = new WeakMap<Document, RegisterAnimation>();

/**
 * Keeps an active loading icon still while its box is hidden. Inactive icons take no ref.
 * CSS handles explicit hidden subtrees; computed ancestor opacity and zero-size boxes need a
 * shared observer. Registration reads no layout; the first native size report resumes a shown
 * icon before paint. Updates read no layout either. There is no timer or frame loop at rest.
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
      const states = [...elements].map((icon) => [icon, !icon.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || !shown.get(icon)] as const);
      states.forEach(([icon, hidden]) => icon.toggleAttribute(paused, hidden));
    };
    const mutations = new MutationObserver((records) => {
      if (records.some((record) => record.attributeName !== paused)) frame ||= window.requestAnimationFrame(tick);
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
      update();
      frame = transitions.size && window.requestAnimationFrame(tick);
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
        update();
      }
    };
    const events = ["toggle", "focusin", "focusout", "pointerover", "pointerout", "input", "change", "animationend", "animationcancel"];
    for (const event of events) document.addEventListener(event, update, true);
    for (const event of ["transitionrun", "transitionend", "transitioncancel"]) document.addEventListener(event, transition, true);
    window.addEventListener("resize", update);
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
          mutations.disconnect();
          resize.disconnect();
          for (const event of events) document.removeEventListener(event, update, true);
          for (const event of ["transitionrun", "transitionend", "transitioncancel"]) document.removeEventListener(event, transition, true);
          window.removeEventListener("resize", update);
          documents.delete(document);
        }
      };
    };
    documents.set(document, register);
  }
  return register(element);
}
