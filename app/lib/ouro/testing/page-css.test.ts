import { afterEach, describe, expect, it } from "vitest";
import { hidingConditions } from "~/lib/ouro/testing/page-css";

const added: Element[] = [];
afterEach(() => added.splice(0).forEach((element) => element.remove()));

function hides(css: string): string[][] {
  const style = document.createElement("style");
  style.textContent = css;
  const target = document.createElement("div");
  target.className = "probe";
  added.push(style, target);
  document.head.append(style);
  document.body.append(target);
  return hidingConditions(target);
}

describe("hidingConditions", () => {
  // The nested CSS is what Tailwind 4.1.18 writes; 4.3 writes the flat kind.
  it.each([
    ["flat", "@media (pointer: fine) { @media (hover: hover) { .probe { opacity: 0; } } }"],
    ["nested", ".probe { @media (pointer: fine) { @media (hover: hover) { opacity: 0%; } } }"],
    ["nested with a selector", ".probe { @media (pointer: fine) { @media (hover: hover) { &:not(:hover, :focus-within) { opacity: 0%; } } } }"],
    ["set by a variable", ".probe { --probe-opacity: 0; @media (pointer: fine) { @media (hover: hover) { opacity: var(--probe-opacity); } } }"],
  ])("finds a rule that hides the element: %s", (_, css) => {
    expect(hides(css)).toEqual([["(pointer: fine)", "(hover: hover)"]]);
  });

  it.each([
    ["another class's nested rule", String.raw`.other\:\[\&\:not\(\:hover\)\] { @media (pointer: fine) { &:not(:hover, :focus-within) { opacity: 0%; } } }`],
    ["a variable that shows it", ".probe { --probe-opacity: 1; opacity: var(--probe-opacity); }"],
  ])("leaves out %s", (_, css) => {
    expect(hides(css)).toEqual([]);
  });
});
