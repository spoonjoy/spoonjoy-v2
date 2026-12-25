// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { getLocalDb } from "~/lib/db.server";
import { callSpoonjoyApiOperation, type SpoonjoyApiContext } from "~/lib/spoonjoy-api.server";
import type { ApiPrincipal } from "~/lib/api-auth.server";
import { cleanupDatabase } from "../helpers/cleanup";

// A chef the person blocked or reported, and anything they reported, is gone for them over MCP as it is on the web and
// in the app (moderation.server.ts). An agent reads as the person, so it never shows them those again either.

let db: PrismaClient;

const SCOPES = ["recipes:read", "cookbooks:read", "kitchen:read", "kitchen:write"];

async function makeChef(name: string) {
  const user = await db.user.create({ data: { email: `${name}@example.com`, username: name } });
  const principal: ApiPrincipal = { id: user.id, email: user.email, username: user.username, source: "bearer", scopes: SCOPES };
  return { user, principal, context: { db, principal, env: null } satisfies SpoonjoyApiContext };
}

function minutesAgo(minutes: number): Date {
  return new Date(Date.now() - minutes * 60_000);
}

describe("blocked and reported content over MCP", () => {
  let viewer: Awaited<ReturnType<typeof makeChef>>;
  let blocked: Awaited<ReturnType<typeof makeChef>>;
  let other: Awaited<ReturnType<typeof makeChef>>;
  let blockedRecipeId: string;
  let otherRecipeId: string;

  async function report(targetType: "recipe" | "spoon", targetId: string, targetChefId: string) {
    await db.contentReport.create({ data: { reporterId: viewer.user.id, targetType, targetId, targetChefId, reason: "spam" } });
  }

  beforeEach(async () => {
    db = await getLocalDb();
    await cleanupDatabase();
    viewer = await makeChef("moderation_viewer");
    blocked = await makeChef("moderation_blocked");
    other = await makeChef("moderation_other");
    blockedRecipeId = (await db.recipe.create({
      data: { title: "Blocked Barley Bake", chefId: blocked.user.id, steps: { create: [{ stepNum: 1, description: "Bake" }] } },
    })).id;
    otherRecipeId = (await db.recipe.create({
      data: { title: "Other Orzo", chefId: other.user.id, steps: { create: [{ stepNum: 1, description: "Boil" }] } },
    })).id;
    await db.chefBlock.create({ data: { blockerId: viewer.user.id, blockedId: blocked.user.id } });
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  it("get_recipe and list_recipe_covers answer for a blocked chef's recipe, or a reported one, as for no recipe", async () => {
    expect(await callSpoonjoyApiOperation("get_recipe", { id: blockedRecipeId }, viewer.context)).toEqual({ recipe: null, message: expect.stringContaining("search_recipes") });
    expect(await callSpoonjoyApiOperation("get_recipe", { title: "Blocked Barley Bake" }, viewer.context)).toEqual({ recipe: null, message: expect.stringContaining("search_recipes") });
    await expect(callSpoonjoyApiOperation("list_recipe_covers", { recipeId: blockedRecipeId }, viewer.context)).rejects.toThrow("Recipe not found");

    await report("recipe", otherRecipeId, other.user.id);
    expect(await callSpoonjoyApiOperation("get_recipe", { id: otherRecipeId }, viewer.context)).toEqual({ recipe: null, message: expect.stringContaining("search_recipes") });
    await expect(callSpoonjoyApiOperation("list_recipe_covers", { recipeId: otherRecipeId }, viewer.context)).rejects.toThrow("Recipe not found");

    // Everyone else still reads both.
    const theirs = await callSpoonjoyApiOperation("get_recipe", { id: blockedRecipeId }, other.context) as { recipe: { title: string } | null };
    expect(theirs.recipe?.title).toBe("Blocked Barley Bake");
    const reported = await callSpoonjoyApiOperation("get_recipe", { id: otherRecipeId }, blocked.context) as { recipe: { title: string } | null };
    expect(reported.recipe?.title).toBe("Other Orzo");
  });

  it("get_recipe hides a blocked chef's recipe on a local stdio server, which runs as its owner with no principal", async () => {
    const local = { db, principal: null, env: null, defaultOwnerEmail: viewer.user.email };
    expect(await callSpoonjoyApiOperation("get_recipe", { id: blockedRecipeId }, local)).toEqual({ recipe: null, message: expect.stringContaining("search_recipes") });
    const kept = await callSpoonjoyApiOperation("get_recipe", { id: otherRecipeId }, local) as { recipe: { title: string } | null };
    expect(kept.recipe?.title).toBe("Other Orzo");
  });

  it("list_spoons_for_recipe answers for a blocked chef's recipe as for no recipe, and leaves out blocked and reported cooks", async () => {
    await expect(callSpoonjoyApiOperation("list_spoons_for_recipe", { recipeId: blockedRecipeId }, viewer.context)).rejects.toThrow("not found");

    const blockedCook = await db.recipeSpoon.create({ data: { recipeId: otherRecipeId, chefId: blocked.user.id, cookedAt: minutesAgo(1) } });
    const reportedCook = await db.recipeSpoon.create({ data: { recipeId: otherRecipeId, chefId: other.user.id, cookedAt: minutesAgo(2) } });
    const keptCook = await db.recipeSpoon.create({ data: { recipeId: otherRecipeId, chefId: other.user.id, cookedAt: minutesAgo(3) } });
    await report("spoon", reportedCook.id, other.user.id);

    const cooks = await callSpoonjoyApiOperation("list_spoons_for_recipe", { recipeId: otherRecipeId }, viewer.context) as { spoons: Array<{ id: string }> };
    expect(cooks.spoons.map((spoon) => spoon.id)).toEqual([keptCook.id]);
    const everyone = await callSpoonjoyApiOperation("list_spoons_for_recipe", { recipeId: otherRecipeId }, other.context) as { spoons: Array<{ id: string }> };
    expect(everyone.spoons.map((spoon) => spoon.id)).toEqual([blockedCook.id, reportedCook.id, keptCook.id]);
  });

  it("list_spoons_by_chef answers for a blocked chef as for no such chef, and leaves out reported cooks", async () => {
    await db.recipeSpoon.create({ data: { recipeId: otherRecipeId, chefId: blocked.user.id } });
    for (const chefIdOrUsername of [blocked.user.username, blocked.user.id]) {
      await expect(callSpoonjoyApiOperation("list_spoons_by_chef", { chefIdOrUsername }, viewer.context))
        .rejects.toThrow(`Chef ${chefIdOrUsername} not found`);
    }
    await expect(callSpoonjoyApiOperation("list_spoons_by_chef", { chefIdOrUsername: "moderation_nobody" }, viewer.context))
      .rejects.toThrow("Chef moderation_nobody not found");

    const reportedCook = await db.recipeSpoon.create({ data: { recipeId: otherRecipeId, chefId: other.user.id, cookedAt: minutesAgo(1) } });
    const keptCook = await db.recipeSpoon.create({ data: { recipeId: otherRecipeId, chefId: other.user.id, cookedAt: minutesAgo(2) } });
    await report("spoon", reportedCook.id, other.user.id);
    const cooks = await callSpoonjoyApiOperation("list_spoons_by_chef", { chefIdOrUsername: other.user.username }, viewer.context) as { spoons: Array<{ id: string }> };
    expect(cooks.spoons.map((spoon) => spoon.id)).toEqual([keptCook.id]);

    const theirs = await callSpoonjoyApiOperation("list_spoons_by_chef", { chefIdOrUsername: blocked.user.username }, other.context) as { spoons: unknown[] };
    expect(theirs.spoons).toHaveLength(1);
  });

  it("get_cookbook, list_cookbooks and a cookbook write leave a blocked chef's recipe, or a reported one, out of the person's cookbook", async () => {
    const reportedRecipeId = (await db.recipe.create({ data: { title: "Reported Rice", chefId: other.user.id } })).id;
    const book = await db.cookbook.create({ data: { title: "Saved Suppers", authorId: viewer.user.id } });
    for (const recipeId of [blockedRecipeId, reportedRecipeId, otherRecipeId]) {
      await db.recipeInCookbook.create({ data: { recipeId, cookbookId: book.id, addedById: viewer.user.id } });
    }
    await report("recipe", reportedRecipeId, other.user.id);

    const got = await callSpoonjoyApiOperation("get_cookbook", { cookbookId: book.id }, viewer.context) as {
      cookbook: { recipeCount: number; recipes: Array<{ recipe: { id: string } }> };
    };
    expect(got.cookbook.recipes.map((entry) => entry.recipe.id)).toEqual([otherRecipeId]);
    expect(got.cookbook.recipeCount).toBe(1);
    const listed = await callSpoonjoyApiOperation("list_cookbooks", {}, viewer.context) as {
      cookbooks: Array<{ recipeCount: number; recipes: Array<{ id: string }> }>;
    };
    expect(listed.cookbooks.map((cookbook) => [cookbook.recipeCount, cookbook.recipes.map((recipe) => recipe.id)])).toEqual([[1, [otherRecipeId]]]);
    const removed = await callSpoonjoyApiOperation("remove_recipe_from_cookbook", { cookbookId: book.id, recipeId: otherRecipeId }, viewer.context) as {
      cookbook: { recipeCount: number; recipes: unknown[] };
    };
    expect(removed.cookbook.recipes).toEqual([]);
    expect(removed.cookbook.recipeCount).toBe(0);
  });

  it("list_recipe_spoon_images leaves out photos from cooks the recipe's owner blocked or reported", async () => {
    const ownRecipeId = (await db.recipe.create({ data: { title: "Own Oats", chefId: viewer.user.id } })).id;
    await db.recipeSpoon.create({ data: { recipeId: ownRecipeId, chefId: blocked.user.id, photoUrl: "https://example.com/blocked.jpg", cookedAt: minutesAgo(1) } });
    const reportedPhoto = await db.recipeSpoon.create({
      data: { recipeId: ownRecipeId, chefId: other.user.id, photoUrl: "https://example.com/reported.jpg", cookedAt: minutesAgo(2) },
    });
    const keptPhoto = await db.recipeSpoon.create({
      data: { recipeId: ownRecipeId, chefId: other.user.id, photoUrl: "https://example.com/kept.jpg", cookedAt: minutesAgo(3) },
    });
    await report("spoon", reportedPhoto.id, other.user.id);

    const images = await callSpoonjoyApiOperation("list_recipe_spoon_images", { recipeId: ownRecipeId }, viewer.context) as {
      spoonImages: Array<{ id: string }>;
    };
    expect(images.spoonImages.map((image) => image.id)).toEqual([keptPhoto.id]);
  });
});
