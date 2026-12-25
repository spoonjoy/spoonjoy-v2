// Making and changing a cook's smart cookbooks for callers without a request, such as the MCP tools. They keep the web
// pages' rules and words for a refusal (smart-cookbook-pages.server.ts); what differs is that a caller names a tag,
// category or tool by its kind and name, as every read shows it, instead of by the id a form submits.
import {
  changeSmartCookbookRules,
  createSmartCookbook,
  deleteSmartCookbook,
  renameSmartCookbook,
} from "../application/smart-cookbooks";
import { ORGANIZER_KINDS, organizerSlug, parseOrganizerKind, type Organizer } from "../model/organizer";
import { SMART_COOKBOOK_SIDES, normalizeSmartCookbookTitle, type SmartCookbook, type SmartCookbookRule } from "../model/smart-cookbook";
import { SMART_COOKBOOK_REFUSALS, ownedOrganizers, smartCookbookStores, smartCookbookView, type SmartCookbookView } from "./smart-cookbook-pages.server";

type Databases = Parameters<typeof smartCookbookStores>[0];

/** The tags, categories and tools asked for on each side, as the caller sent them. */
export type NamedSmartCookbookRules = { with?: unknown; without?: unknown };

type Refusal = { ok: false; status: 400 | 404 | 409; message: string };
type Answer = { ok: true; cookbook: SmartCookbookView } | Refusal;

const NAMES_LISTED = 40;
const refuse = (message: string, status: Refusal["status"] = 400): Refusal => ({ ok: false, status, message });
const refusal = (reason: keyof typeof SMART_COOKBOOK_REFUSALS): Refusal => refuse(SMART_COOKBOOK_REFUSALS[reason], reason === "taken" ? 409 : 400);

/** The rules the names stand for, or a refusal that says which name is not the cook's and what they do have. */
function rulesNamed(named: NamedSmartCookbookRules, owned: readonly Organizer[]): { ok: true; rules: SmartCookbookRule[] } | Refusal {
  const rules: SmartCookbookRule[] = [];
  for (const side of SMART_COOKBOOK_SIDES) {
    const list = named[side] ?? [];
    if (!Array.isArray(list)) return refuse(`${side} must be a list, each item with a kind and a name`);
    for (const item of list as unknown[]) {
      const { kind: askedKind, name } = (item ?? {}) as { kind?: unknown; name?: unknown };
      const kind = parseOrganizerKind(askedKind);
      if (!kind || typeof name !== "string" || !name.trim()) {
        return refuse(`Each item in ${side} needs a kind (${ORGANIZER_KINDS.join(", ")}) and a name`);
      }
      const ofKind = owned.filter((organizer) => organizer.kind === kind);
      const organizer = ofKind.find((candidate) => candidate.slug === organizerSlug(name.trim()));
      if (!organizer) {
        const names = ofKind.slice(0, NAMES_LISTED).map((candidate) => candidate.name).join(", ");
        return refuse(`There is no ${kind} named "${name.trim()}". ${names ? `Use one of: ${names}${ofKind.length > NAMES_LISTED ? ", and more" : ""}.` : `The person has no ${kind} yet.`}`);
      }
      rules.push({ side, organizerId: organizer.id });
    }
  }
  return { ok: true, rules };
}

const sameRules = (a: readonly SmartCookbookRule[], b: readonly SmartCookbookRule[]) => {
  const keys = (rules: readonly SmartCookbookRule[]) => [...new Set(rules.map((rule) => `${rule.side}:${rule.organizerId}`))].sort().join();
  return keys(a) === keys(b);
};

/** The cook's smart cookbook with this id, or else this exact title. */
export async function findSmartCookbook(databases: Databases, ownerId: string, { id, title }: { id?: string; title?: string }): Promise<SmartCookbook | null> {
  const { store } = smartCookbookStores(databases);
  if (!id) return (await store.listOf(ownerId)).find((cookbook) => cookbook.title === title) ?? null;
  const cookbook = await store.find(id);
  return cookbook?.ownerId === ownerId ? cookbook : null;
}

/** Makes a smart cookbook. Asking again for one the cook already has, title and rules alike, answers that one. */
export async function makeSmartCookbook(
  databases: Databases,
  ownerId: string,
  { title, ...named }: NamedSmartCookbookRules & { title: string },
): Promise<(Extract<Answer, { ok: true }> & { created: boolean }) | Refusal> {
  const { store, organizers } = smartCookbookStores(databases);
  const owned = await ownedOrganizers(organizers, ownerId);
  const plan = rulesNamed(named, owned);
  if (!plan.ok) return plan;
  const made = await createSmartCookbook(store, organizers, ownerId, { title, rules: plan.rules });
  if (made.ok) return { ok: true, created: true, cookbook: smartCookbookView(made.cookbook, owned) };
  if (made.reason === "taken") {
    const existing = (await store.listOf(ownerId)).find((cookbook) => cookbook.title === normalizeSmartCookbookTitle(title));
    if (existing && sameRules(existing.rules, plan.rules)) return { ok: true, created: false, cookbook: smartCookbookView(existing, owned) };
  }
  return refusal(made.reason);
}

/** Gives a smart cookbook these rules in place of the ones it has. A side left out keeps its rules. */
export async function setSmartCookbookRules(databases: Databases, cookbook: SmartCookbook, named: NamedSmartCookbookRules): Promise<Answer> {
  const { store, organizers } = smartCookbookStores(databases);
  const owned = await ownedOrganizers(organizers, cookbook.ownerId);
  const plan = rulesNamed(named, owned);
  if (!plan.ok) return plan;
  const kept = cookbook.rules.filter((rule) => named[rule.side] === undefined);
  const rules = [...kept, ...plan.rules];
  const changed = await changeSmartCookbookRules(store, organizers, cookbook.ownerId, cookbook.id, rules);
  if (changed.ok) return { ok: true, cookbook: smartCookbookView({ ...cookbook, rules }, owned) };
  return changed.reason === "not-found" ? refuse("Cookbook not found", 404) : refusal(changed.reason);
}

export async function retitleSmartCookbook(databases: Databases, cookbook: SmartCookbook, title: string): Promise<Answer> {
  const { store, organizers } = smartCookbookStores(databases);
  const renamed = await renameSmartCookbook(store, cookbook.ownerId, cookbook.id, title);
  if (renamed.ok) return { ok: true, cookbook: smartCookbookView({ ...cookbook, title: renamed.title }, await ownedOrganizers(organizers, cookbook.ownerId)) };
  return renamed.reason === "not-found" ? refuse("Cookbook not found", 404) : refusal(renamed.reason);
}

/** Deletes a smart cookbook; false when it is already gone. Its recipes and their organizers stay. */
export async function removeSmartCookbook(databases: Databases, cookbook: SmartCookbook): Promise<boolean> {
  return deleteSmartCookbook(smartCookbookStores(databases).store, cookbook.ownerId, cookbook.id);
}
