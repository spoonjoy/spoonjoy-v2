import { createElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { holdLastWords } from "~/lib/ouro/hold-last-words";

const strong = createElement("strong", null, "three");

describe("holdLastWords", () => {
  it("puts a no-break space before a long last word, and nowhere else", () => {
    expect(holdLastWords("Braise it all for three minutes.")).toBe("Braise it all for three\u00a0minutes.");
    // A last word of 7 to 14 characters, after one of up to 12.
    expect(holdLastWords("Now it sees all the screen.")).toBe("Now it sees all the\u00a0screen.");
    expect(holdLastWords("Now it sees all the abcdefghijklmn")).toBe("Now it sees all the\u00a0abcdefghijklmn");
    expect(holdLastWords("Now it sees the abcdefghijkl screen.")).toBe("Now it sees the abcdefghijkl\u00a0screen.");
    expect(holdLastWords("Now it sees all the screen. ")).toBe("Now it sees all the\u00a0screen. ");
    // 14 characters come before the pair.
    expect(holdLastWords("Now it sees it a screen.")).toBe("Now it sees it a\u00a0screen.");
  });

  it("reads a text with values in it as one", () => {
    expect(holdLastWords(["Delete the whole folder ", "Photos", "?"])).toBe("Delete the whole folder\u00a0Photos?");
    expect(holdLastWords(["Braise the lentils for ", 3, " minutes."])).toBe("Braise the lentils for 3\u00a0minutes.");
    // React draws nothing for these, so the words join without them.
    expect(holdLastWords(["Braise it for all of ", false, null, "three minutes."])).toBe("Braise it for all of three\u00a0minutes.");
  });

  it("leaves a short text, a short last word, a long pair, a break of the writer's own and an element as they are", () => {
    const same: ReactNode[] = [
      "This can't be undone.",
      "Now it sees i a screen.",
      "Now it sees all the screen",
      "Now it sees all the abcdefghijklmno",
      "Now it sees the abcdefghijklm screen.",
      "It is held already, on the\u00a0ending.",
      "One line of it and then\nanother.",
      "",
      ["Braise it for ", strong, " whole minutes."],
      strong,
      true,
      null,
      undefined,
    ];
    for (const node of same) expect(holdLastWords(node)).toBe(node);
  });
});
