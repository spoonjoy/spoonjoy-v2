import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ROADMAP,
  ROADMAP_STATUSES,
  roadmapByStatus,
  type RoadmapItem,
} from "~/content/roadmap";
import { FLAG_NAMES } from "~/domains/platform";
import type { WebRouteClassification } from "~/route-config/web-route";

const text = (item: RoadmapItem) => [item.id, item.title, item.benefit, item.area, item.link?.href ?? "", item.link?.label ?? ""].join(" ");

// Flags that do not represent a roadmap item, with a reason for each.
const flagsWithoutRoadmap: Record<string, string> = {};

// What cooks reach each roadmap item through: its journeys, and its routes in app/route-config/. A new file fails here
// until it is listed under its item or, when no item covers it, in notOnTheRoadmap. A feature added without a flag to
// an existing page, journey or API brings no new file, so nothing here catches it.
const builtFrom: Record<string, string[]> = {
  "import-text-and-photos": ["recipe-editing.journey.ts"],
  "step-by-step-cooking": ["cooking.journey.ts", "cooking.mobile.journey.ts", "cook-mode-large-text.mobile.journey.ts", "test-kitchen.journey.ts"],
  "cook-on-any-device": ["cook-session-sync.desktop.journey.ts", "cooking-now-postures.desktop.journey.ts"],
  "cook-notes": ["social.journey.ts"],
  cookbooks: ["cookbooks.journey.ts"],
  "shopping-list": ["shopping-list.journey.ts", "shopping-list.mobile.journey.ts", "shopping-list-recipes.desktop.journey.ts"],
  "find-recipes-and-chefs": ["search.journey.ts", "search.desktop.journey.ts", "search.mobile.journey.ts", "public-recipes.journey.ts", "chef-profile-pagination.journey.ts"],
  "meal-planner": ["meal-planner.journey.ts", "plan.tsx"],
  organizers: [
    "organizers.journey.ts",
    "tags._index.tsx",
    "tags.$slug.tsx",
    "categories._index.tsx",
    "categories.$slug.tsx",
    "tools._index.tsx",
    "tools.$slug.tsx",
    "recipes.$id.organize.tsx",
  ],
  "smart-cookbooks": ["smart-cookbooks.journey.ts", "cookbooks.smart.new.tsx", "cookbooks.smart.$id.tsx"],
  "move-in": [
    "move-in.desktop.journey.ts",
    "move-in.mobile.journey.ts",
    "move-in.tsx",
    "move-in.uploads.ts",
    "move-in.uploads.$uploadId.ts",
    "move-in.uploads.$uploadId.parts.$partNumber.ts",
  ],
  "self-hosting": ["self-host-page.journey.ts", "self-host.tsx", "account.server-settings.tsx", "account.server-backups.$name.tsx"],
  "public-roadmap": ["roadmap.journey.ts"],
  households: [
    "households.desktop.journey.ts",
    "household-plan.journey.ts",
    "households._index.tsx",
    "households.$id.tsx",
    "households.$id.lists._index.tsx",
    "households.$id.lists.$listId.tsx",
    "households.$id.plan.tsx",
  ],
  "unit-conversion": ["unit-conversion.journey.ts"],
  nutrition: ["nutrition.journey.ts"],
  swaps: ["ingredient-swaps.journey.ts"],
  "calendar-feed": ["calendar.$feed.ts"],
};

const notOnTheRoadmap: Record<string, string[]> = {
  "Signing in and accounts": [
    "account-settings.journey.ts",
    "auth-large-text.mobile.journey.ts",
    "new-user.journey.ts",
    "password-reset.journey.ts",
    "sessions.desktop.journey.ts",
    "sign-in.journey.ts",
    "auth.oidc.tsx",
    "auth.oidc.callback.tsx",
  ],
  "Writing, reading and printing a recipe, which Spoonjoy did before it had a roadmap": [
    "recipe-first-screen.desktop.journey.ts",
    "recipe-print.journey.ts",
    "recipe-print-layout.journey.ts",
    "recipe-print-paper.desktop.journey.ts",
  ],
  "Checks across every page": [
    "hx-census.journey.ts",
    "landing-first-screen.mobile.journey.ts",
    "landing-readability.journey.ts",
    "parity.desktop.journey.ts",
    "primary-button-dark.journey.ts",
    "release-while-typing.journey.ts",
    "round-trips.journey.ts",
    "round-trips.desktop.journey.ts",
    "round-trips.mobile.journey.ts",
    "service-worker.journey.ts",
    "site-footer.journey.ts",
    "site-footer.mobile.journey.ts",
    "skip-link.journey.ts",
    "tab-bar.mobile.journey.ts",
  ],
  "Links to the apps, and the list for an Android app nobody has started": ["android-get.mobile.journey.ts", "android-list.journey.ts", "android.tsx", "get.tsx"],
};

const journeyFiles = readdirSync("e2e/journeys").filter((name) => name.endsWith(".journey.ts"));
const contextRouteFiles = Object.values(
  import.meta.glob<{ default: readonly WebRouteClassification[] }>("../../app/route-config/*/web-routes.ts", { eager: true }),
).flatMap((context) => context.default.map((route) => route.routeFile.replace(/^routes\//, "")));

describe("the public roadmap", () => {
  it("lists its four groups in reading order", () => {
    expect(ROADMAP_STATUSES.map((status) => status.id)).toEqual(["shipped", "building", "next", "later"]);
    expect(ROADMAP_STATUSES.map((status) => status.title)).toEqual(["Shipped", "Building now", "Next", "Later"]);
  });

  it("gives every item a unique id, a title and a one-line benefit", () => {
    const ids = ROADMAP.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const item of ROADMAP) {
      expect(item.id, item.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(item.title.trim(), item.id).not.toBe("");
      expect(item.benefit, item.id).toMatch(/^[A-Z].*\.$/);
      expect(item.benefit, item.id).not.toMatch(/\n/);
      expect(item.benefit.length, item.id).toBeLessThanOrEqual(160);
    }
  });

  it("puts something in every group", () => {
    for (const status of ROADMAP_STATUSES) {
      expect(roadmapByStatus(status.id).length, status.id).toBeGreaterThan(0);
    }
  });

  it("dates only shipped items, with a real calendar date", () => {
    for (const item of ROADMAP) {
      if (item.shipped === undefined) continue;
      expect(item.status, item.id).toBe("shipped");
      expect(item.shipped, item.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(new Date(`${item.shipped}T00:00:00Z`).toISOString().slice(0, 10), item.id).toBe(item.shipped);
    }
  });

  it("keeps roadmap items tied to their release flags until the roadmap is updated", () => {
    for (const item of ROADMAP) {
      if (!item.releaseFlag) continue;
      expect(FLAG_NAMES, `${item.id}: review the roadmap when its flag is removed`).toContain(item.releaseFlag);
      expect(item.status, item.id).not.toBe("shipped");
    }
    for (const flag of FLAG_NAMES) {
      const item = ROADMAP.find((entry) => entry.id === flag.replaceAll("_", "-"));
      if (item) expect(item.releaseFlag, item.id).toBe(flag);
      expect(
        ROADMAP.some((entry) => entry.releaseFlag === flag) || Boolean(flagsWithoutRoadmap[flag]),
        `${flag}: link the flag to a roadmap item or explain why it has none`,
      ).toBe(true);
    }
    for (const [flag, reason] of Object.entries(flagsWithoutRoadmap)) {
      expect(FLAG_NAMES, flag).toContain(flag);
      expect(reason.trim(), flag).not.toBe("");
    }
  });

  it("knows which roadmap item each journey and new route belongs to", () => {
    const listed = [...Object.values(builtFrom), ...Object.values(notOnTheRoadmap)].flat();
    expect(contextRouteFiles).toContain("calendar.$feed.ts");
    expect(
      listed.toSorted(),
      "list a new journey or route in test/content/roadmap.test.ts, under the roadmap item it builds or in notOnTheRoadmap",
    ).toEqual([...journeyFiles, ...contextRouteFiles].toSorted());
  });

  it("says a feature cooks can reach has shipped, unless a flag still hides it", () => {
    for (const [id, files] of Object.entries(builtFrom)) {
      const item = ROADMAP.find((entry) => entry.id === id);
      expect(item, `${id} is not a roadmap item`).toBeDefined();
      expect(
        item?.status === "shipped" || item?.releaseFlag !== undefined,
        `${id}: ${files.join(", ")} is live with no flag. In app/content/roadmap.ts, move the item to shipped with its date and a link or, if it is unfinished, put it behind a flag and set releaseFlag`,
      ).toBe(true);
    }
  });

  it("links only to Spoonjoy pages or the App Store", () => {
    for (const item of ROADMAP) {
      if (!item.link) continue;
      expect(item.link.href, item.id).toMatch(/^(\/[a-z0-9/-]*|https:\/\/apps\.apple\.com\/.+)$/);
      expect(item.link.label.trim(), item.id).not.toBe("");
    }
  });

  it("covers every outcome on the roadmap, in plain words", () => {
    const ids = ROADMAP.map((item) => item.id);
    for (const id of [
      "move-in",
      "meal-planner",
      "households",
      "organizers",
      "smart-cookbooks",
      "unit-conversion",
      "nutrition",
      "swaps",
      "pantry",
      "import-anything",
      "webhooks",
      "home-assistant",
      "languages",
      "self-hosting",
      "recipes-travel",
      "federation",
    ]) {
      expect(ids, id).toContain(id);
    }
  });

  it("names no other recipe app", () => {
    for (const item of ROADMAP) {
      expect(text(item), item.id).not.toMatch(/mealie|paprika|tandoor|nextcloud|plan to eat|recipe keeper|copy me that/i);
    }
  });

  it("says moving in works from other recipe apps", () => {
    const moveIn = ROADMAP.find((item) => item.id === "move-in");
    expect(moveIn?.title).toMatch(/other recipe apps/);
  });

  it("groups items by status, keeping the file's order", () => {
    const shipped = roadmapByStatus("shipped");
    expect(shipped.every((item) => item.status === "shipped")).toBe(true);
    expect(shipped).toEqual(ROADMAP.filter((item) => item.status === "shipped"));
  });
});
