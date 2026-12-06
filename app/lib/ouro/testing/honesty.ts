export { honesty };

/**
 * The honesty check: among `elements`, nothing paints a gradient (one with a single colour is a flat fill), every corner with a radius is a squircle (`corner-shape:
 * squircle`, which Chromium computes as `superellipse(2)`), and no shadow is blurred, since a blur reads as a gradient.
 * A flat ring (a box shadow with no blur) is allowed. Returns how many elements and rounded corners it looked at, and
 * each problem as a line naming the element.
 * @claim "The honesty check: among" registry/ouro/lib/ouro/testing/honesty.test.tsx verify:fileLine(registry/ouro/lib/ouro/testing/honesty.test.tsx, /finds a gradient, a round corner and a blurred shadow when one is added/)
 * @claim "A flat ring (a box shadow" registry/ouro/lib/ouro/testing/honesty.test.tsx verify:fileLine(registry/ouro/lib/ouro/testing/honesty.test.tsx, /passes a flat squircle with a flat ring/)
 * @claim "Returns how many elements and rounded" registry/ouro/lib/ouro/testing/honesty.test.tsx verify:fileLine(registry/ouro/lib/ouro/testing/honesty.test.tsx, /elements: 2, rounded: 8, problems: \[\]/)
 */
function honesty(elements: Iterable<Element>): { elements: number; rounded: number; problems: string[] } {
  const problems: string[] = [];
  let count = 0;
  let rounded = 0;
  for (const element of elements) {
    count++;
    const style = getComputedStyle(element);
    const name = describe(element);
    for (const property of ["background-image", "border-image-source", "mask-image", "list-style-image"]) {
      if (drawsGradient(style.getPropertyValue(property))) problems.push(`${name}: ${property} has a gradient`);
    }
    for (const corner of ["top-left", "top-right", "bottom-right", "bottom-left"]) {
      if (parseFloat(style.getPropertyValue(`border-${corner}-radius`)) > 0) {
        rounded++;
        const shape = (style.getPropertyValue(`corner-${corner}-shape`) || style.getPropertyValue("corner-shape")).replace(/\s/g, "");
        if (!(shape.includes("squircle") || shape === "superellipse(2)")) problems.push(`${name}: its ${corner} corner is "${shape || "unsupported"}", not a squircle`);
      }
    }
    const shadow = style.getPropertyValue("box-shadow");
    if (shadow && shadow !== "none") {
      for (const part of shadow.split(/,(?![^(]*\))/)) {
        const lengths = part
          .replace(/[a-z-]+\([^)]*\)/g, "")
          .trim()
          .split(/\s+/)
          .filter((token) => /px$/.test(token));
        if (lengths.length >= 3 && parseFloat(lengths[2]!) > 0) problems.push(`${name}: blurred box-shadow ${part.trim()}`);
      }
    }
  }
  return { elements: count, rounded, problems };
}

/**
 * Whether a computed image value draws a gradient: a gradient function whose stops hold two colours or more. One with a single
 * colour is a flat fill, as the state layer paints its wash (`linear-gradient(<colour> 0 0)`).
 * @claim "Whether a computed image value draws a gradient: a gradient function whose stops hold two colours or more." registry/ouro/lib/ouro/testing/honesty.test.tsx verify:testExists(registry/ouro/lib/ouro/testing/honesty.test.tsx::honesty > passes a one-colour gradient, a flat fill such as the state layer's wash, and still finds one with two colours)
 */
function drawsGradient(value: string): boolean {
  for (const match of value.matchAll(/(?:repeating-)?(?:linear|radial|conic)-gradient\(/g)) {
    const colours = new Set<string>();
    for (const [index, arg] of topLevel(value, match.index! + match[0].length).entries()) {
      // The first argument may set the direction, shape or start (`to right`, `45deg`, `circle at center`, `from 90deg`).
      if (index === 0 && /^(to |from |at |circle|ellipse|closest|farthest|-?[\d.]+(deg|grad|rad|turn)\b)/.test(arg)) continue;
      const colour = arg.replace(/(\s+-?[\d.]+(px|%|em|rem)?)+$/, "").trim();
      if (colour && !/^-?[\d.]+(px|%|em|rem)?$/.test(colour)) colours.add(colour);
    }
    if (colours.size > 1) return true;
  }
  return false;
}

/** The function's comma-separated arguments, trimmed, from where its argument list starts. */
function topLevel(value: string, start: number): string[] {
  const args: string[] = [];
  let depth = 0;
  let from = start;
  for (let i = start; i < value.length; i++) {
    const c = value[i];
    if (c === "(") depth++;
    else if (c === ")" && depth-- === 0) return [...args, value.slice(from, i).trim()];
    else if (c === "," && depth === 0) {
      args.push(value.slice(from, i).trim());
      from = i + 1;
    }
  }
  return args;
}

/** An element as a person can find it: its tag, its Ouro names and its first classes. */
function describe(element: Element): string {
  const ouro = ["data-ouro", "data-ouro-part", "data-preset", "data-theme"]
    .map((attribute) => element.getAttribute(attribute))
    .filter(Boolean)
    .map((value) => `[${value}]`)
    .join("");
  const classes = [...element.classList].slice(0, 3).map((name) => `.${name}`).join("");
  return `${element.tagName.toLowerCase()}${ouro}${classes}`;
}
