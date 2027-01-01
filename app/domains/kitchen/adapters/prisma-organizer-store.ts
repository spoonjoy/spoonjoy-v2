// The OrganizerStore on Prisma: D1 in the Worker, SQLite in tests. Type-only Prisma import, so this file is safe in any
// bundle. D1 has no interactive transactions, so apply writes in the order that is safe to stop halfway: links are
// added before any are removed, and organizers are deleted last, so a failed merge never takes a recipe off every tag.
// Each row has its own statement, which keeps it inside D1's bound-parameter limit, and a row another save put in first
// (the same tag typed in two tabs) counts as written. Rows of one step are sent together, so many take one wait (#1855).
import type { PrismaClient } from "@prisma/client";
import type { OrganizerStore } from "../application/organizers";
import { parseOrganizerKind, type Organizer, type OrganizerKind, type OrganizerLink } from "../model/organizer";

type OrganizerDb = Pick<PrismaClient, "organizer" | "recipeOrganizer" | "recipe" | "$executeRaw">;

const ORGANIZER_SELECT = { id: true, ownerId: true, kind: true, name: true, slug: true } as const;

type OrganizerRow = { id: string; ownerId: string; kind: string; name: string; slug: string };

function toOrganizer(row: OrganizerRow): Organizer {
  // Rows are written through the Kitchen rules, so the stored kind is one of ORGANIZER_KINDS.
  return { ...row, kind: parseOrganizerKind(row.kind) as OrganizerKind };
}

/** Runs a write; false when a unique constraint (Prisma's P2002) refused it because such a row is already there. */
async function unlessTaken(write: () => Promise<unknown>): Promise<boolean> {
  try {
    await write();
    return true;
  } catch (error) {
    if ((error as { code?: unknown }).code !== "P2002") throw error;
    return false;
  }
}

const LIVE_RECIPE = { recipe: { deletedAt: null } } as const;

/** Which of the owner's live recipes carry which of their organizers, in a settled order. */
export async function organizerLinksOf(db: OrganizerDb, ownerId: string): Promise<OrganizerLink[]> {
  return db.recipeOrganizer.findMany({
    where: { organizer: { ownerId }, recipe: { chefId: ownerId, deletedAt: null } },
    orderBy: [{ recipeId: "asc" }, { organizerId: "asc" }],
    select: { recipeId: true, organizerId: true },
  });
}

export function prismaOrganizerStore(db: OrganizerDb): OrganizerStore {
  return {
    async organizersOf(ownerId, kind) {
      return (await db.organizer.findMany({ where: { ownerId, kind }, select: ORGANIZER_SELECT })).map(toOrganizer);
    },
    async find(organizerId) {
      const row = await db.organizer.findUnique({ where: { id: organizerId }, select: ORGANIZER_SELECT });
      return row ? toOrganizer(row) : null;
    },
    async liveRecipeChefId(recipeId) {
      const recipe = await db.recipe.findFirst({ where: { id: recipeId, deletedAt: null }, select: { chefId: true } });
      return recipe?.chefId ?? null;
    },
    async create(ownerId, kind, organizers) {
      await Promise.all(organizers.map(({ name, slug }) =>
        unlessTaken(() => db.organizer.create({ data: { ownerId, kind, name, slug }, select: { id: true } }))));
      const slugs = organizers.map((organizer) => organizer.slug);
      const rows = await db.organizer.findMany({ where: { ownerId, kind, slug: { in: slugs } }, select: ORGANIZER_SELECT });
      return slugs.map((slug) => toOrganizer(rows.find((row) => row.slug === slug)!));
    },
    async organizersOnRecipe(recipeId, kind) {
      const rows = await db.recipeOrganizer.findMany({
        where: { recipeId, organizer: { kind } },
        select: { organizer: { select: ORGANIZER_SELECT } },
      });
      return rows.map((row) => toOrganizer(row.organizer));
    },
    async apply({ add, remove, deleteIds = [] }) {
      await Promise.all(add.map((link) => unlessTaken(() => db.recipeOrganizer.create({ data: link, select: { recipeId: true } }))));
      await Promise.all(remove.map((link) => db.recipeOrganizer.deleteMany({ where: link })));
      if (deleteIds.length) await db.organizer.deleteMany({ where: { id: { in: deleteIds } } });
    },
    async replaceOnRecipe(recipeId, kind, wantedIds) {
      await Promise.all(wantedIds.map((organizerId) =>
        unlessTaken(() => db.recipeOrganizer.create({ data: { recipeId, organizerId }, select: { recipeId: true } }))));
      await db.$executeRaw`DELETE FROM "RecipeOrganizer"
        WHERE "recipeId" = ${recipeId}
        AND "organizerId" IN (SELECT "id" FROM "Organizer" WHERE "kind" = ${kind})
        AND "organizerId" NOT IN (SELECT "value" FROM json_each(${JSON.stringify(wantedIds)}))`;
    },
    async rename(from, { name, slug }) {
      let renamed = 0;
      const free = await unlessTaken(async () => {
        renamed = (await db.organizer.updateMany({ where: { id: from.id, name: from.name }, data: { name, slug } })).count;
      });
      return free && renamed > 0;
    },
    async liveRecipeCounts(organizerIds) {
      const rows = await db.recipeOrganizer.groupBy({
        by: ["organizerId"],
        where: { organizerId: { in: [...organizerIds] }, ...LIVE_RECIPE },
        _count: { _all: true },
      });
      return new Map(rows.map((row) => [row.organizerId, row._count._all]));
    },
    async liveRecipeIds(organizerId) {
      const rows = await db.recipeOrganizer.findMany({
        where: { organizerId, ...LIVE_RECIPE },
        orderBy: { recipe: { updatedAt: "desc" } },
        select: { recipeId: true },
      });
      return rows.map((row) => row.recipeId);
    },
  };
}
