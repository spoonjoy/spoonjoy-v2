import { describe, expect, it } from "vitest";
import { countLabel } from "~/lib/count-label";

describe("countLabel", () => {
  it("counts one and many, and keeps the count on its noun's line", () => {
    expect([0, 1, 4].map((count) => countLabel(count, "recipe"))).toEqual(["0\u00a0recipes", "1\u00a0recipe", "4\u00a0recipes"]);
  });
});
