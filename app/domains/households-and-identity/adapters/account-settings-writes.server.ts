// The account settings that the website, API v1 and agents' tools all read and save: which notifications a person
// gets, and their profile photo. Each door checks its own request; what is stored, and how, is decided here once.
import type { PrismaClient } from "@prisma/client";
import type { PostHogServerConfig } from "~/lib/analytics-server";
import { retryD1Write } from "~/lib/d1-write-retry.server";
import { deleteStoredImageWithCapture } from "~/lib/image-storage.server";

export interface NotificationPreferenceFlags {
  notifySpoonOnMyRecipe: boolean;
  notifyForkOfMyRecipe: boolean;
  notifyCookbookSaveOfMine: boolean;
  notifyFellowChefOriginCook: boolean;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferenceFlags = {
  notifySpoonOnMyRecipe: true,
  notifyForkOfMyRecipe: true,
  notifyCookbookSaveOfMine: true,
  notifyFellowChefOriginCook: true,
};

type PreferenceDb = Pick<PrismaClient, "notificationPreference">;

function flagsOf(row: NotificationPreferenceFlags): NotificationPreferenceFlags {
  return {
    notifySpoonOnMyRecipe: row.notifySpoonOnMyRecipe,
    notifyForkOfMyRecipe: row.notifyForkOfMyRecipe,
    notifyCookbookSaveOfMine: row.notifyCookbookSaveOfMine,
    notifyFellowChefOriginCook: row.notifyFellowChefOriginCook,
  };
}

/** Which notifications a person gets. Every kind is on until they turn it off. */
export async function readNotificationPreferences(db: PreferenceDb, userId: string): Promise<NotificationPreferenceFlags> {
  const row = await db.notificationPreference.findUnique({ where: { userId } });
  return row ? flagsOf(row) : DEFAULT_NOTIFICATION_PREFERENCES;
}

/** Save the kinds in `changes`, leave the others as they are, and answer all four. */
export async function saveNotificationPreferences(
  db: PreferenceDb,
  userId: string,
  changes: Partial<NotificationPreferenceFlags>,
): Promise<NotificationPreferenceFlags> {
  // An upsert of fixed values by the user's id: running it again leaves the same row.
  return flagsOf(await retryD1Write({ scope: "notification_preference.save" }, () => db.notificationPreference.upsert({
    where: { userId },
    create: { userId, ...changes },
    update: changes,
  })));
}

/** Where profile photos are kept, and where a failed delete is reported. */
export interface ProfilePhotoStorage {
  bucket?: R2Bucket;
  postHogConfig: PostHogServerConfig;
  waitUntil?: (promise: Promise<unknown>) => void;
}

/**
 * Point the account at `photoUrl` (a photo already stored), or at none, then delete the photo it replaced. The account
 * is saved first, so a save that fails leaves the person with the photo they had. A delete that fails is reported and
 * nothing more: the photo is no longer shown. Answers the address of the photo that was replaced.
 */
export async function setProfilePhoto(
  db: Pick<PrismaClient, "user">,
  storage: ProfilePhotoStorage,
  userId: string,
  photoUrl: string | null,
): Promise<string | null> {
  const { photoUrl: replaced } = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { photoUrl: true } });
  await retryD1Write({ scope: photoUrl ? "account.set_photo" : "account.remove_photo" }, () => db.user.update({
    where: { id: userId },
    data: { photoUrl },
  }));
  await deleteStoredImageWithCapture({
    ...storage,
    imageUrl: replaced,
    event: "spoonjoy.storage.avatar_delete_failed",
    distinctId: userId,
  });
  return replaced;
}
