// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { getLocalDb } from "~/lib/db.server";
import { callSpoonjoyApiOperation, type SpoonjoyApiContext } from "~/lib/spoonjoy-api.server";
import { cleanupDatabase } from "../helpers/cleanup";

// A step can fold in what an earlier step made, and the recipe page lists that with the step's ingredients
// (StepCard's stepOutputUses): Lemon Herb Rice's "Combine" folds in step 1's cooked rice. An agent reading the recipe
// needs the same, or "Combine" reads as a step with nothing in it.

let db: PrismaClient;

interface Step {
  stepNum: number;
  title: string | null;
  ingredients: unknown[];
  usesSteps: Array<{ stepNum: number; title: string | null }>;
}

describe("get_recipe and the steps a step folds in", () => {
  let context: SpoonjoyApiContext;

  beforeEach(async () => {
    db = await getLocalDb();
    await cleanupDatabase();
    const chef = await db.user.create({ data: { email: "step_uses@example.com", username: "step_uses" } });
    context = { db, principal: null, env: null };
    const recipe = await db.recipe.create({
      data: {
        title: "Lemon Herb Rice",
        chefId: chef.id,
        steps: {
          create: [
            { stepNum: 1, stepTitle: "Cook the rice", description: "Simmer rice in stock until tender." },
            { stepNum: 2, stepTitle: "Make the dressing", description: "Whisk lemon juice, zest and herbs." },
            { stepNum: 3, stepTitle: "Combine", description: "Fold the dressing through the cooked rice." },
          ],
        },
      },
    });
    await db.stepOutputUse.create({ data: { recipeId: recipe.id, outputStepNum: 2, inputStepNum: 3 } });
    await db.stepOutputUse.create({ data: { recipeId: recipe.id, outputStepNum: 1, inputStepNum: 3 } });
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  it("lists the earlier steps each step folds in, in step order, as the recipe page does", async () => {
    const got = await callSpoonjoyApiOperation("get_recipe", { title: "Lemon Herb Rice" }, context) as { recipe: { steps: Step[] } };
    expect(got.recipe.steps.map(({ stepNum, title, usesSteps }) => ({ stepNum, title, usesSteps }))).toEqual([
      { stepNum: 1, title: "Cook the rice", usesSteps: [] },
      { stepNum: 2, title: "Make the dressing", usesSteps: [] },
      {
        stepNum: 3,
        title: "Combine",
        usesSteps: [
          { stepNum: 1, title: "Cook the rice" },
          { stepNum: 2, title: "Make the dressing" },
        ],
      },
    ]);
  });
});
