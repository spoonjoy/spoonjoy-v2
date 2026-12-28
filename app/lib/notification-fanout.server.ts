/**
 * Notification fan-out helper for `fellow_chef_origin_cook`.
 *
 * When a chef creates an origin-cook spoon (their own first cook of a new
 * recipe of theirs), the chefs who count them as a fellow chef are notified:
 * those who have cooked, forked or saved one of their recipes, which is
 * `listKitchenVisitors`. Only chefs who may read the new recipe are told.
 * This is the only multi-recipient trigger in D-006.
 *
 * The fan-out is capped at 100 recipients (the max page size on
 * `listKitchenVisitors`) for MVP-scale data. If production measurement ever
 * shows this exceeds the cap or becomes a hot path, open a fresh `SJ-*`
 * for a materialized chef-graph + streaming fan-out rather than
 * premature optimization.
 *
 * The helper is pure: all platform-coupled deps (`waitUntil`, `sendPush`,
 * `listKitchenVisitors`) are injected so it can be unit-tested in plain Node.
 */

import type { PrismaClient } from "@prisma/client";
import {
  enqueueNotification,
  type NotificationDispatchDeps,
} from "~/lib/notification-dispatch.server";
import { prismaHouseholdChefIds } from "~/domains/households-and-identity";
import { canRead } from "~/domains/kitchen";
import { captureException } from "~/lib/analytics-server";
import {
  listKitchenVisitors as realListKitchenVisitors,
  type FellowChefListResult,
  type ListFellowChefsOptions,
} from "~/lib/fellow-chefs.server";

export interface FanoutFellowChefOriginCookInput {
  spoonerId: string;
  recipeId: string;
  recipeTitle: string;
  spoonerUsername: string;
}

export interface FanoutFellowChefOriginCookDeps extends NotificationDispatchDeps {
  listKitchenVisitors?: (
    db: PrismaClient,
    profileUserId: string,
    opts: ListFellowChefsOptions,
  ) => Promise<FellowChefListResult>;
}

export interface FanoutFellowChefOriginCookResult {
  recipientsNotified: number;
}

const FANOUT_LIMIT = 100;

export async function fanoutFellowChefOriginCook(
  db: PrismaClient,
  input: FanoutFellowChefOriginCookInput,
  deps: FanoutFellowChefOriginCookDeps,
): Promise<FanoutFellowChefOriginCookResult> {
  try {
    const list = deps.listKitchenVisitors ?? realListKitchenVisitors;
    const [result, recipe, housemates] = await Promise.all([
      list(db, input.spoonerId, { limit: FANOUT_LIMIT }),
      db.recipe.findUniqueOrThrow({ where: { id: input.recipeId }, select: { chefId: true, visibility: true } }),
      prismaHouseholdChefIds(db, input.spoonerId),
    ]);
    // Sharing a household goes both ways, so the spooner's side answers for every recipient in one read.
    const recipients = result.rows.filter(({ chefId }) =>
      chefId !== input.spoonerId &&
      canRead({ id: chefId, householdChefIds: new Set(housemates.has(chefId) ? [input.spoonerId] : []) }, recipe));

    for (const recipient of recipients) {
      await enqueueNotification(
        db,
        {
          actorId: input.spoonerId,
          recipientId: recipient.chefId,
          kind: "fellow_chef_origin_cook",
          // A recipe has one origin cook, so it notifies each chef once.
          triggerKey: input.recipeId,
          payload: {
            recipeId: input.recipeId,
            recipeTitle: input.recipeTitle,
            spoonerUsername: input.spoonerUsername,
          },
        },
        deps,
      );
    }

    return { recipientsNotified: recipients.length };
  } catch (error) {
    // Notifications must never break the originating action — but a fan-out
    // failure (e.g. listKitchenVisitors D1 error) silently returns 0 recipients,
    // so capture it first. Fire-and-forget via waitUntil when present.
    if (deps.postHogConfig) {
      const captureTask = captureException(deps.postHogConfig, {
        error,
        distinctId: input.spoonerId,
        extras: {
          recipeId: input.recipeId,
          kind: "fellow_chef_origin_cook",
          phase: "fanout",
        },
      });
      if (deps.waitUntil) {
        deps.waitUntil(captureTask);
      } else {
        void captureTask;
      }
    }
    return { recipientsNotified: 0 };
  }
}
