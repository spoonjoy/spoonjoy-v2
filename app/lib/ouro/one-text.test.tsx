import { describe, expect, it } from "vitest";
import { oneText } from "~/lib/ouro/one-text";

describe("oneText", () => {
  it("joins the words and numbers of a label into one string", () => {
    expect(oneText(["Back to ", "x", 2])).toBe("Back to x2");
    expect(oneText(["a", "b"])).toBe("ab");
  });

  it("hands back the very same array when a child is an element", () => {
    const withElement = ["a", <b key="b">!</b>, "c"];
    expect(oneText(withElement)).toBe(withElement);
  });

  it("drops what React renders as nothing, then joins the words", () => {
    expect(oneText(["Back to ", "x", false])).toBe("Back to x");
    expect(oneText(["Notes", undefined, null, true, 3])).toBe("Notes3");
    expect(oneText([false, null])).toBe("");
  });

  it("hands back the array when an element stays after the dropped children", () => {
    const withElement = ["a", false, <b key="b">!</b>];
    expect(oneText(withElement)).toBe(withElement);
  });

  it("hands back a single string or element as it is", () => {
    const element = <i>x</i>;
    expect(oneText("one")).toBe("one");
    expect(oneText(element)).toBe(element);
  });
});
