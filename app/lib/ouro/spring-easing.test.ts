import { describe, expect, it } from "vitest";
import { springAt, STIFFEST_RESPONSE } from "~/lib/ouro/spring";
import { springEasing } from "~/lib/ouro/spring-easing";

describe("springEasing", () => {
  // How far the browser draws a settle from the spring it stands for, sampled on the animation's own clock, in px.
  function drawnMiss(speed: number, distance: number) {
    const { easing, duration } = springEasing(speed, distance);
    const box = document.createElement("div");
    document.body.append(box);
    const animation = box.animate([{ transform: "translateY(0px)" }, { transform: `translateY(${-distance}px)` }], { duration, easing, fill: "both" });
    animation.pause();
    let worst = 0;
    try {
      for (let step = 0; step <= 500; step++) {
        animation.currentTime = (duration * step) / 500;
        const drawn = new DOMMatrix(getComputedStyle(box).transform).f;
        const spring = -distance - springAt(-distance, 0, speed, (duration * step) / 500, { response: STIFFEST_RESPONSE }).value;
        worst = Math.max(worst, Math.abs(drawn - spring));
      }
    } finally {
      animation.cancel();
      box.remove();
    }
    return worst;
  }

  it("is drawn within a tenth of a pixel of Ouro's stiffest spring, from 90 to 800 px out and at a finger's speeds", () => {
    for (const [speed, distance] of [[1.28, -91], [0, -91], [1.5, -300], [-0.8, -300], [2, -600], [3, -800], [0, -800], [-2, 800]] as const)
      expect(drawnMiss(speed, distance), `${speed} px/ms from ${distance} px`).toBeLessThan(0.1);
  });

  it("names each stop's time, ends at rest, and uses more stops for a longer way", () => {
    const short = springEasing(1, -91).easing;
    const long = springEasing(1, -800).easing;
    expect(short).toMatch(/^linear\(0 0%(,-?\d\.\d{5} \d+\.\d{3}%)+,1 100%\)$/);
    expect(long.split(",").length).toBeGreaterThan(short.split(",").length);
    // No more than the tolerance asks for: 29 stops from 91 px and 77 from 800 px at 1 px/ms, each piece as long as it can be.
    expect(short.split(",").length).toBeLessThanOrEqual(32);
    expect(long.split(",").length).toBeLessThanOrEqual(85);
  });
});
