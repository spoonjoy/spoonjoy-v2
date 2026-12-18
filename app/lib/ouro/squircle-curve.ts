export { squircleCorner, splitCornerRadii };

/**
 * Ouro's squircle corner, from its left edge to its top edge, in units of its radius, as Bézier halves.
 * It is the curve WebKit draws for corner-shape: squircle, so a fallback traces the engine's own curve.
 * @claim "It is the curve WebKit draws for corner-shape: squircle" https://github.com/WebKit/WebKit/blob/5b391e6d3b14d549908dad2c6695999291313f30/Source/WebCore/platform/graphics/CornerShapeUtilities.cpp verify:urlOk(https://github.com/WebKit/WebKit/blob/5b391e6d3b14d549908dad2c6695999291313f30/Source/WebCore/platform/graphics/CornerShapeUtilities.cpp)
 * @internal
 */
const squircleCorner = [[0, 1], [0, 0.55995], [-0.00142, 0.31963], [0.1591, 0.1591], [0.31963, -0.00142], [0.55995, 0], [1, 0]] as const;

/** Splits CSS radii outside their nested math expressions. @internal */
function splitCornerRadii(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= value.length; i++) {
    const ch = value[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if ((ch === " " || ch === undefined) && depth === 0) {
      if (i > start) parts.push(value.slice(start, i));
      start = i + 1;
    }
  }
  return parts;
}
