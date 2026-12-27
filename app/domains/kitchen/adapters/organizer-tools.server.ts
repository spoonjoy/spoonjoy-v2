// A cook's tags, categories and tools for callers without a request, such as the MCP tools: list them, set a recipe's,
// and find recipes by them. They keep the web pages' rules (organizer-pages.server.ts); a caller names each one by its
// kind and name.
import type { PrismaClient } from "@prisma/client";
import { retryD1Write } from "~/lib/d1-write-retry.server";
import { searchMyRecipes } from "~/lib/my-recipes-search.server";
import { containsObjectionableContent, OBJECTIONABLE_CONTENT_MESSAGE } from "~/lib/objectionable-terms";
import { deleteOrganizer, listOrganizers, renameOrganizerById } from "../application/organizers";
import { listSmartCookbooks } from "../application/smart-cookbooks";
import { ORGANIZER_KINDS, ORGANIZER_NAME_MAX_LENGTH, normalizeOrganizerName, organizerSlug, parseOrganizerKind, type Organizer, type OrganizerKind } from "../model/organizer";
import { ORGANIZER_FILTER_MAX, type OrganizerRef } from "../model/organizer-filter";
import { mergeOrganizers, type OrganizerMergeDb } from "./organizer-merge.server";
import { ORGANIZE_FIELDS, organizerHref, recipeOrganizersWithPrisma, saveRecipeOrganizers } from "./organizer-pages.server";
import { prismaOrganizerStore } from "./prisma-organizer-store";
import { prismaSmartCookbookStore } from "./prisma-smart-cookbook-store";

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

/** One of the cook's organizers as a caller names it: its kind, and its name in any capitals. */
type NamedOrganizer = { kind: unknown; name: unknown };

/** An organizer as `listOrganizersWithPrisma` gives it, with its kind. It may have changed again since it was read. */
async function counted(db: PrismaClient, organizer: Organizer) {
  const recipeCount = (await prismaOrganizerStore(db).liveRecipeCounts([organizer.id])).get(organizer.id) ?? 0;
  return { kind: organizer.kind, name: organizer.name, recipeCount, href: organizerHref(organizer) };
}

// Each change below looks everything up once and retries only its writes, so a write that landed though its answer was
// lost still reports what it did.

/** Renames one of the cook's organizers everywhere it is used. Asked again, it finds the new name and changes nothing. */
export async function renameNamedOrganizer(db: PrismaClient, ownerId: string, { newName, ...named }: NamedOrganizer & { newName: string }): Promise<
  { ok: true; renamed: boolean; message?: string; organizer: Awaited<ReturnType<typeof counted>> } | NamedOrganizersRefusal
> {
  if (containsObjectionableContent(newName)) return refuse(OBJECTIONABLE_CONTENT_MESSAGE);
  const owned = await ownedBy(db, ownerId);
  const found = organizerNamed("the request", named, owned);
  if ("ok" in found) {
    // A repeat after a lost answer looks like this, and so does a mistyped name: the message says which names there are.
    const already = owned.find((organizer) => organizer.kind === parseOrganizerKind(named.kind) && organizer.name === normalizeOrganizerName(newName));
    return already ? { ok: true as const, renamed: false, message: found.message, organizer: await counted(db, already) } : found;
  }
  const result = await retryD1Write({ scope: "organizer.rename.mcp" }, () => renameOrganizerById(prismaOrganizerStore(db), ownerId, found.id, newName, found.name));
  if (result.ok) return { ok: true as const, renamed: true, organizer: await counted(db, result.organizer) };
  // Another agent renamed or deleted it first: asking again says which names there are now.
  if (result.reason === "not-found") return renameNamedOrganizer(db, ownerId, { ...named, newName });
  return refuse(
    result.reason === "taken"
      ? `There is already a ${found.kind} named that. Use merge_recipe_organizers to make the two one.`
      : `Give the ${found.kind} a name of 1 to ${ORGANIZER_NAME_MAX_LENGTH} characters.`,
  );
}

/** Merges one of the cook's organizers into another of its kind. Asked again, the first is gone and nothing changes. */
export async function mergeNamedOrganizers(on: OrganizerMergeDb, ownerId: string, { into, ...named }: NamedOrganizer & { into: unknown }) {
  const { db } = on;
  const owned = await ownedBy(db, ownerId);
  const keep = organizerNamed("into", { kind: named.kind, name: into }, owned);
  if ("ok" in keep) return keep;
  const from = organizerNamed("the request", named, owned);
  if ("ok" in from) {
    // A repeat after a lost answer looks like this, and so does a mistyped name: the message says which names there are.
    return { ok: true as const, merged: false, message: from.message, organizer: await counted(db, keep) };
  }
  if (from.id === keep.id) return refuse(`Those are the same ${keep.kind}. Give two different ones.`);
  let tries = 0;
  const { kept, merged } = await retryD1Write({ scope: "organizer.merge.mcp" }, () => {
    tries += 1;
    return mergeOrganizers(on, ownerId, keep.id, [from.id]);
  });
  // A second try that finds only the one to keep follows a first that landed though its answer was lost.
  const landed = merged || (kept && tries > 1);
  // Another change merged or deleted one of the two first: asking again says which names there are now.
  if (!landed) return mergeNamedOrganizers(on, ownerId, { ...named, into });
  return { ok: true as const, merged: true, organizer: await counted(db, keep) };
}

/** Deletes one of the cook's organizers and names the smart cookbooks whose rules used it: one that needed it is now empty. */
export async function deleteNamedOrganizer(db: PrismaClient, ownerId: string, named: NamedOrganizer) {
  const found = organizerNamed("the request", named, await ownedBy(db, ownerId));
  if ("ok" in found) {
    // Gone already, or mistyped: nothing is deleted, and the message says which names there are.
    return parseOrganizerKind(named.kind) ? { ok: true as const, deleted: false, message: found.message } : found;
  }
  const smartCookbooks = (await listSmartCookbooks(prismaSmartCookbookStore(db), ownerId))
    .map(({ id, title, rules }) => ({ id, title, sides: rules.filter((rule) => rule.organizerId === found.id).map(({ side }) => side) }))
    .filter(({ sides }) => sides.length > 0)
    .map(({ id, title, sides }) => ({ id, title, nowEmpty: sides.includes("with") }));
  await retryD1Write({ scope: "organizer.delete.mcp" }, () => deleteOrganizer(prismaOrganizerStore(db), ownerId, found.id));
  return { ok: true as const, deleted: true, organizer: { kind: found.kind, name: found.name }, smartCookbooks };
}
