// Making and changing a cook's smart cookbooks for callers without a request, such as the MCP tools. They keep the web
// pages' rules and words for a refusal (smart-cookbook-pages.server.ts); what differs is that a caller names a tag,
// category or tool by its kind and name, as every read shows it, instead of by the id a form submits.
import {
  changeSmartCookbookRules,
  createSmartCookbook,
  deleteSmartCookbook,
  renameSmartCookbook,
} from "../application/smart-cookbooks";
import type { Organizer } from "../model/organizer";
import { SMART_COOKBOOK_SIDES, normalizeSmartCookbookTitle, type SmartCookbook, type SmartCookbookRule } from "../model/smart-cookbook";
import { organizersNamed, type NamedOrganizers, type NamedOrganizersRefusal } from "./organizer-tools.server";
import { SMART_COOKBOOK_REFUSALS, ownedOrganizers, smartCookbookStores, smartCookbookView, type SmartCookbookView } from "./smart-cookbook-pages.server";

type Databases = Parameters<typeof smartCookbookStores>[0];

type Refusal = NamedOrganizersRefusal | { ok: false; status: 404 | 409; message: string };
type Answer = { ok: true; cookbook: SmartCookbookView } | Refusal;

const refusal = (reason: keyof typeof SMART_COOKBOOK_REFUSALS): Refusal => {
  const message = SMART_COOKBOOK_REFUSALS[reason];
  return reason === "taken" ? { ok: false, status: 409, message } : { ok: false, status: 400, message };
};
const gone: Refusal = { ok: false, status: 404, message: "Cookbook not found" };

/** The rules the names stand for, or a refusal that says which name is not the cook's and what they do have. */
function rulesNamed(named: NamedOrganizers, owned: readonly Organizer[]): { ok: true; rules: SmartCookbookRule[] } | NamedOrganizersRefusal {
  const found = organizersNamed(named, owned);
  if (!found.ok) return found;
  return { ok: true, rules: SMART_COOKBOOK_SIDES.flatMap((side) => found.organizers[side].map(({ id }) => ({ side, organizerId: id }))) };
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
  { title, ...named }: NamedOrganizers & { title: string },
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
export async function setSmartCookbookRules(databases: Databases, cookbook: SmartCookbook, named: NamedOrganizers): Promise<Answer> {
  const { store, organizers } = smartCookbookStores(databases);
  const owned = await ownedOrganizers(organizers, cookbook.ownerId);
  const plan = rulesNamed(named, owned);
  if (!plan.ok) return plan;
  const kept = cookbook.rules.filter((rule) => named[rule.side] === undefined);
  const rules = [...kept, ...plan.rules];
  const changed = await changeSmartCookbookRules(store, organizers, cookbook.ownerId, cookbook.id, rules);
  if (changed.ok) return { ok: true, cookbook: smartCookbookView({ ...cookbook, rules }, owned) };
  return changed.reason === "not-found" ? gone : refusal(changed.reason);
}

export async function retitleSmartCookbook(databases: Databases, cookbook: SmartCookbook, title: string): Promise<Answer> {
  const { store, organizers } = smartCookbookStores(databases);
  const renamed = await renameSmartCookbook(store, cookbook.ownerId, cookbook.id, title);
  if (renamed.ok) return { ok: true, cookbook: smartCookbookView({ ...cookbook, title: renamed.title }, await ownedOrganizers(organizers, cookbook.ownerId)) };
  return renamed.reason === "not-found" ? gone : refusal(renamed.reason);
}

/** Deletes a smart cookbook; false when it is already gone. Its recipes and their organizers stay. */
export async function removeSmartCookbook(databases: Databases, cookbook: SmartCookbook): Promise<boolean> {
  return deleteSmartCookbook(smartCookbookStores(databases).store, cookbook.ownerId, cookbook.id);
}
