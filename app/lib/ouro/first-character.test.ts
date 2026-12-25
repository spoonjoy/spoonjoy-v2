import { afterEach, describe, expect, it, vi } from "vitest";
import { firstCharacter } from "~/lib/ouro/first-character";

afterEach(() => vi.restoreAllMocks());

describe("firstCharacter", () => {
  it.each([
    ["Ana", "A"],
    ["A", "A"],
    ["Émile", "É"],
    ["E\u0301mile", "E\u0301"],
    ["🍋 tart", "🍋"],
    ["🇮🇹 pasta night", "🇮🇹"],
    ["👨‍👩‍👧 dinner", "👨‍👩‍👧"],
    ["👍🏽 rice", "👍🏽"],
    ["❤️ beets", "❤️"],
    ["1️⃣ pot", "1️⃣"],
    ["", ""],
  ])("takes %j's first character whole, %j", (text, first) => {
    expect(firstCharacter(text)).toBe(first);
  });

  it("reads plain text without the segmenter, and builds one for the rest", () => {
    const segment = vi.spyOn(Intl.Segmenter.prototype, "segment");
    firstCharacter("Ana");
    firstCharacter("A");
    expect(segment).not.toHaveBeenCalled();
    firstCharacter("E\u0301mile");
    expect(segment).toHaveBeenCalledOnce();
  });
});
