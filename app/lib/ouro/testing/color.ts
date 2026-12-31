const number = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?`;
const channel = `${number}%?`;
const legacy = new RegExp(String.raw`^rgb\(\s*${channel}\s*,\s*${channel}\s*,\s*${channel}\s*\)$`, "i");
const legacyAlpha = new RegExp(String.raw`^rgba\(\s*${channel}\s*,\s*${channel}\s*,\s*${channel}\s*,\s*(${channel})\s*\)$`, "i");
const profile = "(?:srgb|srgb-linear|display-p3|a98-rgb|prophoto-rgb|rec2020|xyz|xyz-d50|xyz-d65)";
const modern = new RegExp(String.raw`^(?:(?:rgba?|lab|lch|oklab|oklch)\(|color\(${profile}\s+)\s*${channel}\s+${channel}\s+${channel}(?:\s*/\s*(${channel}))?\s*\)$`, "i");
const zero = /^[+-]?(?:0+(?:\.0*)?|\.0+)(?:e[+-]?\d+)?%?$/i;

/** Reads serialized getComputedStyle colors; unsupported forms fail rather than hiding paint. */
export function isTransparent(color: string): boolean {
  if (legacy.test(color)) return false;
  const match = legacyAlpha.exec(color) ?? modern.exec(color);
  if (!match) throw new Error(`Unsupported computed color: ${JSON.stringify(color)}`);
  const alpha = match[1];
  if (alpha === undefined) return false;
  const value = Number(alpha.replace(/%$/, "")) / (alpha.endsWith("%") ? 100 : 1);
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`Unsupported computed color alpha: ${JSON.stringify(color)}`);
  }
  // Compare the token, not pixels or a float that could underflow a tiny painted alpha to zero.
  return zero.test(alpha);
}

/**
 * A computed color as the sRGB channels and alpha it paints, whatever form the engine serializes it in (`rgb(…)`,
 * `color(srgb …)` from a `color-mix()`, `oklab(…)`), so colors written differently compare by what they draw.
 * @example
 * expect(paintedColor(style.borderTopColor)).toEqual(paintedColor(style.color));
 */
export function paintedColor(color: string): [number, number, number, number] {
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  context.canvas.width = context.canvas.height = 1;
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
  return [r!, g!, b!, a!];
}

/**
 * The WCAG contrast ratio between computed colors, in any form `paintedColor` reads. Both must be opaque, since a
 * translucent color's contrast depends on what is behind it.
 * @example
 * expect(contrastRatio(style.color, style.backgroundColor)).toBeGreaterThanOrEqual(4.5);
 */
export function contrastRatio(a: string, b: string): number {
  const luminance = (color: string) => {
    const [red, green, blue, alpha] = paintedColor(color);
    if (alpha !== 255) throw new Error(`Contrast needs an opaque color: ${JSON.stringify(color)}`);
    const linear = (value: number) => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
  };
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}
