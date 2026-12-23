// A person never sees a recipe by a chef they blocked or reported, or a recipe they reported (moderation.server.ts).
// List reads that count and preview recipes in SQL take that rule here: a condition for D1 statements and a filter for
// Prisma, so both readers leave out the same recipes.
import type { Prisma, PrismaClient } from "@prisma/client";

/**
 * SQL that holds when `viewerId` has not hidden the recipe aliased `alias`. Bind `params` where `sql` appears. Someone
 * signed out has hidden nothing.
 */
export function recipeNotHiddenSql(alias: string, viewerId: string | null): { sql: string; params: string[] } {
  if (!viewerId) return { sql: "1 = 1", params: [] };
  return {
    sql: `NOT EXISTS (SELECT 1 FROM "ChefBlock" hidden_block
         WHERE hidden_block."blockerId" = ? AND hidden_block."blockedId" = ${alias}."chefId")
       AND NOT EXISTS (SELECT 1 FROM "ContentReport" hidden_report
         WHERE hidden_report."reporterId" = ?
           AND ((hidden_report."targetType" = 'chef' AND hidden_report."targetId" = ${alias}."chefId")
             OR (hidden_report."targetType" = 'recipe' AND hidden_report."targetId" = ${alias}."id")))`,
    params: [viewerId, viewerId],
  };
}

/** A Prisma recipe filter that leaves out what `viewerId` has hidden, as `recipeNotHiddenSql` does. */
export async function recipeNotHiddenWhere(database: PrismaClient, viewerId: string | null): Promise<Prisma.RecipeWhereInput> {
  if (!viewerId) return {};
  const [blocks, reports] = await Promise.all([
    database.chefBlock.findMany({ where: { blockerId: viewerId }, select: { blockedId: true } }),
    database.contentReport.findMany({
      where: { reporterId: viewerId, targetType: { in: ["chef", "recipe"] } },
      select: { targetType: true, targetId: true },
    }),
  ]);
  const reported = (type: string) => reports.filter((report) => report.targetType === type).map((report) => report.targetId);
  return {
    chefId: { notIn: [...blocks.map((block) => block.blockedId), ...reported("chef")] },
    id: { notIn: reported("recipe") },
  };
}
