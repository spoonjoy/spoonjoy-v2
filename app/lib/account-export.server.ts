import { canRead, readableRecipeWhere } from "~/domains/kitchen";
import { recipeViewerFor } from "~/lib/recipe-viewer.server";
import type { PrismaClient } from "@prisma/client";

// A copy of everything a person put into Spoonjoy, as one JSON document they can download from
// account settings or GET /api/v1/me/export: their profile, recipes (with steps, ingredients and
// covers, tags, categories and tools, and where each one moved in from), cookbooks, every tag, category and tool, smart cookbooks with their rules, saved recipes, meal plan,
// shopping list and cooks (spoons). Stored photos are listed as absolute URLs.
// Secrets (password hashes, tokens, passkey keys) are never included.

export const ACCOUNT_EXPORT_FORMAT = "spoonjoy.account-export.v1";

type ExportDb = Pick<PrismaClient, "user" | "recipe" | "cookbook" | "shoppingList" | "recipeSpoon" | "householdMember" | "sourceRecord" | "smartCookbook" | "organizer" | "savedRecipe" | "mealPlan">;

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

/** A stored `/photos/...` URL made absolute against `origin`; other URLs are returned as they are. */
function photoUrl(value: string | null | undefined, origin: string): string | null {
  if (!value) return null;
  return value.startsWith("/") ? `${origin}${value}` : value;
}

/** A tag, category or tool a rule names. Both are null when it has been deleted, so nothing matches the rule. */
type NamedOrganizer = { kind: string | null; name: string | null };

export interface AccountExport {
  format: typeof ACCOUNT_EXPORT_FORMAT;
  exportedAt: string;
  account: {
    id: string;
    username: string;
    email: string;
    photoUrl: string | null;
    createdAt: string | null;
    signInMethods: string[];
  };
  recipes: Array<{
    id: string;
    title: string;
    description: string | null;
    servings: string | null;
    sourceUrl: string | null;
    visibility: string;
    forkedFromRecipeId: string | null;
    createdAt: string | null;
    updatedAt: string | null;
    deletedAt: string | null;
    url: string;
    steps: Array<{
      stepNum: number;
      title: string | null;
      description: string;
      durationMinutes: number | null;
      usesOutputOfSteps: number[];
      ingredients: Array<{ quantity: number; unit: string; name: string }>;
    }>;
    /** The names of the recipe's tags, categories and tools, each in name order. */
    tags: string[];
    categories: string[];
    tools: string[];
    /**
     * Where the recipe moved in from, once for each move-in that brought it: the app (`kind`, such as "mealie" or
     * "spoonjoy"), that app's server address when it came from one, the recipe's id there, and a fingerprint of the
     * recipe as it moved in. A Spoonjoy moving the recipe back reads these to find its own recipe again.
     */
    movedInFrom: Array<{ kind: string; serverUrl: string | null; sourceKey: string; contentHash: string | null }>;
    covers: Array<{
      id: string;
      active: boolean;
      status: string;
      sourceType: string;
      imageUrl: string | null;
      stylizedImageUrl: string | null;
      sourceImageUrl: string | null;
      createdAt: string | null;
    }>;
  }>;
  cookbooks: Array<{
    id: string;
    title: string;
    createdAt: string | null;
    recipes: Array<{ id: string; title: string; chef: string; addedAt: string | null }>;
  }>;
  /** Every tag, category and tool the person has, those on no recipe too, in name order within each kind. */
  organizers: Array<{ kind: string; name: string }>;
  /** Cookbooks that fill themselves: with the recipes that have every "with" organizer and no "without" one. */
  smartCookbooks: Array<{ id: string; title: string; createdAt: string | null; rules: Array<NamedOrganizer & { side: string }> }>;
  savedRecipes: Array<{ id: string; title: string; chef: string; savedAt: string | null }>;
  /** The person's own meal plan, or null when they have never opened one. A household's plan is the household's. */
  mealPlan: {
    timeZone: string;
    firstDayOfWeek: number;
    entries: Array<{
      id: string;
      date: string;
      mealType: string;
      kind: string;
      recipeId: string | null;
      recipeTitle: string | null;
      title: string;
      note: string;
      scaleFactor: number;
    }>;
    /** What a random pick must have, on a weekday (0 is Sunday) and meal, each null for any. */
    rules: Array<{ weekday: number | null; mealType: string | null; organizers: NamedOrganizer[] }>;
  } | null;
  shoppingList: Array<{
    name: string;
    quantity: number | null;
    unit: string | null;
    checked: boolean;
    category: string | null;
  }>;
  cooks: Array<{
    id: string;
    recipeId: string;
    recipeTitle: string;
    cookedAt: string | null;
    note: string | null;
    nextTime: string | null;
    photoUrl: string | null;
  }>;
}

/** A recipe's tags, categories and tools by name, each list in name order. */
function organizerNames(links: Array<{ organizer: { kind: string; name: string } }>) {
  const named = (kind: string) => links.flatMap(({ organizer }) => (organizer.kind === kind ? [organizer.name] : [])).sort();
  return { tags: named("tag"), categories: named("category"), tools: named("tool") };
}

/** What a cook's export calls another cook's recipe that is private now. */
export const PRIVATE_RECIPE_TITLE = "A private recipe";

/** Builds the export for `userId`, with photo and recipe URLs made absolute against `origin`. */
export async function buildAccountExport(
  db: ExportDb,
  userId: string,
  origin: string,
  now: Date = new Date(),
): Promise<AccountExport | null> {
  const viewer = await recipeViewerFor(userId, { db });
  const user = await db.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      username: true,
      email: true,
      photoUrl: true,
      createdAt: true,
      hashedPassword: true,
      OAuth: { select: { provider: true }, orderBy: { provider: "asc" } },
      _count: { select: { credentials: true } },
    },
  });
  if (!user) return null;

  const [recipes, cookbooks, shoppingList, spoons, movedIn, organizers, smartCookbooks, saved, plan] = await Promise.all([
    db.recipe.findMany({
      where: { chefId: userId },
      orderBy: { createdAt: "asc" },
      include: {
        steps: {
          orderBy: { stepNum: "asc" },
          include: {
            ingredients: { include: { unit: true, ingredientRef: true } },
            usingSteps: { select: { outputStepNum: true }, orderBy: { outputStepNum: "asc" } },
          },
        },
        covers: { orderBy: { createdAt: "asc" } },
        organizers: { select: { organizer: { select: { kind: true, name: true } } } },
      },
    }),
    db.cookbook.findMany({
      where: { authorId: userId },
      orderBy: { createdAt: "asc" },
      include: {
        recipes: {
          // Another cook's recipe that has since gone private is left out, and a deleted one, as on the cookbook's page.
          where: { recipe: { deletedAt: null, ...readableRecipeWhere(viewer) } },
          orderBy: { createdAt: "asc" },
          include: { recipe: { select: { id: true, title: true, chef: { select: { username: true } } } } },
        },
      },
    }),
    db.shoppingList.findUnique({
      where: { authorId: userId },
      include: {
        items: {
          where: { deletedAt: null },
          orderBy: { sortIndex: "asc" },
          include: { unit: true, ingredientRef: true },
        },
      },
    }),
    db.recipeSpoon.findMany({
      where: { chefId: userId, deletedAt: null },
      orderBy: { cookedAt: "asc" },
      include: { recipe: { select: { title: true, chefId: true, visibility: true } } },
    }),
    // The move-ins that brought this person's recipes, from their own move-in sources only.
    db.sourceRecord.findMany({
      where: { targetType: "Recipe", source: { ownerId: userId } },
      orderBy: { id: "asc" },
      select: { targetId: true, sourceKey: true, contentHash: true, source: { select: { kind: true, serverUrl: true } } },
    }),
    db.organizer.findMany({ where: { ownerId: userId }, orderBy: [{ kind: "asc" }, { name: "asc" }], select: { id: true, kind: true, name: true } }),
    db.smartCookbook.findMany({
      where: { ownerId: userId },
      orderBy: { createdAt: "asc" },
      include: { rules: { orderBy: { position: "asc" } } },
    }),
    db.savedRecipe.findMany({
      // Without another cook's recipe that has since gone private, or a deleted one. The Saved page also hides cooks the
      // person blocked and what they reported; those saves are still theirs, so they stay here.
      where: { userId, recipe: { deletedAt: null, ...readableRecipeWhere(viewer) } },
      orderBy: { savedAt: "asc" },
      select: { savedAt: true, recipe: { select: { id: true, title: true, chef: { select: { username: true } } } } },
    }),
    db.mealPlan.findUnique({
      where: { ownerId: userId },
      include: {
        entries: {
          where: { deletedAt: null },
          orderBy: [{ date: "asc" }, { mealType: "asc" }, { position: "asc" }],
          include: { recipe: { select: { title: true, chefId: true, visibility: true, deletedAt: true } } },
        },
        rules: { orderBy: { createdAt: "asc" } },
      },
    }),
  ]);
  const origins = new Map<string, AccountExport["recipes"][number]["movedInFrom"]>();
  for (const record of movedIn) {
    const list = origins.get(record.targetId) ?? [];
    list.push({ kind: record.source.kind, serverUrl: record.source.serverUrl, sourceKey: record.sourceKey, contentHash: record.contentHash });
    origins.set(record.targetId, list);
  }

  const organizerById = new Map(organizers.map(({ id, kind, name }) => [id, { kind, name }]));
  const named = (id: string): NamedOrganizer => organizerById.get(id) ?? { kind: null, name: null };
  // The person's own notes and plans stay; the title of another cook's recipe gone private does not.
  const titleOf = (recipe: Parameters<typeof canRead>[1] & { title: string }) => (canRead(viewer, recipe) ? recipe.title : PRIVATE_RECIPE_TITLE);

  const signInMethods = [
    ...(user.hashedPassword ? ["password"] : []),
    ...(user._count.credentials > 0 ? ["passkey"] : []),
    ...user.OAuth.map((link) => link.provider),
  ];

  return {
    format: ACCOUNT_EXPORT_FORMAT,
    exportedAt: now.toISOString(),
    account: {
      id: user.id,
      username: user.username,
      email: user.email,
      photoUrl: photoUrl(user.photoUrl, origin),
      createdAt: iso(user.createdAt),
      signInMethods,
    },
    recipes: recipes.map((recipe) => ({
      id: recipe.id,
      title: recipe.title,
      description: recipe.description,
      servings: recipe.servings,
      sourceUrl: recipe.sourceUrl,
      visibility: recipe.visibility,
      forkedFromRecipeId: recipe.sourceRecipeId,
      createdAt: iso(recipe.createdAt),
      updatedAt: iso(recipe.updatedAt),
      deletedAt: iso(recipe.deletedAt),
      url: `${origin}/recipes/${recipe.id}`,
      steps: recipe.steps.map((step) => ({
        stepNum: step.stepNum,
        title: step.stepTitle,
        description: step.description,
        durationMinutes: step.duration,
        usesOutputOfSteps: step.usingSteps.map((use) => use.outputStepNum),
        ingredients: step.ingredients.map((ingredient) => ({
          quantity: ingredient.quantity,
          unit: ingredient.unit.name,
          name: ingredient.ingredientRef.name,
        })),
      })),
      ...organizerNames(recipe.organizers),
      movedInFrom: origins.get(recipe.id) ?? [],
      covers: recipe.covers.map((cover) => ({
        id: cover.id,
        active: cover.id === recipe.activeCoverId,
        status: cover.status,
        sourceType: cover.sourceType,
        imageUrl: photoUrl(cover.imageUrl, origin),
        stylizedImageUrl: photoUrl(cover.stylizedImageUrl, origin),
        sourceImageUrl: photoUrl(cover.sourceImageUrl, origin),
        createdAt: iso(cover.createdAt),
      })),
    })),
    cookbooks: cookbooks.map((cookbook) => ({
      id: cookbook.id,
      title: cookbook.title,
      createdAt: iso(cookbook.createdAt),
      recipes: cookbook.recipes.map((entry) => ({
        id: entry.recipe.id,
        title: entry.recipe.title,
        chef: entry.recipe.chef.username,
        addedAt: iso(entry.createdAt),
      })),
    })),
    organizers: organizers.map(({ kind, name }) => ({ kind, name })),
    smartCookbooks: smartCookbooks.map((cookbook) => ({
      id: cookbook.id,
      title: cookbook.title,
      createdAt: iso(cookbook.createdAt),
      rules: cookbook.rules.map((rule) => ({ side: rule.side, ...named(rule.organizerId) })),
    })),
    savedRecipes: saved.map(({ savedAt, recipe }) => ({
      id: recipe.id,
      title: recipe.title,
      chef: recipe.chef.username,
      savedAt: iso(savedAt),
    })),
    mealPlan: plan && {
      timeZone: plan.timeZone,
      firstDayOfWeek: plan.firstDayOfWeek,
      entries: plan.entries.map((entry) => ({
        id: entry.id,
        date: entry.date,
        mealType: entry.mealType,
        kind: entry.kind,
        recipeId: entry.recipeId,
        // A recipe that is gone keeps the title it was planned with.
        recipeTitle: entry.recipe && !(entry.recipe.deletedAt && canRead(viewer, entry.recipe)) ? titleOf(entry.recipe) : entry.recipeTitle,
        title: entry.title,
        note: entry.note,
        scaleFactor: entry.scaleFactor,
      })),
      rules: plan.rules.map((rule) => ({
        weekday: rule.weekday,
        mealType: rule.mealType,
        organizers: (JSON.parse(rule.organizerIds) as string[]).map(named),
      })),
    },
    shoppingList: (shoppingList?.items ?? []).map((item) => ({
      name: item.ingredientRef.name,
      quantity: item.quantity,
      unit: item.unit?.name ?? null,
      checked: item.checked,
      category: item.categoryKey,
    })),
    cooks: spoons.map((spoon) => ({
      id: spoon.id,
      recipeId: spoon.recipeId,
      recipeTitle: titleOf(spoon.recipe),
      cookedAt: iso(spoon.cookedAt),
      note: spoon.note,
      nextTime: spoon.nextTime,
      photoUrl: photoUrl(spoon.photoUrl, origin),
    })),
  };
}

/** The file name a download of the export gets, for example `spoonjoy-ada-2026-10-09.json`. */
export function accountExportFileName(username: string, now: Date): string {
  const safe = username.replace(/[^A-Za-z0-9._-]/g, "-");
  return `spoonjoy-${safe}-${now.toISOString().slice(0, 10)}.json`;
}
