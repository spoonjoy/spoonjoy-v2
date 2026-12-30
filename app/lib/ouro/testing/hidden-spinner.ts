import { expect } from "vitest";
import { commands } from "vitest/browser";

const frame = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

/** Checks that a reduced-motion busy icon changes opacity without turning. */
export async function expectReducedSpinnerPulse(icon: SVGElement): Promise<void> {
  await expect.poll(() => getComputedStyle(icon).animationName).toBe("ouro-pulse");
  const initialOpacity = Number(getComputedStyle(icon).opacity);
  await expect.poll(() => {
    const style = getComputedStyle(icon);
    expect(style.transform).toBe("none");
    expect(style.rotate).toBe("none");
    return Math.abs(Number(style.opacity) - initialOpacity);
  }).toBeGreaterThan(0.1);
}

/**
 * Checks a loading icon's hide/show cycle in full and reduced motion. `host` starts at opacity zero.
 * @claim "`host` starts at opacity zero." registry/ouro/components/ouro/spinner/spinner.test.tsx verify:testExists(registry/ouro/components/ouro/spinner/spinner.test.tsx::Spinner > pauses its loading animation while hidden and resumes when shown)
 */
export async function expectHiddenSpinner(icon: SVGElement, host: HTMLElement): Promise<void> {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const running = () => icon.getAnimations().some((animation) => animation.playState === "running");
  try {
    for (const motion of ["no-preference", "reduce"] as const) {
      await commands.emulateMedia({ reducedMotion: motion });
      await frame();
      expect(running(), "hidden at mount").toBe(false);
      host.style.opacity = "";
      await frame();
      const animated = getComputedStyle(icon).animationName !== "none";
      await expect.poll(running, { message: "shown" }).toBe(animated);
      if (motion === "reduce") await expectReducedSpinnerPulse(icon);
      // When reduced motion already stops the animation (animation-name: none), hide/show transitions cannot start or pause it.
      if (!animated) continue;
      for (const property of ["display", "visibility", "opacity"] as const) {
        host.style[property] = { display: "none", visibility: "hidden", opacity: "0" }[property];
        await frame();
        expect(running(), property).toBe(false);
        host.style[property] = "";
        await frame();
        await expect.poll(running, { message: `${property} restored` }).toBe(animated);
      }
      for (const attribute of ["hidden", "inert"]) {
        host.setAttribute(attribute, "");
        await frame();
        expect(running(), attribute).toBe(false);
        host.removeAttribute(attribute);
        await frame();
        await expect.poll(running, { message: `${attribute} restored` }).toBe(animated);
      }
      const style = icon.getAttribute("style");
      icon.style.width = "0px";
      icon.style.height = "0px";
      await frame();
      expect(running(), "no box").toBe(false);
      if (style === null) icon.removeAttribute("style");
      else icon.setAttribute("style", style);
      await frame();
      expect(running(), "box restored").toBe(animated);
      host.style.opacity = "0";
      await frame();
    }
  } finally {
    host.style.opacity = "";
    await commands.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
  }
}
