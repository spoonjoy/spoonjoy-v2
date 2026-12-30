// @vitest-environment node
// Households by tool: the people, the invite links, the shopping lists they share and their meal plan, by the pages' rules.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authenticateApiToken, createApiCredential } from "~/lib/api-auth.server";
import { db } from "~/lib/db.server";
import { callSpoonjoyMcpTool, listSpoonjoyMcpTools, type SpoonjoyMcpContext } from "~/lib/mcp/spoonjoy-tools.server";
import { neverStill } from "../../helpers/changing-household";
import { cleanupDatabase } from "../../helpers/cleanup";
import { sqliteD1, type SqliteD1 } from "../../helpers/sqlite-d1";
import { createTestUser, getOrCreateIngredientRef, getOrCreateUnit } from "../../utils";

type Household = {
  id: string;
  name: string;
  url: string;
  myRole: string;
  people: { userId: string; username: string; role: string; me: boolean }[];
  shoppingLists: { id: string; name: string; itemCount: number; openCount: number }[];
  invites: { id: string; role: string }[];
};
type Answer = {
  household: Household;
  households: Household[];
  invite: { id: string; url: string; role: string };
  joined: boolean;
  shoppingList: { id: string; householdId: string; url: string; canEdit: boolean; items: { id: string; text: string; checked: boolean; addedBy: string | null }[] };
  meal: { id: string };
  mealPlan: { calendarLinkMadeAt: string | null; days: { date: string; meals: { title: string }[] }[] };
};

const DAY = "2026-11-25";

describe("household tools", () => {
  let d1: SqliteD1;

  beforeEach(async () => {
    await cleanupDatabase();
    d1 = sqliteD1();
  });

  afterEach(async () => {
    d1.close();
    await cleanupDatabase();
  });

  async function signedIn(scopes = ["kitchen:read", "kitchen:write"]) {
    const user = await db.user.create({ data: createTestUser() });
    const { token } = await createApiCredential(db, user.id, "Home", { scopes });
    const context = { db, principal: await authenticateApiToken(db, token), env: { DB: d1.binding } } as unknown as SpoonjoyMcpContext;
    const call = async (name: string, args: Record<string, unknown> = {}) => JSON.parse(await callSpoonjoyMcpTool(name, args, context)) as Answer;
    return { user, context, call };
  }

  /** A household with an owner, and someone who joined it by link in `role`. */
  async function sharedHome(role?: "member" | "viewer") {
    const owner = await signedIn();
    const guest = await signedIn();
    const { household } = await owner.call("create_household", { name: " Home " });
    const { invite } = await owner.call("invite_to_household", { householdId: household.id, role });
    await guest.call("join_household", { inviteUrl: invite.url });
    return { owner, guest, householdId: household.id };
  }

  it("lists reads as reads, and what can't be undone as destructive", () => {
    const tool = (name: string) => listSpoonjoyMcpTools().find((candidate) => candidate.name === name)!;
    expect(tool("list_households").annotations.readOnlyHint).toBe(true);
    for (const name of ["remove_household_member", "turn_off_household_invite", "delete_household_list"]) {
      expect(tool(name).annotations.destructiveHint, name).toBe(true);
    }
  });

  it("starts a household, brings someone in by link and shows each person their own view of it", async () => {
    const owner = await signedIn();
    const guest = await signedIn();
    expect(await owner.call("list_households")).toEqual({ households: [] });
    const { household } = await owner.call("create_household", { name: " Home " });
    expect(household).toMatchObject({ name: "Home", url: `https://spoonjoy.app/households/${household.id}`, myRole: "owner", shoppingLists: [], invites: [] });
    expect(household.people).toEqual([{ userId: owner.user.id, username: owner.user.username, role: "owner", me: true }]);

    const { invite } = await owner.call("invite_to_household", { householdId: household.id });
    expect(invite).toMatchObject({ role: "member", url: expect.stringMatching(/^https:\/\/spoonjoy\.app\/join\/[\w-]{43}$/) });
    expect((await owner.call("list_households")).households[0].invites).toMatchObject([{ id: invite.id, role: "member" }]);

    const joined = await guest.call("join_household", { inviteUrl: ` ${invite.url}/?from=mail#top ` });
    expect(joined).toMatchObject({ joined: true, household: { myRole: "member", invites: [] } });
    expect(await guest.call("join_household", { inviteUrl: invite.url })).toMatchObject({ joined: false });
    await expect((await signedIn()).call("join_household", { inviteUrl: invite.url })).rejects.toMatchObject({ message: "This invite has already been used.", status: 400 });
    expect((await owner.call("list_households")).households[0]).toMatchObject({ invites: [], people: [{ me: true }, { userId: guest.user.id, me: false }] });
  });

  it("makes a link only one address's account can use, and refuses an address it can't bind to", async () => {
    const owner = await signedIn();
    const guest = await signedIn();
    const stranger = await signedIn();
    const { household } = await owner.call("create_household", { name: "Home" });
    const { invite } = await owner.call("invite_to_household", { householdId: household.id, email: ` ${guest.user.email.toUpperCase()} ` });
    expect(invite).toMatchObject({ role: "member", email: guest.user.email.toLowerCase(), url: expect.stringContaining("/join/") });
    await expect(stranger.call("join_household", { inviteUrl: invite.url })).rejects.toThrow("This invite is for a different email address.");
    expect(await guest.call("join_household", { inviteUrl: invite.url })).toMatchObject({ joined: true });
    for (const email of ["", "not-an-address"]) {
      await expect(owner.call("invite_to_household", { householdId: household.id, email })).rejects.toMatchObject({ status: 400, message: "That email address doesn't look right." });
    }
    expect((await owner.call("list_households")).households[0].invites).toEqual([]);
  });

  it("lets an owner rename it, change a role, turn off an invite and take someone out, and refuses a member", async () => {
    const { owner, guest, householdId } = await sharedHome();
    expect((await owner.call("rename_household", { householdId, name: "Cabin" })).household.name).toBe("Cabin");
    await expect(owner.call("rename_household", { householdId })).rejects.toMatchObject({ message: "name is required", status: 400 });
    await expect(owner.call("rename_household", { householdId, name: null })).rejects.toMatchObject({ message: "name is required", status: 400 });
    await expect(owner.call("rename_household", { householdId, name: "" })).rejects.toMatchObject({ message: "Give the household a name.", status: 400 });
    await expect(owner.call("rename_household", { householdId, name: "Porn" })).rejects.toMatchObject({ status: 400 });
    for (const [name, args] of [
      ["rename_household", { name: "Mine" }],
      ["invite_to_household", {}],
      ["set_household_role", { userId: owner.user.id, role: "viewer" }],
      ["remove_household_member", { userId: owner.user.id }],
      ["turn_off_household_invite", { inviteId: "any" }],
    ] as const) {
      await expect(guest.call(name, { householdId, ...args }), name).rejects.toMatchObject({ status: 403 });
    }

    const { invite } = await owner.call("invite_to_household", { householdId, role: "viewer" });
    expect((await owner.call("turn_off_household_invite", { householdId, inviteId: invite.id })).household.invites).toEqual([]);
    await expect((await signedIn()).call("join_household", { inviteUrl: invite.url })).rejects.toThrow("This invite was turned off");

    const { household } = await owner.call("set_household_role", { householdId, userId: guest.user.id, role: "viewer" });
    expect(household.people[1]).toMatchObject({ userId: guest.user.id, role: "viewer" });
    expect((await owner.call("remove_household_member", { householdId, userId: guest.user.id })).household.people).toHaveLength(1);
    expect(await guest.call("list_households")).toEqual({ households: [] });
  });

  it("leaves with one's own id, except as the last owner of a household others are in", async () => {
    const { owner, guest, householdId } = await sharedHome();
    await expect(owner.call("remove_household_member", { householdId, userId: owner.user.id })).rejects.toThrow("Make someone else an owner before you leave.");
    expect(await guest.call("remove_household_member", { householdId, userId: guest.user.id })).toEqual({ removed: true, household: null, deleted: null });
    expect((await owner.call("list_households")).households[0].people).toHaveLength(1);
  });

  it("says what was deleted when the last person leaves, going by who is there then", async () => {
    const { owner, guest, householdId } = await sharedHome();
    const { shoppingList } = await owner.call("create_household_list", { householdId, name: "Costco" });
    await owner.call("add_shopping_list_item", { listId: shoppingList.id, name: "salt" });
    const { household } = await owner.call("remove_household_member", { householdId, userId: guest.user.id });
    expect(household.people).toHaveLength(1);
    expect(await owner.call("remove_household_member", { householdId, userId: owner.user.id })).toEqual({
      removed: true,
      household: null,
      deleted: { name: household.name, shoppingLists: [{ id: shoppingList.id, name: "Costco", itemCount: 1, openCount: 1 }] },
    });
    expect(await owner.call("list_households")).toEqual({ households: [] });
    await expect(owner.call("remove_household_member", { householdId, userId: owner.user.id })).rejects.toMatchObject({ message: "Household not found", status: 404 });
  });

  it('says "whole" once on a shared list for a food whose own name starts with it', async () => {
    const { owner, householdId } = await sharedHome();
    const { shoppingList } = await owner.call("create_household_list", { householdId, name: "Groceries" });
    const cloves = { listId: shoppingList.id, name: "whole cloves", quantity: 5, unit: "whole" };
    expect((await owner.call("add_shopping_list_item", cloves)).shoppingList.items).toMatchObject([{ text: "5 whole cloves" }]);
  });

  it("keeps a shared list with the shopping-list tools, apart from the person's own list", async () => {
    const { owner, guest, householdId } = await sharedHome();
    const { shoppingList } = await owner.call("create_household_list", { householdId, name: "Groceries" });
    const listId = shoppingList.id;
    expect(shoppingList).toMatchObject({ householdId, canEdit: true, items: [], url: `https://spoonjoy.app/households/${householdId}/lists/${listId}` });

    const tomatoes = { listId, name: "tomatoes", quantity: 2, unit: "cans", idempotencyKey: "retry-tomatoes" };
    await guest.call("add_shopping_list_item", tomatoes);
    await guest.call("add_shopping_list_item", tomatoes);
    const { items } = (await owner.call("add_shopping_list_item", { listId, name: "salt" })).shoppingList;
    expect(items).toMatchObject([
      { text: "2 cans tomatoes", checked: false, addedBy: guest.user.username },
      { text: "salt", addedBy: owner.user.username },
    ]);
    expect((await owner.call("set_shopping_list_item_checked", { listId, itemId: items[0].id, checked: true })).shoppingList.items[0].checked).toBe(true);
    expect((await owner.call("list_households")).households[0].shoppingLists).toEqual([{ id: listId, name: "Groceries", itemCount: 2, openCount: 1 }]);
    await expect(owner.call("set_shopping_list_item_checked", { listId, itemId: "gone", checked: true })).rejects.toMatchObject({ message: "Shopping list item not found", status: 404 });
    expect((await owner.call("remove_shopping_list_item", { listId, itemId: items[0].id })).shoppingList.items).toHaveLength(1);
    expect((await guest.call("get_shopping_list", { listId })).shoppingList.items.map((item) => item.text)).toEqual(["salt"]);
    expect((await guest.call("get_shopping_list")).shoppingList.items).toEqual([]);

    // Someone outside the household can't tell the list exists.
    const stranger = await signedIn();
    for (const id of [listId, "gone"]) {
      await expect(stranger.call("get_shopping_list", { listId: id })).rejects.toMatchObject({ message: "Shopping list not found", status: 404 });
    }
    await expect(guest.call("delete_household_list", { listId })).rejects.toMatchObject({ status: 403 });
    expect(await owner.call("delete_household_list", { listId })).toEqual({ deleted: true });
    expect((await owner.call("list_households")).households[0].shoppingLists).toEqual([]);
  });

  it("plans on the household's plan and shops for it onto one of its lists", async () => {
    const { owner, guest, householdId } = await sharedHome();
    const unit = await getOrCreateUnit(db, "whole");
    const lemon = await getOrCreateIngredientRef(db, "lemon");
    const recipe = await db.recipe.create({ data: { title: "Lemon rice", chefId: owner.user.id, visibility: "household" } });
    await db.recipeStep.create({ data: { recipeId: recipe.id, stepNum: 1, description: "Squeeze" } });
    await db.ingredient.create({ data: { recipeId: recipe.id, stepNum: 1, quantity: 2, unitId: unit.id, ingredientRefId: lemon.id } });

    // The guest plans the owner's household recipe, and both see it, on this plan and not their own.
    const { meal } = await guest.call("plan_meal", { householdId, date: DAY, mealType: "dinner", recipeId: recipe.id });
    const planned = ({ mealPlan }: Answer) => mealPlan.days.flatMap((day) => day.meals.map((entry) => entry.title));
    const week = await owner.call("get_meal_plan", { householdId, week: DAY });
    expect(planned(week)).toEqual(["Lemon rice"]);
    expect(week.mealPlan.calendarLinkMadeAt).toBeNull();
    expect(planned(await guest.call("get_meal_plan", { week: DAY }))).toEqual([]);

    const days = { from: DAY, to: DAY };
    const { shoppingList: { id: listId } } = await owner.call("create_household_list", { householdId, name: "Groceries" });
    expect(await owner.call("add_meal_plan_to_shopping_list", { householdId, listId, ...days })).toEqual({ added: 1, missing: 0 });
    expect(await owner.call("add_meal_plan_to_shopping_list", { householdId, listId, ...days })).toEqual({ added: 0, missing: 0 });
    expect((await guest.call("get_shopping_list", { listId })).shoppingList.items.map((item) => item.text)).toEqual(["2 whole lemon"]);
    await expect(owner.call("add_meal_plan_to_shopping_list", { householdId, ...days })).rejects.toThrow("Give listId, one of the household's shopping lists");
    await expect(owner.call("add_meal_plan_to_shopping_list", { householdId, listId: "gone", ...days })).rejects.toThrow("Give listId, one of the household's shopping lists");
    await expect(owner.call("add_meal_plan_to_shopping_list", { listId, ...days })).rejects.toThrow("listId goes with householdId");

    expect(await owner.call("remove_meal_plan_entry", { householdId, entryId: meal.id })).toEqual({ removed: true });
    await expect((await signedIn()).call("get_meal_plan", { householdId })).rejects.toMatchObject({ message: "Household not found", status: 404 });
  });

  it("lets a view-only member read the shared list and plan, and change neither", async () => {
    const { owner, guest, householdId } = await sharedHome("viewer");
    const { shoppingList: { id: listId } } = await owner.call("create_household_list", { householdId, name: "Groceries" });
    expect((await guest.call("get_shopping_list", { listId })).shoppingList.canEdit).toBe(false);
    expect((await guest.call("get_meal_plan", { householdId })).mealPlan.days).toHaveLength(7);
    for (const [name, args] of [
      ["add_shopping_list_item", { listId, name: "salt" }],
      ["create_household_list", { householdId, name: "Mine" }],
      ["plan_meal", { householdId, date: DAY, mealType: "dinner", title: "Out" }],
      ["remove_meal_plan_entry", { householdId, entryId: "any" }],
      ["add_meal_plan_to_shopping_list", { householdId, listId, from: DAY, to: DAY }],
    ] as const) {
      await expect(guest.call(name, args), name).rejects.toMatchObject({ status: 403 });
    }
  });

  it("doesn't find a household someone was taken out of while it was being read", async () => {
    const { guest, householdId } = await sharedHome();
    const prepare = d1.binding.prepare;
    vi.spyOn(d1.binding, "prepare").mockImplementation((sql) => {
      if (sql.includes('FROM "Household" WHERE "id" = ?')) {
        void prepare(`DELETE FROM "HouseholdMember" WHERE "householdId" = ? AND "userId" = ?`).bind(householdId, guest.user.id).run();
      }
      return prepare(sql);
    });
    await expect(guest.call("list_households")).rejects.toMatchObject({ message: "Household not found", status: 404 });
  });

  it("answers no households for an owner email with no account, and says when the server has none", async () => {
    const { context } = await signedIn();
    const local = { db, defaultOwnerEmail: "new-cook@example.test", env: context.env } as SpoonjoyMcpContext;
    expect(JSON.parse(await callSpoonjoyMcpTool("list_households", {}, local))).toEqual({ households: [] });
    await expect(callSpoonjoyMcpTool("list_households", {}, { ...context, env: null } as SpoonjoyMcpContext)).rejects.toMatchObject({ message: "This server has no households.", status: 503 });
    await expect(callSpoonjoyMcpTool("list_households", {}, { ...context, env: {} } as SpoonjoyMcpContext)).rejects.toMatchObject({ status: 503 });
  });

  it("says to try again when the household changes under every try", async () => {
    const { owner, guest, householdId } = await sharedHome();
    owner.context.env = { DB: neverStill(d1.binding) } as unknown as typeof owner.context.env;
    await expect(owner.call("set_household_role", { householdId, userId: guest.user.id, role: "viewer" }))
      .rejects.toMatchObject({ message: "The household just changed. Try again.", status: 503 });
  });
});
