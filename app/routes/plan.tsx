// The meal plan: a week of recipes and notes, day by day.
import { data, Form as RouterForm, useActionData, useLoaderData } from "react-router";
import type { Route } from "./+types/plan";
import {
  addDays,
  addPlannedMealsToList,
  calendarLinkIn,
  cookTimeZone,
  feedLinkMadeAt,
  feedLinkUrl,
  getWeek,
  makeFeedLink,
  parseLocalDate,
  prismaFeedLinkStore,
  type PlanActionAnswer,
  plannableRecipes,
  revokeFeedLink,
} from "~/domains/planning";
import { planStoreOn } from "~/domains/planning/index.server";
import { requestD1 } from "~/lib/d1-read.server";
import { getCloudflareEnv, getRequestDb } from "~/lib/route-platform.server";
import { requireUserId } from "~/lib/session.server";
import { ownListForPlan } from "~/lib/shopping-list.server";
import { d1UnavailableWebResponse, retryD1Write } from "~/lib/d1-write-retry.server";
import { resolveIssuerOrigin } from "~/lib/oauth-metadata.server";
import { changePlanEntry, mealsShown, planFieldsOf, planRefused } from "~/lib/plan-route.server";
import { captureException, resolvePostHogServerConfig } from "~/lib/analytics-server";
import { pageAfterSave } from "~/lib/page-after-save.server";
import { keepPageWhenReloadFails, usePageForOneTimeResult } from "~/lib/quiet-reload";
import { saveOnOneTimePage } from "~/lib/one-time-save";
import { useLatestAnswer } from "~/lib/one-time-value";
import { usePlanToday } from "~/hooks/use-plan-today";
import { CookbookPage } from "~/components/cookbook/page";
import { PageHeader } from "~/components/ouro/page-header/page-header";
import { AddWeekButton, WeekLinks, WeekListAnswer, WeekPlan } from "~/components/plan/week-plan";
import { CalendarFeed } from "~/components/plan/calendar-feed";
import { weekTitle, weekToList } from "~/components/plan/week";

export function meta(_args: Route.MetaArgs) {
  return [
    { title: "Meal plan - Spoonjoy" },
    { name: "description", content: "Plan the week's meals: recipes and notes, day by day." },
  ];
}

async function plannerUser(request: Request, context: Route.LoaderArgs["context"]) {
  const env = getCloudflareEnv(context);
  return requireUserId(request, "/login", env);
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const userId = await plannerUser(request, context);
  const db = await getRequestDb(context);
  const params = new URL(request.url).searchParams;
  const asked = parseLocalDate(params.get("week"));
  // ?recipe=<id> opens the page to plan that recipe, any chef's the cook may read, so a recipe's page can link here.
  const store = planStoreOn(requestD1(context), db);
  const [week, { recipes, chosenRecipeId }] = await Promise.all([
    getWeek(store, { cook: userId }, asked, new Date(), cookTimeZone(request.headers.get("Cookie"), context.cloudflare?.timeZone)),
    plannableRecipes(store, { cook: userId }, params.get("recipe")),
  ]);
  // After the week, which makes a new cook's plan, so two lookups never both try to make it.
  const feedMadeAt = await feedLinkMadeAt(store, prismaFeedLinkStore(db), userId);
  return { week, weekNamed: asked !== null, recipes, chosenRecipeId, feedMadeAt: feedMadeAt?.toISOString() ?? null, viewerId: userId };
}

/** Reports a failure the plan can't answer to PostHog, without holding up the response. */
function reportFailure(context: Route.ActionArgs["context"], request: Request, userId: string, intent: string, error: unknown) {
  const cloudflare = (context as { cloudflare?: { ctx?: { waitUntil?: (promise: Promise<unknown>) => void } } }).cloudflare;
  // The session check already read this env, so it is there; the fallback only satisfies the type.
  /* istanbul ignore next -- @preserve */
  const config = resolvePostHogServerConfig(getCloudflareEnv(context) ?? {});
  const capture = captureException(config, {
    error,
    distinctId: userId,
    route: new URL(request.url).pathname,
    method: request.method,
    extras: { action: `plan_${intent.replaceAll("-", "_")}` },
  });
  if (cloudflare?.ctx?.waitUntil) cloudflare.ctx.waitUntil(capture);
  else void capture;
}

type PageData = Awaited<ReturnType<typeof loader>>;

export function clientAction(args: Route.ClientActionArgs) {
  return saveOnOneTimePage<NonNullable<PlanActionAnswer>, PageData>(args, {
    valueIn: (answer) => (answer.feedUrl ? calendarLinkIn(answer) : undefined),
    saved: ({ feedMadeAt }, shown) => ({ ...shown, feedMadeAt: feedMadeAt! }),
    ends: (form) => (form.get("intent") === "revoke-feed-link" ? "all" : undefined),
    ended: ({ revoked }) => revoked !== undefined,
  });
}

export function clientLoader(args: Route.ClientLoaderArgs) {
  return keepPageWhenReloadFails<PageData>(args, ({ feedMadeAt }) => (feedMadeAt ? [feedMadeAt] : []));
}

export async function action(args: Route.ActionArgs) {
  const { request, context } = args;
  const userId = await plannerUser(request, context);
  const fields = planFieldsOf(await request.formData());
  const intent = fields.intent ?? "";
  const db = await getRequestDb(context);
  const store = planStoreOn(requestD1(context), db);
  try {
    if (intent === "make-feed-link") {
      const links = prismaFeedLinkStore(db);
      const replaced = (await feedLinkMadeAt(store, links, userId)) !== null;
      const madeAt = new Date();
      // Each try makes a fresh token and replaces the stored hash, so the token returned is the one that works.
      const token = await retryD1Write({ scope: "calendar_feed.make" }, () => makeFeedLink(store, links, userId, madeAt));
      const origin = resolveIssuerOrigin(request.url, getCloudflareEnv(context)?.SPOONJOY_BASE_URL);
      return data({ intent, feedUrl: feedLinkUrl(origin, token), feedMadeAt: madeAt.toISOString(), replaced, viewerId: userId, page: await pageAfterSave(() => loader(args), args) });
    }
    if (intent === "revoke-feed-link") {
      const revoked = await retryD1Write({ scope: "calendar_feed.revoke" }, () => revokeFeedLink(store, prismaFeedLinkStore(db), userId));
      return data({ intent, revoked });
    }
    if (intent === "add-week-to-list") {
      const day = parseLocalDate(fields.week);
      if (!day) return planRefused(intent, "Choose a week to shop for.");
      const { start } = await getWeek(store, { cook: userId }, day);
      const list = await ownListForPlan(context, userId);
      const added = await addPlannedMealsToList(store, list, { cook: userId }, { from: start, to: addDays(start, 6) }, mealsShown(fields));
      return data({ intent, added });
    }
    return await changePlanEntry(store, { cook: userId }, userId, fields, "/plan");
  } catch (error) {
    const unavailable = d1UnavailableWebResponse(error, intent);
    if (unavailable) return unavailable;
    reportFailure(context, request, userId, intent, error);
    throw error;
  }
}

export default function PlanPage() {
  usePageForOneTimeResult();
  const { week, weekNamed, recipes, chosenRecipeId, feedMadeAt } = useLoaderData<typeof loader>();
  // Shown until another save ends, so the page says one outcome at a time.
  const answer = useLatestAnswer(useActionData<PlanActionAnswer>());
  const { planned, left } = weekToList(week);
  const today = usePlanToday(week);

  return (
    <CookbookPage>
      {/* Held like a book (fold.css), the week, its links and Add to calendar keep the left page and the days run down
          the right. */}
      <section data-fold-book="index">
        <div data-fold-page="left">
          <PageHeader eyebrow="Meal plan" title={weekTitle(week.start)} size="lg" divider description="Plan the week's meals: a recipe to cook, or a note like eating out.">
            <div className="mt-4 flex flex-wrap gap-2">
              <WeekLinks basePath="/plan" start={week.start} />
              {planned.length > 0 ? (
                <RouterForm method="post">
                  <input type="hidden" name="intent" value="add-week-to-list" />
                  <input type="hidden" name="week" value={week.start} />
                  <input type="hidden" name="meals" value={planned.join(",")} />
                  <AddWeekButton left={left} />
                </RouterForm>
              ) : null}
              <CalendarFeed madeAt={feedMadeAt} answer={answer} />
            </div>
            <WeekListAnswer answer={answer} />
          </PageHeader>
        </div>
        <div data-fold-page="right">
          <WeekPlan week={week} today={today} weekNamed={weekNamed} recipes={recipes} chosenRecipeId={chosenRecipeId} answer={answer} canEdit />
        </div>
      </section>
    </CookbookPage>
  );
}
