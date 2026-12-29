// Households and Identity (supporting): users, households, membership and roles, invites, and every way to sign in.
// Its public surface: code outside this context imports only from "~/domains/households-and-identity" (docs/domains.md).
export * from "./model/household";
export * from "./model/invite";
export * from "./application/household-store";
export * from "./application/households.server";
export { chefIdsFromD1Rows, chefIdsSharingWithD1Query, d1HouseholdStore } from "./adapters/d1-household-store.server";
export { householdsRequest, kitchenHouseholds } from "./adapters/households-route.server";
export { householdDeparture, type HouseholdDeparture } from "./adapters/household-departure.server";
export { prismaHouseholdChefIds, type HouseholdMemberReader } from "./adapters/prisma-household-chef-ids.server";
export {
  DEFAULT_NOTIFICATION_PREFERENCES,
  readNotificationPreferences,
  saveNotificationPreferences,
  setProfilePhoto,
  type NotificationPreferenceFlags,
  type ProfilePhotoStorage,
} from "./adapters/account-settings-writes.server";
export * from "./model/sign-up-code";
export * from "./adapters/sign-up-code.server";
