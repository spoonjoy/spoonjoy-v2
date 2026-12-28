// Every table, and whether "Download my data" (app/lib/account-export.server.ts) has what it holds. A new table fails
// here until someone decides: put it in the file and name its part, or say why a person's file leaves it out.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { AccountExport } from "~/lib/account-export.server";

/** The part of the file that has the table's rows. */
const IN_THE_FILE: Record<string, keyof AccountExport> = {
  User: "account",
  UserCredential: "account",
  OAuth: "account",
  Recipe: "recipes",
  RecipeStep: "recipes",
  StepOutputUse: "recipes",
  Ingredient: "recipes",
  IngredientRef: "recipes",
  Unit: "recipes",
  RecipeCover: "recipes",
  Organizer: "organizers",
  RecipeOrganizer: "recipes",
  ImportSource: "recipes",
  SourceRecord: "recipes",
  Cookbook: "cookbooks",
  RecipeInCookbook: "cookbooks",
  SmartCookbook: "smartCookbooks",
  SmartCookbookRule: "smartCookbooks",
  SavedRecipe: "savedRecipes",
  MealPlan: "mealPlan",
  PlanEntry: "mealPlan",
  PlanRule: "mealPlan",
  ShoppingList: "shoppingList",
  ShoppingListItem: "shoppingList",
  RecipeSpoon: "cooks",
};

const SECRET = "a sign-in secret or link, or the record of one";
const SHARED = "belongs to a household, not to one person";
const PLUMBING = "how Spoonjoy runs, not something a person put in";
const SETTING = "a choice about how Spoonjoy behaves, changed in the app";

const LEFT_OUT: Record<string, string> = {
  AccountEmailToken: SECRET,
  ApiCredential: SECRET,
  AgentConnectionRequest: SECRET,
  PendingAppleLink: SECRET,
  OAuthClient: SECRET,
  OAuthAuthCode: SECRET,
  OAuthConsentTransaction: SECRET,
  OAuthRefreshToken: SECRET,
  OAuthGrant: SECRET,
  OAuthTokenIssuance: SECRET,
  OAuthRefreshLineage: SECRET,
  CalendarFeed: SECRET,
  HouseholdInvite: SECRET,
  ServerInvite: SECRET,
  Household: SHARED,
  HouseholdMember: SHARED,
  HouseholdList: SHARED,
  HouseholdListItem: SHARED,
  HouseholdPlan: SHARED,
  HouseholdPlanEntry: SHARED,
  NotificationPreference: SETTING,
  PushSubscription: SETTING,
  NativePushDevice: SETTING,
  RecipeView: SETTING,
  ChefBlock: SETTING,
  ServerSetting: SETTING,
  ContentReport: "a report to Spoonjoy about someone else's content",
  CookingNow: "how far a cook in progress has got; a finished one is in cooks",
  AppAttestKey: "a key the Apple app made to show it's the real app, tied to no account",
  AppAttestChallenge: "random text the Apple app signs once, tied to no account",
  EmailOutbox: PLUMBING,
  SignUpCode: PLUMBING,
  SignUpCodeSend: PLUMBING,
  ApiIdempotencyKey: PLUMBING,
  ApiMutationTombstone: PLUMBING,
  NativeSyncTombstone: PLUMBING,
  PhotoUpload: PLUMBING,
  ImageGenLedger: PLUMBING,
  ImageGenDailyBudget: PLUMBING,
  NotificationEvent: PLUMBING,
  PhotoCleanup: PLUMBING,
  PhotoSweepRun: PLUMBING,
  ImportJob: PLUMBING,
  ImportUpload: PLUMBING,
  ImportUploadPart: PLUMBING,
  ImportEntityCount: PLUMBING,
  ImportEvent: PLUMBING,
  PlatformJobKey: PLUMBING,
  Waitlist: "an email address left before signing up, tied to no account",
};

describe("what Download my data holds", () => {
  it("decides for every table whether a person's file has it", () => {
    const tables = [...readFileSync("prisma/schema.prisma", "utf8").matchAll(/^model (\w+) /gm)].map((match) => match[1]!);
    expect([...Object.keys(IN_THE_FILE), ...Object.keys(LEFT_OUT)].sort()).toEqual(tables.sort());
  });
});
