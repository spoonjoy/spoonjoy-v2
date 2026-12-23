export { hidingConditions, pageCss };

// The export list comes first because the shadcn CLI drops comments before a file's
// first statement, which would take the JSDoc below with it.

/**
 * The CSS the page has loaded, as text: the contents of every `<style>` element. In
 * Vitest's browser mode Vite injects the app's stylesheet (which the setup loads) as
 * `<style>` elements, so this is the app's compiled Tailwind CSS. Tests read it to check
 * rules no test browser applies, such as iOS-only `@supports` blocks.
 *
 * @example
 * expect(pageCss()).toMatch(/@supports \(-webkit-touch-callout: ?none\)/);
 * @claim "The CSS the page has loaded" registry/ouro/lib/ouro/testing/page-css.ts verify:fileLine(registry/ouro/lib/ouro/testing/page-css.ts, /document\.querySelectorAll\("style"\)/)
 * @claim "Tests read it to check rules" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:fileLine(registry/ouro/components/ouro/dialog/dialog.test.tsx, /iOS-only\srules\s\(`@supports\s\(-webkit-touch-callout:\snone\)`\)/)
 */
function pageCss(): string {
  return [...document.querySelectorAll("style")].map((style) => style.textContent).join("\n");
}

/**
 * The @media conditions around the page's rules that hide `target` with opacity.
 *
 * It reads flat rules, as Tailwind 4.3 writes them, and nested ones, as 4.1 does. In a nested rule `&` means the
 * parent's selector: on its own, `matches("&:not(:hover)")` is true of an element the rule isn't about.
 *
 * @claim "It reads flat rules" registry/ouro/lib/ouro/testing/page-css.test.ts verify:testExists(registry/ouro/lib/ouro/testing/page-css.test.ts::hidingConditions > finds a rule that hides the element: %s)
 * @claim "In a nested rule" registry/ouro/lib/ouro/testing/page-css.test.ts verify:testExists(registry/ouro/lib/ouro/testing/page-css.test.ts::hidingConditions > leaves out %s)
 */
function hidingConditions(target: Element): string[][] {
  const found: string[][] = [];
  const walk = (rules: CSSRuleList, parent: string, chain: string[]) => {
    for (const rule of rules) {
      const selector = rule instanceof CSSStyleRule ? rule.selectorText.replace(/(?<!\\)&/g, `:is(${parent})`) : parent;
      const { opacity = "" } = ("style" in rule ? rule.style : {}) as Partial<CSSStyleDeclaration>;
      const value = opacity.replace(/^var\((--[\w-]+)\)$/, (_, name: string) => getComputedStyle(target).getPropertyValue(name));
      if (Number.parseFloat(value) === 0 && target.matches(selector)) found.push(chain);
      if (rule instanceof CSSMediaRule) walk(rule.cssRules, selector, [...chain, rule.conditionText]);
      else if (rule instanceof CSSGroupingRule || rule instanceof CSSStyleRule) walk(rule.cssRules, selector, chain);
    }
  };
  for (const sheet of document.styleSheets) walk(sheet.cssRules, ":root", []);
  return found;
}
