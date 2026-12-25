// API v1's answers about how a cook sorts their recipes (docs/api.md, "Tags, categories, tools and smart cookbooks"):
// reading them all at once, setting a recipe's, renaming, merging and deleting one, and smart cookbooks, which are rules
// over them. The rules are Kitchen's; this file turns them into what a client that works offline needs. api-v1.server.ts
// routes to it, authorizes the caller and makes each write safe to send again.
import type { PrismaClient } from "@prisma/client";
import {
  changeSmartCookbookRules,
  createSmartCookbook,
  deleteOrganizer,
  deleteSmartCookbook,
  listSmartCookbooks,
  mergeOrganizers,
  normalizeOrganizerName,
  normalizeSmartCookbookTitle,
  ORGANIZER_FILTER_MAX,
  ORGANIZER_KINDS,
  ORGANIZER_NAME_MAX_LENGTH,
  organizerLinksOf,
  organizerSlug,
  organizersOnRecipe,
  planSmartCookbookRules,
  prismaOrganizerStore,
  prismaSmartCookbookStore,
  renameOrganizerById,
  renameSmartCookbook,
  repointSmartCookbooks,
  setRecipeOrganizers,
  SMART_COOKBOOK_TITLE_MAX_LENGTH,
  type Organizer,
  type OrganizerKind,
  type OrganizerStore,
  type SmartCookbook,
} from "~/domains/kitchen";
import { contentVersion } from "~/domains/platform";
import type { ApiV1ErrorCode } from "~/lib/api-v1-contract.server";
import type { PlanApiResult as ApiResult } from "~/lib/api-v1-plan.server";
import { retryD1Write } from "~/lib/d1-write-retry.server";
import { containsObjectionableContent, OBJECTIONABLE_CONTENT_MESSAGE } from "~/lib/objectionable-terms";

/** The most names of one kind, or organizers to merge, one request takes: a D1 statement binds at most 100 values. */
export const MAX_ORGANIZERS_PER_REQUEST = 50;
/** The version of a recipe that carries no tags, categories or tools, which the full read leaves out. */
export const NO_ORGANIZERS_VERSION = "none";

export type OrganizerCaller = { db: PrismaClient; ownerId: string };
type Body = Record<string, unknown>;

const FIELDS = { tag: "tags", category: "categories", tool: "tools" } as const satisfies Record<OrganizerKind, string>;

function refused(code: ApiV1ErrorCode, message: string, details?: unknown) {
  return { ok: false as const, code, message, details };
}

const invalid = (message: string) => refused("validation_error", message);
const missingOrganizer = (organizerId: string) =>
  refused("not_found", "You have no tag, category or tool with that id", { resource: "organizer", organizerId });
const missingCookbook = (smartCookbookId: string) =>
  refused("not_found", "You have no smart cookbook with that id", { resource: "smart_cookbook", smartCookbookId });

async function organizerPayload({ id, kind, name, slug }: Organizer) {
  return { id, version: await contentVersion([kind, name]), kind, name, slug };
}

async function recipePayload(recipeId: string, organizerIds: string[]) {
  const ids = organizerIds.sort();
  return { recipeId, version: ids.length ? await contentVersion(ids) : NO_ORGANIZERS_VERSION, organizerIds: ids };
}

async function cookbookPayload({ id, title, rules }: SmartCookbook) {
  return { id, version: await contentVersion([title, rules.map(({ side, organizerId }) => [side, organizerId])]), title, rules };
}

async function everyOrganizer(store: OrganizerStore, ownerId: string): Promise<Organizer[]> {
  return (await Promise.all(ORGANIZER_KINDS.map((kind) => store.organizersOf(ownerId, kind)))).flat().sort((a, b) => a.id.localeCompare(b.id));
}

async function everyOrganizerOn(store: OrganizerStore, recipeId: string): Promise<Organizer[]> {
  return (await Promise.all(ORGANIZER_KINDS.map((kind) => organizersOnRecipe(store, recipeId, kind)))).flat();
}

function baseVersionOf(value: unknown): ApiResult<string | undefined> {
  if (value === undefined || (typeof value === "string" && value.trim())) return { ok: true, data: value as string | undefined };
  return invalid("baseVersion must be the version you last read");
}

/** Everything the caller sorts recipes with, or that nothing changed since the version they name. */
export async function readOrganizers({ db, ownerId }: OrganizerCaller, known: string | null) {
  const [organizers, links, cookbooks] = await Promise.all([
    everyOrganizer(prismaOrganizerStore(db), ownerId),
    organizerLinksOf(db, ownerId),
    listSmartCookbooks(prismaSmartCookbookStore(db), ownerId),
  ]);
  const byRecipe = new Map<string, string[]>();
  for (const { recipeId, organizerId } of links) byRecipe.set(recipeId, [...(byRecipe.get(recipeId) ?? []), organizerId]);
  const data = {
    organizers: await Promise.all(organizers.map(organizerPayload)),
    recipes: await Promise.all([...byRecipe].map(([recipeId, carried]) => recipePayload(recipeId, carried))),
    smartCookbooks: await Promise.all(cookbooks.map(cookbookPayload)),
  };
  const version = await contentVersion(data);
  return { ok: true as const, data: known === version ? { changed: false as const, version } : { changed: true as const, version, ...data } };
}

export const RECIPE_ORGANIZERS_FIELDS = ["clientMutationId", "tags", "categories", "tools", "baseVersion"] as const;

export async function setOrganizersOnRecipe({ db, ownerId }: OrganizerCaller, recipeId: string, body: Body) {
  const wanted: [OrganizerKind, string[]][] = [];
  for (const kind of ORGANIZER_KINDS) {
    const names = body[FIELDS[kind]];
    if (names === undefined) continue;
    if (!Array.isArray(names) || names.length > MAX_ORGANIZERS_PER_REQUEST || names.some((name) => normalizeOrganizerName(name) === null)) {
      return invalid(`${FIELDS[kind]} must be a list of at most ${MAX_ORGANIZERS_PER_REQUEST} names, each 1 to ${ORGANIZER_NAME_MAX_LENGTH} characters`);
    }
    if (names.some((name) => containsObjectionableContent(name))) return invalid(`${FIELDS[kind]}: ${OBJECTIONABLE_CONTENT_MESSAGE}`);
    wanted.push([kind, names]);
  }
  if (!wanted.length) return invalid("Send tags, categories or tools");
  const baseVersion = baseVersionOf(body.baseVersion);
  if (!baseVersion.ok) return baseVersion;
  const store = prismaOrganizerStore(db);
  if ((await store.liveRecipeChefId(recipeId)) !== ownerId) return refused("not_found", "You have no recipe with that id", { resource: "recipe", recipeId });
  const before = await everyOrganizerOn(store, recipeId);
  const current = await recipePayload(recipeId, before.map(({ id }) => id));
  const slugs = (names: string[]) => [...new Set(names)].sort().join(" ");
  const done = wanted.every(([kind, names]) =>
    slugs(before.filter((organizer) => organizer.kind === kind).map(({ slug }) => slug)) === slugs(names.map(organizerSlug)));
  if (!done && baseVersion.data !== undefined && baseVersion.data !== current.version) {
    return refused("edit_conflict", "This recipe's tags, categories or tools changed after the version you sent, so they stay as they are now", { recipe: current });
  }
  for (const [kind, names] of wanted) {
    await retryD1Write({ scope: "recipe_organizers.set" }, () => setRecipeOrganizers(store, ownerId, recipeId, kind, names));
  }
  const after = await everyOrganizerOn(store, recipeId);
  return {
    ok: true as const,
    data: { recipe: await recipePayload(recipeId, after.map(({ id }) => id)), organizers: await Promise.all(after.map(organizerPayload)) },
  };
}

async function ownedOrganizer(store: OrganizerStore, ownerId: string, organizerId: string): Promise<Organizer | null> {
  const organizer = await store.find(organizerId);
  return organizer?.ownerId === ownerId ? organizer : null;
}

async function changedOrganizer(organizer: Organizer) {
  return refused("edit_conflict", "This was renamed after the version you sent, so it stays as it is now", { organizer: await organizerPayload(organizer) });
}

export const ORGANIZER_RENAME_FIELDS = ["clientMutationId", "name", "baseVersion"] as const;

export async function renameOrganizer({ db, ownerId }: OrganizerCaller, organizerId: string, body: Body) {
  const name = normalizeOrganizerName(body.name);
  if (name === null) return invalid(`name must be 1 to ${ORGANIZER_NAME_MAX_LENGTH} characters`);
  if (containsObjectionableContent(name)) return invalid(`name: ${OBJECTIONABLE_CONTENT_MESSAGE}`);
  const baseVersion = baseVersionOf(body.baseVersion);
  if (!baseVersion.ok) return baseVersion;
  const store = prismaOrganizerStore(db);
  const organizer = await ownedOrganizer(store, ownerId, organizerId);
  if (!organizer) return missingOrganizer(organizerId);
  const current = await organizerPayload(organizer);
  if (organizer.name !== name && baseVersion.data !== undefined && baseVersion.data !== current.version) return changedOrganizer(organizer);
  const renamed = await retryD1Write({ scope: "organizer.rename" }, () => renameOrganizerById(store, ownerId, organizerId, name));
  if (renamed.ok) return { ok: true as const, data: { organizer: await organizerPayload(renamed.organizer) } };
  if (renamed.reason !== "taken") return missingOrganizer(organizerId);
  return refused("name_taken", `You already have a ${organizer.kind} called that. Merge them instead.`, { organizerId: renamed.conflictId });
}

export const ORGANIZER_MERGE_FIELDS = ["clientMutationId", "organizerIds"] as const;

export async function mergeIntoOrganizer({ db, ownerId }: OrganizerCaller, keepId: string, body: Body) {
  const ids = body.organizerIds;
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_ORGANIZERS_PER_REQUEST || ids.some((id) => typeof id !== "string" || !id || id === keepId)) {
    return invalid(`organizerIds must be 1 to ${MAX_ORGANIZERS_PER_REQUEST} ids of others to merge into this one`);
  }
  const store = prismaOrganizerStore(db);
  const owned = await everyOrganizer(store, ownerId);
  const keep = owned.find(({ id }) => id === keepId);
  if (!keep) return missingOrganizer(keepId);
  // One that is already gone, as when an earlier try got that far, needs nothing more.
  const merging = owned.filter(({ id }) => ids.includes(id));
  if (merging.some(({ kind }) => kind !== keep.kind)) return invalid("Only organizers of one kind can merge: tags with tags, categories with categories, tools with tools");
  await retryD1Write({ scope: "organizer.merge" }, async () => {
    // Cookbooks move first, so a merge that stops halfway still knows which ones to move when it is sent again.
    await repointSmartCookbooks(prismaSmartCookbookStore(db), ownerId, ids, keepId);
    await mergeOrganizers(store, ownerId, keepId, merging.map(({ id }) => id));
  });
  return { ok: true as const, data: { organizer: await organizerPayload(keep), mergedIds: [...new Set(ids as string[])] } };
}

export const ORGANIZER_DELETE_FIELDS = ["clientMutationId", "baseVersion"] as const;

/** Deleting one that is already gone, or was never the caller's, leaves nothing to do. */
export async function removeOrganizer({ db, ownerId }: OrganizerCaller, organizerId: string, body: Body) {
  const baseVersion = baseVersionOf(body.baseVersion);
  if (!baseVersion.ok) return baseVersion;
  const store = prismaOrganizerStore(db);
  const organizer = await ownedOrganizer(store, ownerId, organizerId);
  if (organizer && baseVersion.data !== undefined && baseVersion.data !== (await organizerPayload(organizer)).version) return changedOrganizer(organizer);
  await retryD1Write({ scope: "organizer.delete" }, () => deleteOrganizer(store, ownerId, organizerId));
  return { ok: true as const, data: { removed: true as const, id: organizerId } };
}

const RULE_REFUSALS = {
  "no-rules": invalid("rules must hold at least one rule"),
  "unknown-organizer": invalid("Each rule needs a side, with or without, and the organizerId of one of your tags, categories or tools"),
  "both-sides": invalid("A tag, category or tool can't be on both sides of the rules"),
  "too-many": invalid(`rules can hold at most ${ORGANIZER_FILTER_MAX} on each side`),
};

function rulesOf(value: unknown): ApiResult<{ side: unknown; organizerId: unknown }[]> {
  if (!Array.isArray(value) || value.some((rule) => typeof rule !== "object" || rule === null)) return invalid("rules must be a list of { side, organizerId }");
  return { ok: true, data: value };
}

function titleOf(value: unknown): ApiResult<string> {
  const title = normalizeSmartCookbookTitle(value);
  if (title === null) return invalid(`title must be 1 to ${SMART_COOKBOOK_TITLE_MAX_LENGTH} characters`);
  if (containsObjectionableContent(title)) return invalid(`title: ${OBJECTIONABLE_CONTENT_MESSAGE}`);
  return { ok: true, data: title };
}

function titleTaken(smartCookbookId?: string) {
  return refused("name_taken", "You already have a smart cookbook with that title", { smartCookbookId });
}

export const SMART_COOKBOOK_CREATE_FIELDS = ["clientMutationId", "title", "rules"] as const;

export async function addSmartCookbook({ db, ownerId }: OrganizerCaller, body: Body) {
  const title = titleOf(body.title);
  if (!title.ok) return title;
  const rules = rulesOf(body.rules);
  if (!rules.ok) return rules;
  const store = prismaSmartCookbookStore(db);
  const organizers = prismaOrganizerStore(db);
  const plan = planSmartCookbookRules(rules.data, await everyOrganizer(organizers, ownerId));
  if (!plan.ok) return RULE_REFUSALS[plan.reason];
  return retryD1Write({ scope: "smart_cookbook.create" }, async () => {
    const existing = (await store.listOf(ownerId)).find((cookbook) => cookbook.title === title.data);
    if (existing) {
      // Titles are the cook's own and unique, so the same title with the same rules is this request, sent before.
      const same = JSON.stringify(existing.rules) === JSON.stringify(plan.rules);
      return same ? { ok: true as const, data: { created: false, smartCookbook: await cookbookPayload(existing) } } : titleTaken(existing.id);
    }
    const created = await createSmartCookbook(store, organizers, ownerId, { title: title.data, rules: plan.rules });
    // The title and rules were checked above, so a refusal means another request took the title just now.
    return created.ok ? { ok: true as const, data: { created: true, smartCookbook: await cookbookPayload(created.cookbook) } } : titleTaken();
  });
}

async function ownedCookbook(db: PrismaClient, ownerId: string, id: string): Promise<SmartCookbook | null> {
  const cookbook = await prismaSmartCookbookStore(db).find(id);
  return cookbook?.ownerId === ownerId ? cookbook : null;
}

async function changedCookbook(cookbook: SmartCookbook) {
  return refused("edit_conflict", "This smart cookbook changed after the version you sent, so it stays as it is now", { smartCookbook: await cookbookPayload(cookbook) });
}

export const SMART_COOKBOOK_UPDATE_FIELDS = ["clientMutationId", "title", "rules", "baseVersion"] as const;

export async function changeSmartCookbook({ db, ownerId }: OrganizerCaller, id: string, body: Body) {
  if (body.title === undefined && body.rules === undefined) return invalid("Send a title or rules");
  const baseVersion = baseVersionOf(body.baseVersion);
  if (!baseVersion.ok) return baseVersion;
  const cookbook = await ownedCookbook(db, ownerId, id);
  if (!cookbook) return missingCookbook(id);
  const wanted = { ...cookbook };
  if (body.title !== undefined) {
    const title = titleOf(body.title);
    if (!title.ok) return title;
    wanted.title = title.data;
  }
  const organizers = prismaOrganizerStore(db);
  if (body.rules !== undefined) {
    const rules = rulesOf(body.rules);
    if (!rules.ok) return rules;
    const plan = planSmartCookbookRules(rules.data, await everyOrganizer(organizers, ownerId));
    if (!plan.ok) return RULE_REFUSALS[plan.reason];
    wanted.rules = plan.rules;
  }
  const [now, next] = await Promise.all([cookbookPayload(cookbook), cookbookPayload(wanted)]);
  if (now.version === next.version) return { ok: true as const, data: { smartCookbook: now } };
  if (baseVersion.data !== undefined && baseVersion.data !== now.version) return changedCookbook(cookbook);
  const store = prismaSmartCookbookStore(db);
  const renamed = await retryD1Write({ scope: "smart_cookbook.rename" }, () => renameSmartCookbook(store, ownerId, id, wanted.title));
  if (!renamed.ok) return renamed.reason === "taken" ? titleTaken() : missingCookbook(id);
  if (body.rules !== undefined) {
    await retryD1Write({ scope: "smart_cookbook.rules" }, () => changeSmartCookbookRules(store, organizers, ownerId, id, wanted.rules));
  }
  return { ok: true as const, data: { smartCookbook: next } };
}

export async function removeSmartCookbook({ db, ownerId }: OrganizerCaller, id: string, body: Body) {
  const baseVersion = baseVersionOf(body.baseVersion);
  if (!baseVersion.ok) return baseVersion;
  const cookbook = await ownedCookbook(db, ownerId, id);
  if (cookbook && baseVersion.data !== undefined && baseVersion.data !== (await cookbookPayload(cookbook)).version) return changedCookbook(cookbook);
  await retryD1Write({ scope: "smart_cookbook.delete" }, () => deleteSmartCookbook(prismaSmartCookbookStore(db), ownerId, id));
  return { ok: true as const, data: { removed: true as const, id } };
}
