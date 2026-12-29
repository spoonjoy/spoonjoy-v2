import { redirect, type ActionFunctionArgs, type AppLoadContext, type LoaderFunctionArgs } from "react-router";
import { requireUserId } from "~/lib/session.server";
import { getRequestDb } from "~/lib/route-platform.server";
import { d1ReadBatch, requestD1, type D1ReadDatabase } from "~/lib/d1-read.server";
import {
  forkRecipe,
  forkRecipeOnD1,
  ForkSourceNotFoundError,
  ForkTitleExhaustedError,
  type ForkedRecipeSummary,
} from "~/lib/recipe-fork.server";
import { notifyForkOfMyRecipe } from "~/lib/notification-triggers.server";
import { notificationDbOnD1, type NotificationDb } from "~/lib/notification-db-d1.server";
import { getVapidConfig, type VapidEnv } from "~/lib/env.server";
import { getNativePushConfig, type NativePushEnv } from "~/lib/native-push.server";
import {
  captureException,
  resolvePostHogServerConfig,
  type PostHogServerConfig,
  type PostHogServerEnv,
} from "~/lib/analytics-server";
import { RecipeWriteInFlightError, RecipeWriteKeyConflictError, runDedupedRecipeWrite } from "~/lib/recipe-write-dedupe.server";
import { d1UnavailableWebResponse, formWriteToken, idForWriteToken } from "~/lib/d1-write-retry.server";

/** How long a repeated submit waits for the first one, which the browser no longer follows. */
const IN_FLIGHT_WAIT_MS = 10_000;

interface CloudflareContextLike {
  cloudflare?: {
    env?: (VapidEnv & NativePushEnv & PostHogServerEnv) | null;
    ctx?: { waitUntil?: (promise: Promise<unknown>) => void };
  };
}

function getCloudflareCtx(context: AppLoadContext): {
  vapidEnv: VapidEnv;
  /** The settings native push reads (getNativePushConfig), next to the VAPID ones. */
  nativePushEnv: NativePushEnv | null;
  postHogConfig: PostHogServerConfig;
  waitUntil?: (promise: Promise<unknown>) => void;
} {
  const cf = (context as unknown as CloudflareContextLike).cloudflare;
  const envSource = cf?.env ?? null;
  return {
    vapidEnv: {
      VAPID_PUBLIC_KEY: envSource?.VAPID_PUBLIC_KEY,
      VAPID_PRIVATE_KEY: envSource?.VAPID_PRIVATE_KEY,
      VAPID_SUBJECT: envSource?.VAPID_SUBJECT,
    },
    nativePushEnv: envSource,
    postHogConfig: resolvePostHogServerConfig(envSource ?? {}),
    waitUntil: cf?.ctx?.waitUntil ? cf.ctx.waitUntil.bind(cf.ctx) : undefined,
  };
}

export { keepPageWhenLost as clientAction } from "~/lib/lost-request";

/** A fork is only made by the recipe page's Fork button, so opening this address shows the recipe. */
export function loader({ params }: LoaderFunctionArgs) {
  if (!params.id) {
    throw new Response("Not Found", { status: 404 });
  }
  return redirect(`/recipes/${encodeURIComponent(params.id)}`);
}

export async function action({ request, params, context }: ActionFunctionArgs) {
  const viewerId = await requireUserId(request, "/login", context.cloudflare?.env);
  const sourceRecipeId = params.id;
  if (!sourceRecipeId) {
    throw new Response("Not Found", { status: 404 });
  }

  // The fork dialog sends a token made when it opened, so a double submit or a resubmitted form
  // makes one fork, and the repeat is sent to it. A post without one forks every time, as before.
  const formData = await request.formData().catch(() => null);
  let token = formWriteToken(formData?.get("forkToken"));
  let recipeId: string | undefined;

  // With a D1 binding the fork, its duplicate-submit key and its reads all run on D1, so a fork
  // never builds a Prisma client in the request (only the background notification does).
  const d1 = requestD1(context);
  let prismaClient: ReturnType<typeof getRequestDb> | undefined;
  const prisma = () => (prismaClient ??= getRequestDb(context));
  const deletedSince = async (id: string) => d1
    ? (await d1ReadBatch(d1, [[`SELECT "id" FROM "Recipe" WHERE "id" = ? AND "deletedAt" IS NOT NULL`, id]]))[0]!.length > 0
    : Boolean(await (await prisma()).recipe.findFirst({ where: { id, deletedAt: { not: null } }, select: { id: true } }));
  const fork = d1
    ? () => forkOnD1AndNotify(d1, context, viewerId, sourceRecipeId, recipeId)
    : async () => forkAndNotify(await prisma(), context, viewerId, sourceRecipeId, recipeId);
  try {
    // The fork's id comes from the token too, so even after its key is gone (a write that failed
    // ambiguously releases it) a resubmit finds the fork the first one made instead of a second.
    // A fork deleted since is not coming back, so its id stands in for the token and makes a new one.
    while (token) {
      recipeId = await idForWriteToken(`fork:${sourceRecipeId}`, viewerId, token);
      if (!await deletedSince(recipeId)) break;
      token = recipeId;
    }
    if (token) {
      const write = runDedupedRecipeWrite({
        ...(d1 ? { d1 } : { db: await prisma() }),
        chefId: viewerId,
        operation: "web.fork_recipe",
        key: token,
        request: { sourceRecipeId },
        waitForInFlightMs: IN_FLIGHT_WAIT_MS,
        write: async () => ({ recipeId: await fork() }),
      });
      // A browser drops the first of two submits, and Cloudflare stops a dropped request's work: held here, the fork
      // is finished for the second to find.
      getCloudflareCtx(context).waitUntil?.(write.catch(() => undefined));
      const { value } = await write;
      return redirect(`/recipes/${value.recipeId}`);
    }
    return redirect(`/recipes/${await fork()}`);
  } catch (err) {
    if (err instanceof ForkSourceNotFoundError) {
      throw new Response("Not Found", { status: 404 });
    }
    if (err instanceof ForkTitleExhaustedError || err instanceof RecipeWriteInFlightError || err instanceof RecipeWriteKeyConflictError) {
      throw new Response("Conflict", { status: 409 });
    }
    // The database was briefly unavailable: the fork dialog shows a retryable message, and its
    // token makes a second try find any fork the first one made.
    const unavailable = d1UnavailableWebResponse(err, "fork");
    if (unavailable) return unavailable;
    // Source-missing (404) and title-exhausted (409) are expected client
    // outcomes handled above. Anything else is an unexpected fork failure
    // (DB/infra fault) that rethrows into the error boundary as an opaque 500 —
    // capture it (fire-and-forget, no-op without PostHog) before it goes silent.
    const { postHogConfig, waitUntil } = getCloudflareCtx(context);
    if (postHogConfig.enabled) {
      const capture = captureException(postHogConfig, {
        error: err,
        distinctId: viewerId,
        route: new URL(request.url).pathname,
        method: request.method,
        extras: { action: "fork_recipe", source_recipe_id: sourceRecipeId },
      });
      if (waitUntil) {
        waitUntil(capture);
      } else {
        void capture;
      }
    }
    throw err;
  }
}

/** Forks the recipe through Prisma, notifies the source chef, and answers the fork's id. */
async function forkAndNotify(
  db: Awaited<ReturnType<typeof getRequestDb>>,
  context: AppLoadContext,
  viewerId: string,
  sourceRecipeId: string,
  recipeId: string | undefined,
): Promise<string> {
  const result = await forkRecipe(db, { sourceRecipeId, viewerId, recipeId });
  await notifySourceChef(context, viewerId, {
    recipeId: result.recipe.id,
    attribution: result.attribution,
    appliedTitle: result.appliedTitle,
  }, async () => db);
  return result.recipe.id;
}

/** Forks the recipe on D1, notifies the source chef, and answers the fork's id. */
async function forkOnD1AndNotify(
  d1: D1ReadDatabase,
  context: AppLoadContext,
  viewerId: string,
  sourceRecipeId: string,
  recipeId: string | undefined,
): Promise<string> {
  const result = await forkRecipeOnD1(d1, { sourceRecipeId, viewerId, recipeId });
  // A fork made by an earlier submission already notified the source chef.
  // The notification reads and writes on D1 too, so no Prisma client is built after the answer
  // (see notification-db-d1.server.ts).
  if (!result.replayed) await notifySourceChef(context, viewerId, result, async () => notificationDbOnD1(d1));
  return result.recipeId;
}

/**
 * Fire-and-forget: notify the source chef when someone else forked. The database is opened inside
 * the background task, after the response.
 */
async function notifySourceChef(
  context: AppLoadContext,
  viewerId: string,
  fork: Pick<ForkedRecipeSummary, "recipeId" | "attribution" | "appliedTitle">,
  getDb: () => Promise<NotificationDb>,
): Promise<void> {
  try {
    const { vapidEnv, nativePushEnv, postHogConfig, waitUntil } = getCloudflareCtx(context);
    const vapid = getVapidConfig(vapidEnv);
    const nativePush = getNativePushConfig(nativePushEnv);
    const notifyTask = (async () => notifyForkOfMyRecipe(
      await getDb(),
      {
        forkedRecipeId: fork.recipeId,
        sourceRecipeId: fork.attribution.sourceRecipeId,
        forkerId: viewerId,
        sourceChefId: fork.attribution.sourceChef.id,
        appliedTitle: fork.appliedTitle,
      },
      { vapid, nativePush, waitUntil, postHogConfig },
    ))();
    if (waitUntil) {
      waitUntil(notifyTask);
    } else {
      await notifyTask;
    }
  } catch {
    // VAPID not configured locally — skip silently.
  }
}
