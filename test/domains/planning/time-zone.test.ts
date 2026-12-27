// @vitest-environment node
import { describe, expect, it } from "vitest";
import { cookTimeZone, planTimeZone, timeZoneCookie } from "~/domains/planning";

describe("where the cook is", () => {
  const seattle = timeZoneCookie("America/Los_Angeles").split(";")[0];

  it("is what the browser said, before the network's estimate", () => {
    expect(cookTimeZone(`a=1; ${seattle}; b=2`, "Asia/Tokyo")).toEqual({ name: "America/Los_Angeles", exact: true });
  });

  it("is the network's estimate until the browser has said a real one, and unknown without either", () => {
    const tokyo = { name: "Asia/Tokyo", exact: false };
    expect(cookTimeZone(null, "Asia/Tokyo")).toEqual(tokyo);
    expect(cookTimeZone("sj_time_zone=Not/AZone", "Asia/Tokyo")).toEqual(tokyo);
    expect(cookTimeZone("sj_time_zone=", undefined)).toBeNull();
    expect(cookTimeZone(null, "Not/AZone")).toBeNull();
  });

  it("leaves a plan where it was when nobody said, and lets an estimate fill in only an unset one", () => {
    expect(planTimeZone("Europe/Paris", null)).toBe("Europe/Paris");
    expect(planTimeZone("Europe/Paris", { name: "Asia/Tokyo", exact: false })).toBe("Europe/Paris");
    expect(planTimeZone("UTC", { name: "Asia/Tokyo", exact: false })).toBe("Asia/Tokyo");
    expect(planTimeZone("Europe/Paris", { name: "Asia/Tokyo", exact: true })).toBe("Asia/Tokyo");
  });
});
