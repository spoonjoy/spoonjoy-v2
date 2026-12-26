// A cook's tags, categories and tools for callers without a request, such as the MCP tools: list them, set a recipe's,
// and find recipes by them. They keep the web pages' rules (organizer-pages.server.ts); a caller names each one by its
// kind and name.
import type { PrismaClient } from "@prisma/client";
import { searchMyRecipes } from "~/lib/my-recipes-search.server";
import { listOrganizers } from "../application/organizers";
import { ORGANIZER_KINDS, organizerSlug, parseOrganizerKind, type Organizer, type OrganizerKind } from "../model/organizer";
import { ORGANIZER_FILTER_MAX, type OrganizerRef } from "../model/organizer-filter";
import { ORGANIZE_FIELDS, organizerHref, recipeOrganizersWithPrisma, saveRecipeOrganizers } from "./organizer-pages.server";
import { prismaOrganizerStore } from "./prisma-organizer-store";

/** The tags, categories and tools asked for on each side, as the caller sent them. */
export type NamedOrganizers = { with?: unknown; without?: unknown };

export type NamedOrganizersRefusal = { ok: false; status: 400; message: string };

const NAMES_LISTED = 40;
const refuse = (message: string): NamedOrganizersRefusal => ({ ok: false, status: 400, message });

function organizerNamed(side: string, item: unknown, owned: readonly Organizer[]): Organizer | NamedOrganizersRefusal {
  const { kind: askedKind, name } = (item ?? {}) as { kind?: unknown; name?: unknown };
  const kind = parseOrganizerKind(askedKind);
  if (!kind || typeof name !== "string" || !name.trim()) return refuse(`Each item in ${side} needs a kind (${ORGANIZER_KINDS.join(", ")}) and a name`);
  const ofKind = owned.filter((organizer) => organizer.kind === kind);
  const organizer = ofKind.find((candidate) => candidate.slug === organizerSlug(name.trim()));
  if (organizer) return organizer;
  const missing = `There is no ${kind} named "${name.trim()}".`;
  if (!ofKind.length) return refuse(`${missing} The person has no ${kind} yet.`);
  const names = ofKind.slice(0, NAMES_LISTED).map((candidate) => candidate.name).join(", ");
  return refuse(`${missing} Use one of: ${names}${ofKind.length > NAMES_LISTED ? ", and more" : ""}.`);
}

/** The cook's organizers the names stand for, or a refusal that says which name is not one and what they do have. */
export function organizersNamed(
  named: NamedOrganizers,
  owned: readonly Organizer[],
): { ok: true; organizers: { with: Organizer[]; without: Organizer[] } } | NamedOrganizersRefusal {
  const organizers = { with: [] as Organizer[], without: [] as Organizer[] };
  for (const side of ["with", "without"] as const) {
    const list = named[side] ?? [];
    if (!Array.isArray(list)) return refuse(`${side} must be a list, each item with a kind and a name`);
    for (const item of list as unknown[]) {
      const found = organizerNamed(side, item, owned);
      if ("ok" in found) return found;
      organizers[side].push(found);
    }
  }
  return { ok: true, organizers };
}

async function ownedBy(db: PrismaClient, ownerId: string): Promise<Organizer[]> {
  const store = prismaOrganizerStore(db);
  return (await Promise.all(ORGANIZER_KINDS.map((kind) => store.organizersOf(ownerId, kind)))).flat();
}

/** The cook's own recipes that have every organizer in `with` and none in `without`, most recently changed first. */
export async function findOrganizedRecipes(
  db: PrismaClient,
  ownerId: string,
  { query, limit, ...named }: NamedOrganizers & { query?: string; limit: number },
): Promise<{ ok: true; recipeIds: string[]; hasMore: boolean } | NamedOrganizersRefusal> {
  const found = organizersNamed(named, await ownedBy(db, ownerId));
  if (!found.ok) return found;
  const refs = (organizers: Organizer[]): OrganizerRef[] => organizers.map(({ kind, slug }) => ({ kind, slug }));
  const filters = { with: refs(found.organizers.with), without: refs(found.organizers.without) };
  if (filters.with.length > ORGANIZER_FILTER_MAX || filters.without.length > ORGANIZER_FILTER_MAX) return refuse(`Give up to ${ORGANIZER_FILTER_MAX} in with and in without`);
  const { username } = await db.user.findUniqueOrThrow({ where: { id: ownerId }, select: { username: true } });
  const page = await searchMyRecipes(db, { ownerId, ownerUsername: username, query, pageSize: limit, organizers: filters });
  return { ok: true, recipeIds: page.recipes.map((recipe) => recipe.id), hasMore: page.hasNextPage };
}

/** Every tag, category and tool of the cook's, with how many recipes have it and its page. */
export async function listOrganizersWithPrisma(db: PrismaClient, ownerId: string) {
  const store = prismaOrganizerStore(db);
  const [tags, categories, tools] = await Promise.all(ORGANIZER_KINDS.map(async (kind) =>
    (await listOrganizers(store, ownerId, kind)).map(({ organizer, recipeCount }) => ({ name: organizer.name, recipeCount, href: organizerHref(organizer) }))));
  return { tags, categories, tools };
}

/** Sets the kinds given, by name, on one of the cook's recipes; null when they have no such recipe. */
export async function organizeRecipeWithPrisma(db: PrismaClient, ownerId: string, recipeId: string, given: { tags?: unknown; categories?: unknown; tools?: unknown }) {
  const store = prismaOrganizerStore(db);
  if ((await store.liveRecipeChefId(recipeId)) !== ownerId) return null;
  const names: [OrganizerKind, string[]][] = [];
  for (const kind of ORGANIZER_KINDS) {
    const field = ORGANIZE_FIELDS[kind];
    const list = given[field];
    if (list === undefined) continue;
    if (!Array.isArray(list) || !list.every((name) => typeof name === "string")) return refuse(`${field} must be a list of names`);
    if (list.some((name: string) => !name.trim())) return refuse(`A name in ${field} is blank. Nothing changed. Send an empty list to take every one off.`);
    names.push([kind, list as string[]]);
  }
  if (!names.length) return refuse("Give tags, categories or tools to set");
  const refused = await saveRecipeOrganizers(store, ownerId, recipeId, names);
  return refused ? refuse(refused) : { ok: true as const, organizers: await recipeOrganizersWithPrisma(db, recipeId) };
}
