// Loaders and the action behind the smart cookbook pages: the form that makes one, the page of recipes it fills with,
// and the cook's list of them on Cookbooks. Every one is the cook's own. On the Worker they read and write D1 directly
// and build no Prisma client (d1-smart-cookbook-store.ts says why); Prisma is the path where there is no binding (unit
// tests, scripts).
import type { AppLoadContext } from "react-router";
import { data, redirect } from "react-router";
import type { PrismaClient } from "@prisma/client";
import { requestD1, type D1ReadDatabase } from "~/lib/d1-read.server";
import { normalizeMyRecipesPage } from "~/lib/my-recipes-search.server";
import { OBJECTIONABLE_CONTENT_MESSAGE, containsObjectionableContent } from "~/lib/objectionable-terms";
import { isFromSameForm, savedEarlierAnswer, sentForm } from "~/lib/d1-write-retry.server";
import { getRequestDb } from "~/lib/route-platform.server";
import { requireUserId } from "~/lib/session.server";
import {
  changeSmartCookbookRules,
  createSmartCookbook,
  deleteSmartCookbook,
  listSmartCookbooks,
  renameSmartCookbook,
  smartCookbookFill,
  type CreateSmartCookbookResult,
  type OrganizerReader,
  type SmartCookbookStore,
} from "../application/smart-cookbooks";
import { ORGANIZER_KINDS, type Organizer, type OrganizerKind } from "../model/organizer";
import { SMART_COOKBOOK_SIDES, SMART_COOKBOOK_TITLE_MAX_LENGTH, type SmartCookbook, type SmartCookbookSide } from "../model/smart-cookbook";
import { ORGANIZER_FILTER_MAX } from "../model/organizer-filter";
import { d1OrganizerReader, d1SmartCookbookStore } from "./d1-smart-cookbook-store";
import { prismaOrganizerStore } from "./prisma-organizer-store";
import { prismaSmartCookbookStore } from "./prisma-smart-cookbook-store";
import { readSmartCookbookRecipes } from "./smart-cookbook-recipes.server";

type Args = { request: Request; context: AppLoadContext };

function notFound(): never {
  throw new Response("Not Found", { status: 404 });
}

type Stores = { store: SmartCookbookStore; organizers: OrganizerReader; source: { d1: D1ReadDatabase } | { d1: null; db: PrismaClient } };

/** The stores on the request's D1 binding, or on Prisma where there is none. */
async function storesFor(context: AppLoadContext): Promise<Stores> {
  const d1 = requestD1(context);
  return smartCookbookStores(d1 ? { d1 } : { d1: null, db: await getRequestDb(context) });
}

/** The stores on a D1 binding, or on Prisma where the caller has none. */
export function smartCookbookStores(source: Stores["source"]): Stores {
  if (source.d1) return { store: d1SmartCookbookStore(source.d1), organizers: d1OrganizerReader(source.d1), source };
  return { store: prismaSmartCookbookStore(source.db), organizers: prismaOrganizerStore(source.db), source };
}

/** The signed-in cook and the stores. */
async function smartCookbooksRequest(request: Request, context: AppLoadContext): Promise<Stores & { userId: string }> {
  const userId = await requireUserId(request, "/login", context.cloudflare?.env);
  return { userId, ...(await storesFor(context)) };
}

/** What each kind is called on a rule's row and chip. */
const KIND_NAME: Record<OrganizerKind, string> = { tag: "Tag", category: "Category", tool: "Tool" };
const SEGMENT: Record<OrganizerKind, string> = { tag: "tags", category: "categories", tool: "tools" };

/** One organizer a rule can name: its id submits, its name shows, and its kind is the second line. */
export type SmartCookbookChoice = { value: string; label: string; description: string };

export async function ownedOrganizers(organizers: OrganizerReader, userId: string): Promise<Organizer[]> {
  const byKind = await Promise.all(ORGANIZER_KINDS.map((kind) => organizers.organizersOf(userId, kind)));
  return byKind.flatMap((list) => list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })));
}

/** One of a cookbook's rules as its page shows it: the organizer's name and page, or that it is gone. */
export type SmartCookbookRuleView = { side: SmartCookbookSide; name: string; kind: string; href: string } | { side: SmartCookbookSide; gone: true };

function ruleViews(cookbook: SmartCookbook, organizers: Organizer[]): SmartCookbookRuleView[] {
  const byId = new Map(organizers.map((organizer) => [organizer.id, organizer]));
  return cookbook.rules.map(({ side, organizerId }) => {
    const organizer = byId.get(organizerId);
    if (!organizer) return { side, gone: true as const };
    return { side, name: organizer.name, kind: KIND_NAME[organizer.kind], href: `/${SEGMENT[organizer.kind]}/${organizer.slug}` };
  });
}

/** A smart cookbook as the Cookbooks page and the tools list it. */
export type SmartCookbookView = { id: string; title: string; rules: SmartCookbookRuleView[] };

export function smartCookbookView(cookbook: SmartCookbook, organizers: Organizer[]): SmartCookbookView {
  return { id: cookbook.id, title: cookbook.title, rules: ruleViews(cookbook, organizers) };
}

/** The cook's smart cookbooks for the Cookbooks page, each with its rules. */
export async function smartCookbookListFor(context: AppLoadContext, userId: string) {
  return smartCookbookList(await storesFor(context), userId);
}

/** The same list on Prisma, for callers without a request, such as the MCP tools. */
export async function smartCookbookListWithPrisma(db: PrismaClient, userId: string) {
  return smartCookbookList({ store: prismaSmartCookbookStore(db), organizers: prismaOrganizerStore(db) }, userId);
}

async function smartCookbookList({ store, organizers: reader }: Pick<Stores, "store" | "organizers">, userId: string) {
  const organizers = await ownedOrganizers(reader, userId);
  const cookbooks = await listSmartCookbooks(store, userId);
  return cookbooks.map((cookbook) => smartCookbookView(cookbook, organizers));
}

/**
 * One of the cook's smart cookbooks, found by id or exact title, as its page shows it (smartCookbookPageLoader): its
 * rules and the first page of the recipes they keep. On Prisma, for callers without a request, such as the MCP tools.
 */
export async function smartCookbookPageWithPrisma(db: PrismaClient, userId: string, { id, title }: { id?: string; title?: string }) {
  const store = prismaSmartCookbookStore(db);
  const organizers = prismaOrganizerStore(db);
  const found = id ? await store.find(id) : (await store.listOf(userId)).find((cookbook) => cookbook.title === title);
  const fill = found ? await smartCookbookFill(store, organizers, userId, found.id) : null;
  if (!fill) return null;
  const rules = ruleViews(fill.cookbook, await ownedOrganizers(organizers, userId));
  const filled = fill.filters
    ? await readSmartCookbookRecipes({ d1: null, db }, { ownerId: userId, filters: fill.filters, page: 1 })
    : { total: 0, hasNextPage: false, recipes: [] };
  return { id: fill.cookbook.id, title: fill.cookbook.title, rules, total: filled.total, hasNextPage: filled.hasNextPage, recipes: filled.recipes };
}

function choicesFrom(owned: Organizer[]): SmartCookbookChoice[] {
  return owned.map((organizer) => ({ value: organizer.id, label: organizer.name, description: KIND_NAME[organizer.kind] }));
}

/** The organizer ids a rules form sends on each side, as rules in the order sent. */
function rulesFrom(form: FormData) {
  return SMART_COOKBOOK_SIDES.flatMap((side) => form.getAll(side).map((organizerId) => ({ side, organizerId: String(organizerId) })));
}

/** The new smart cookbook form: every organizer the cook has, to pick rules from. */
export async function newSmartCookbookLoader({ request, context }: Args) {
  const { userId, organizers } = await smartCookbooksRequest(request, context);
  return { choices: choicesFrom(await ownedOrganizers(organizers, userId)), titleMaxLength: SMART_COOKBOOK_TITLE_MAX_LENGTH };
}

export const SMART_COOKBOOK_REFUSALS: Record<Exclude<CreateSmartCookbookResult, { ok: true }>["reason"], string> = {
  "invalid-title": `Give the cookbook a title of ${SMART_COOKBOOK_TITLE_MAX_LENGTH} characters or fewer.`,
  taken: "You already have a smart cookbook with this title.",
  "no-rules": "Pick at least one tag, category or tool for the cookbook to fill with or leave out.",
  // Deleted in another tab since the form loaded.
  "unknown-organizer": "One of those tags, categories or tools is gone. Pick again.",
  "both-sides": "A tag, category or tool can't be both in and out. Remove it from one side.",
  "too-many": `Pick up to ${ORGANIZER_FILTER_MAX} on each side.`,
};

/**
 * Makes the smart cookbook and opens it, or refuses with why and keeps what the cook typed. Sent again after a lost
 * answer, the same form opens the one the first send made, or says it is there when the form has changed since.
 */
export async function newSmartCookbookAction({ request, context }: Args) {
  const { userId, store, organizers } = await smartCookbooksRequest(request, context);
  const form = await request.formData();
  const title = form.get("title");
  const values = { title: typeof title === "string" ? title : "", with: form.getAll("with").map(String), without: form.getAll("without").map(String) };
  if (containsObjectionableContent(values.title)) return data({ error: OBJECTIONABLE_CONTENT_MESSAGE, values }, { status: 400 });
  const sent = await sentForm("smart-cookbook", userId, form, "token");
  const savedBefore = async () => {
    const earlier = (await listSmartCookbooks(store, userId)).find((cookbook) => isFromSameForm(sent, cookbook.id));
    if (!earlier) return null;
    const href = `/cookbooks/smart/${earlier.id}`;
    return earlier.id === sent.id ? redirect(href) : savedEarlierAnswer(sent, { id: earlier.id, name: `“${earlier.title}”`, href }, { values });
  };
  const before = await savedBefore();
  if (before) return before;
  const result = await createSmartCookbook(store, organizers, userId, { ...sent, title, rules: rulesFrom(form) });
  // The same form sent twice at once takes its own title.
  const twin = !result.ok && result.reason === "taken" ? await savedBefore() : null;
  if (twin) return twin;
  if (!result.ok) return data({ error: SMART_COOKBOOK_REFUSALS[result.reason], values }, { status: 400 });
  return redirect(`/cookbooks/smart/${result.cookbook.id}`);
}

/** A smart cookbook page's own forms: change its rules, rename it, or delete it (its recipes stay). */
export async function smartCookbookPageAction({ request, context, cookbookId }: Args & { cookbookId: string }) {
  const { userId, store, organizers } = await smartCookbooksRequest(request, context);
  const form = await request.formData();
  const refuse = (error: string) => data({ error }, { status: 400 });
  switch (form.get("intent")) {
    case "rules": {
      const result = await changeSmartCookbookRules(store, organizers, userId, cookbookId, rulesFrom(form));
      if (result.ok) return { rulesSaved: true };
      if (result.reason === "not-found") notFound();
      return refuse(SMART_COOKBOOK_REFUSALS[result.reason]);
    }
    case "rename": {
      const title = form.get("title");
      if (typeof title === "string" && containsObjectionableContent(title)) return refuse(OBJECTIONABLE_CONTENT_MESSAGE);
      const result = await renameSmartCookbook(store, userId, cookbookId, title);
      if (result.ok) return { renamed: result.title };
      if (result.reason === "not-found") notFound();
      return refuse(SMART_COOKBOOK_REFUSALS[result.reason]);
    }
    case "delete":
      // Gone already (another tab) ends in the same place.
      await deleteSmartCookbook(store, userId, cookbookId);
      return redirect("/cookbooks");
    default:
      return refuse("Choose Save rules, Rename or Delete.");
  }
}

/** A smart cookbook's page: its rules, and a page of the cook's recipes that match them (newest first, with covers) and how many match. */
export async function smartCookbookPageLoader({ request, context, cookbookId }: Args & { cookbookId: string }) {
  const { userId, store, organizers, source } = await smartCookbooksRequest(request, context);
  const fill = await smartCookbookFill(store, organizers, userId, cookbookId);
  if (!fill) notFound();
  const owned = await ownedOrganizers(organizers, userId);
  const rules = ruleViews(fill.cookbook, owned);
  // What the rules form offers and starts from: a rule on an organizer that is gone has nothing to pick, so it drops.
  const ownedIds = new Set(owned.map((organizer) => organizer.id));
  const chosen = Object.fromEntries(SMART_COOKBOOK_SIDES.map((side) => [
    side,
    fill.cookbook.rules.filter((rule) => rule.side === side && ownedIds.has(rule.organizerId)).map((rule) => rule.organizerId),
  ])) as Record<SmartCookbookSide, string[]>;
  const ruleForm = { choices: choicesFrom(owned), chosen };
  const cookbook = { id: fill.cookbook.id, title: fill.cookbook.title };
  const page = normalizeMyRecipesPage(new URL(request.url).searchParams.get("page"));
  if (!fill.filters) return { cookbook, rules, ruleForm, missing: true, total: 0, page: 1, hasPreviousPage: false, hasNextPage: false, recipes: [] };
  const result = await readSmartCookbookRecipes(source, { ownerId: userId, filters: fill.filters, page });
  return { cookbook, rules, ruleForm, missing: false, ...result };
}
