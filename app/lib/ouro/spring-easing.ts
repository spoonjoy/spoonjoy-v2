import { springAt, STIFFEST_RESPONSE } from "~/lib/ouro/spring";

export { springEasing };

// A settle a finger let go of, drawn by the browser on the compositor: Ouro's spring (spring.ts) as a CSS easing, for a
// Web Animation or a transition where a frame callback would compete with the page's own work. Sheet's carried settle uses it.

/**
 * A settle as a CSS `linear()` easing and its duration in ms, for a Web Animation or a transition to run on the compositor: a
 * critically damped spring at `response` (Ouro's stiffest by default) that leaves `distance` px from rest at `speed` px/ms,
 * signed like it, and rests within the duration. Every stop names its time, so the browser draws the spring where it is, and
 * there are as many as keep each straight piece within `tolerance` px of the curve (0.1 by default): a long settle gets more.
 * @example
 * const { easing, duration } = springEasing(1.2, -300);
 * element.animate(frames, { easing, duration });
 * @claim "Every stop names its time, so the browser draws the spring where it is" registry/ouro/lib/ouro/spring-easing.test.ts verify:testExists(registry/ouro/lib/ouro/spring-easing.test.ts::springEasing > is drawn within a tenth of a pixel of Ouro's stiffest spring, from 90 to 800 px out and at a finger's speeds) verify:testExists(registry/ouro/lib/ouro/spring-easing.test.ts::springEasing > names each stop's time, ends at rest, and uses more stops for a longer way) verify:fileLine(registry/ouro/lib/ouro/spring-easing.ts, /response = STIFFEST_RESPONSE, tolerance = 0\.1/)
 * @internal
 */
function springEasing(speed: number, distance: number, { response = STIFFEST_RESPONSE, tolerance = 0.1 }: { response?: number; tolerance?: number } = {}): { easing: string; duration: number } {
  const size = Math.abs(distance);
  // Progress from 0 to 1, `ms` into the settle.
  const at = (ms: number) => 1 - springAt(-distance, 0, speed, ms, { response }).value / -distance;
  // It rests within a thousandth of the way, and within half the tolerance of rest: the last stop is rest itself, so what is
  // left of the way when it ends is a step, which on a long settle a thousandth would make a visible one.
  let duration = 100;
  // Stryker disable next-line EqualityOperator: landing exactly on either bound is no length a settle takes.
  while (Math.abs(at(duration) - 1) > Math.min(0.001, tolerance / 2 / size)) duration *= 1.1;
  // The furthest a straight piece from `from` to `to` (fractions of the duration) strays from the curve, in px.
  const strays = (from: number, to: number) => {
    const [a, b] = [at(from * duration), at(to * duration)];
    let worst = 0;
    // Stryker disable next-line EqualityOperator: step 32 is the piece's own end, which lies on the curve, so it never raises the worst.
    for (let step = 1; step < 32; step++) {
      const x = from + ((to - from) * step) / 32;
      worst = Math.max(worst, Math.abs(a + ((b - a) * step) / 32 - at(x * duration)));
    }
    return worst * size;
  };
  // The search never reaches the end, so the last piece, at most a thousandth of the duration, runs to rest itself, which is
  // within half the tolerance of the curve by the duration above.
  const stops = ["0 0%"];
  for (let from = 0; from < 1; ) {
    // The longest piece that stays within the tolerance, to a thousandth of the duration.
    // Stryker disable next-line ArithmeticOperator: a search past the end ends its piece at rest, where the curve is already within half the tolerance, so the stops are the same.
    let [short, long] = [0, 1 - from];
    // Stryker disable next-line EqualityOperator: a width halved down from the rest of the way lands on exactly 0.001 by no length a settle takes.
    while (long - short > 0.001) {
      const mid = (short + long) / 2;
      // A hair under the tolerance, for the five places each stop's value is written to.
      // Stryker disable next-line EqualityOperator: a piece that strays exactly the tolerance less a hair is no curve a settle draws.
      if (strays(from, from + mid) <= tolerance - 0.00001 * size) short = mid;
      else long = mid;
    }
    // Each stop on the times the easing can write (a thousandth of a percent), so its value is the curve's at the time it names.
    from = Math.min(1, Math.floor((from + Math.max(short, 0.001)) * 1e5) / 1e5);
    stops.push(from < 1 ? `${at(from * duration).toFixed(5)} ${(from * 100).toFixed(3)}%` : "1 100%");
  }
  return { easing: `linear(${stops.join()})`, duration };
}
