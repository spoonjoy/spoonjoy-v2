import { Empty } from "~/components/ouro/empty/empty";
import { PUBLIC_RECIPES_TITLE } from "~/lib/seo-titles";
import type { Route } from "./+types/recipes._index";
import { chefDisplayName } from "~/lib/username";
import { useState } from "react";
import { Form, useLoaderData } from "react-router";
import { BookOpen, ChefHat, Plus, Search as SearchIcon } from "lucide-react";
import { Button } from "~/components/ouro/button/button";
import { Heading } from "~/components/ouro/text/heading";
import { Item } from "~/components/ouro/item/item";
import { SegmentedControl } from "~/components/ouro/segmented-control/segmented-control";
import { TextField } from "~/components/ouro/text-field/text-field";
import { Text } from "~/components/ouro/text/text";
import { CookbookPage } from "~/components/cookbook/page";
import { getRequestDb } from "~/lib/route-platform.server";
import { getUserId } from "~/lib/session.server";
import { loadRequestViewerHides, withoutHidden } from "~/lib/moderation.server";
import { useUrlSyncedInput } from "~/hooks/useUrlSyncedInput";
import { CoverProvenanceBadge } from "~/components/recipe/CoverProvenanceBadge";
import { requestD1 } from "~/lib/d1-read.server";
import {
  readPublicRecipesFromD1,
  readPublicRecipesWithPrisma,
  type PublicRecipe,
} from "~/lib/collection-reads.server";
import { formatServingsLabel } from "~/domains/food-knowledge";
import { RecipesSectionNav } from "~/components/navigation";
import { ShowMore } from "~/components/ouro/collapsible/show-more";
import { useAppendingList } from "~/hooks/use-appending-list";
import { listImageProps, type ImageLoadingProps } from "~/lib/image-loading";
import { RECIPE_VIEWS, parseRecipeView, recipeViewCookie, recipeViewFromCookie, type RecipeView } from "~/domains/kitchen";
import { LIST_PHOTO_SIZES, ROW_PHOTO_SIZES, photoSources } from "~/lib/photo-variants";
import { countLabel } from "~/lib/count-label";
import { recipeListMeta } from "~/lib/recipe-list-structured-data";
import { claim } from "~/lib/ouro/claims";

const PUBLIC_RECIPE_LIMIT = 48;

const PUBLIC_RECIPES_URL = "https://spoonjoy.app/recipes";
const PUBLIC_RECIPES_DESCRIPTION =
  "Recipes home cooks make, with photos and notes from the people who cooked them. Fork one and the original cook keeps the credit.";

export function meta({ location, data }: Route.MetaArgs) {
  // A search's results are a moving list, not a page worth indexing; older pages index as themselves.
  const isSearch = (new URLSearchParams(location.search).get("q") ?? "").trim() !== "";
  return [
    { title: PUBLIC_RECIPES_TITLE },
    { name: "description", content: PUBLIC_RECIPES_DESCRIPTION },
    ...(isSearch
      ? [{ name: "robots", content: "noindex" }]
      : [
          { property: "og:site_name", content: "Spoonjoy" },
          { property: "og:type", content: "website" },
          { property: "og:title", content: PUBLIC_RECIPES_TITLE },
          { property: "og:description", content: PUBLIC_RECIPES_DESCRIPTION },
          { property: "og:url", content: PUBLIC_RECIPES_URL },
          { property: "og:image", content: "https://spoonjoy.app/og/spoonjoy-home.png" },
          { name: "twitter:card", content: "summary_large_image" },
          ...(location?.search ? [] : [{ tagName: "link", rel: "canonical", href: PUBLIC_RECIPES_URL }]),
          ...recipeListMeta(PUBLIC_RECIPES_URL, data?.recipes ?? []),
        ]),
  ];
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const query = (url.searchParams.get("q") ?? "").trim();
  const userId = await getUserId(request, context.cloudflare?.env);
  // On the Worker the page reads from D1 in one batch (after the search, when there is a
  // query); Prisma is only the fallback where there is no binding.
  const d1 = requestD1(context);
  // Browsing pages through every public recipe, PUBLIC_RECIPE_LIMIT at a time, after the last
  // recipe of the previous page. One extra row says whether there is another page.
  const after = query ? null : parsePublicRecipeCursor(url.searchParams.get("after"));
  const input = { query, limit: PUBLIC_RECIPE_LIMIT + 1, after };
  const rows = d1
    ? await readPublicRecipesFromD1(d1, input)
    : await readPublicRecipesWithPrisma(await getRequestDb(context), input);
  const hasMore = !query && rows.length > PUBLIC_RECIPE_LIMIT;
  const page = rows.slice(0, PUBLIC_RECIPE_LIMIT);
  // The cursor is the last row read, so a page whose recipes were all hidden still leads on.
  const hides = await loadRequestViewerHides(context, userId);

  return {
    query,
    isAuthenticated: Boolean(userId),
    recipes: withoutHidden(hides, page, (recipe) => ({ type: "recipe", id: recipe.id, chefId: recipe.chef.id })),
    after,
    nextCursor: hasMore ? page[page.length - 1]!.id : null,
    // The view the cook picked last, so the first render already uses it.
    view: recipeViewFromCookie(request.headers.get("Cookie")),
  };
}

// Recipe ids are cuids; anything else is ignored rather than sent to the database.
export function parsePublicRecipeCursor(raw: string | null): string | null {
  return raw && /^[A-Za-z0-9_-]{1,64}$/.test(raw) ? raw : null;
}

export function publicRecipesPageHref(cursor: string): string {
  return `/recipes?after=${encodeURIComponent(cursor)}`;
}

type PublicRecipesData = Awaited<ReturnType<typeof loader>>;
const selectPublicRecipesPage = (data: PublicRecipesData) => ({ items: data.recipes, nextCursor: data.nextCursor });
const loadPublicRecipesPage = (cursor: string) => `/recipes?index&after=${encodeURIComponent(cursor)}`;

export default function RecipesIndex() {
  const { query, isAuthenticated, recipes: firstPage, after, nextCursor, view: savedView } = useLoaderData<typeof loader>();
  const [view, setPickedView] = useState<RecipeView>(savedView);
  const pickView = (value: string) => {
    const next = parseRecipeView(value);
    setPickedView(next);
    document.cookie = recipeViewCookie(next);
  };
  const hasQuery = query.length > 0;
  const list = useAppendingList({
    page: { items: firstPage, nextCursor },
    resetKey: `${query}|${after ?? ""}|${firstPage[0]?.id ?? ""}`,
    loadHref: loadPublicRecipesPage,
    select: selectPublicRecipesPage,
    noun: "recipes",
  });
  const recipes = list.items;
  const searchInputRef = useUrlSyncedInput(query);

  return (
    <CookbookPage>
      {isAuthenticated ? <RecipesSectionNav /> : null}
      <section>
        {/* On a phone the header stays short, so the first recipe shows on the first screen (finding 18). */}
        <header className="border-b border-[var(--sj-border-strong)] pb-6 sm:pb-8">
          <div className="grid gap-5 sm:gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,24rem)] lg:items-end">
            <div>
              <p className="sj-eyebrow">Public recipe box</p>
              <h1 className="mt-3 font-sj-display text-4xl/10 font-semibold text-[var(--sj-ink)] sm:text-6xl/14 lg:text-7xl/16">
                Recipes worth opening.
              </h1>
              <p className="mt-3 text-base/7 text-[var(--sj-ink-soft)] sm:mt-5 sm:text-lg/8">
                {isAuthenticated
                  ? claim("Every public Spoonjoy recipe, to cook, fork, save or shop from.", { source: { test: "test/lib/collection-reads.server.test.ts::collection reads > pages through public recipes after a cursor, as Prisma does, with every recipe on exactly one page" }, verify: [{ testExists: "test/lib/collection-reads.server.test.ts::collection reads > pages through public recipes after a cursor, as Prisma does, with every recipe on exactly one page" }] })
                  : claim("Every public Spoonjoy recipe, free to read and cook. Sign up to save them and shop from them.", { source: { test: "test/lib/collection-reads.server.test.ts::collection reads > pages through public recipes after a cursor, as Prisma does, with every recipe on exactly one page" }, verify: [{ testExists: "test/lib/collection-reads.server.test.ts::collection reads > pages through public recipes after a cursor, as Prisma does, with every recipe on exactly one page" }, { testExists: "test/components/cook/route-cook-controller.test.tsx::each tab's own cooking state > keeps a signed-out cook's Cooking now list in this browser" }] })}
              </p>
            </div>

            <div className="border-t border-[var(--sj-border)] pt-4 sm:pt-5 lg:border-t-0">
              <Form method="get" role="search" className="grid gap-3">
                <span className="font-sj-ui text-xs font-semibold uppercase tracking-[0.18em] text-[var(--sj-ink-soft)]">
                  Search recipes
                </span>
                <div className="font-sj-display flex min-h-14 items-center border-y border-[var(--sj-border-strong)] bg-transparent">
                  <SearchIcon className="ml-1 mr-3 size-5 shrink-0 text-[var(--sj-ink-soft)]" aria-hidden="true" />
                  <TextField
                    ref={searchInputRef}
                    label="Search recipes"
                    hideLabel
                    variant="plain"
                    size="lg"
                    id="public-recipe-search"
                    name="q"
                    type="search"
                    defaultValue={query}
                    // Off, so a document-level Back does not restore stale typed text over the
                    // server-rendered query (the browser skips form restoration for these fields).
                    autoComplete="off"
                    placeholder="tomato, beans, lemon"
                    className="min-w-0 flex-1"
                  />
                </div>
                <div className="flex flex-wrap gap-3">
                  <Button type="submit">Search</Button>
                  {hasQuery ? <Button href="/recipes" variant="outline" tone="secondary">Clear</Button> : null}
                  {isAuthenticated ? (
                    <Button href="/recipes/new" variant="outline" tone="secondary">
                      <Plus data-slot="icon" aria-hidden="true" />
                      Create recipe
                    </Button>
                  ) : null}
                </div>
              </Form>
            </div>
          </div>
        </header>

        <div className="py-8">
          <div className="mb-5 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="sj-eyebrow">{hasQuery ? "Matches" : after ? "Older recipes" : "Recently cooked and saved"}</p>
              <Heading level={2} size="2xl" className="mt-1 leading-9">
                {hasQuery ? `Recipes for "${query}"` : "All public recipes"}
              </Heading>
            </div>
            <p className="text-base/6 text-[var(--sj-ink-soft)] font-sj-ui text-xs font-semibold uppercase tracking-[0.16em]">
              {list.nextCursor ? `${recipes.length} shown` : countLabel(recipes.length, "recipe")}
            </p>
          </div>

          {recipes.length > 0 ? (
            <SegmentedControl label="Recipe view" items={RECIPE_VIEWS} value={view} onValueChange={pickView} className="mb-5" />
          ) : null}

          {recipes.length > 0 ? (
            <ShowMore
              ordered
              items={recipes.map((recipe, index) => (
                view === "list"
                  ? <RecipeLine key={recipe.id} recipe={recipe} imageProps={listImageProps(index)} />
                  : <RecipeRow key={recipe.id} recipe={recipe} imageProps={listImageProps(index)} />
              ))}
              hasMore={Boolean(list.nextCursor)}
              loading={list.loading}
              onShowMore={list.showMore}
              href={list.nextCursor ? publicRecipesPageHref(list.nextCursor) : undefined}
              showMoreLabel="Show more recipes"
              loadedLabel={(count) => `Showing ${count} recipes`}
              noMoreLabel={`Showing ${recipes.length} recipes`}
            />
          ) : (
            <Empty headingLevel={2} align="start" description={<>
              <Text tone="muted" className="mx-auto mt-2 max-w-xl">
                {hasQuery
                  ? "Try a broader ingredient, dish name, or chef."
                  : after
                    ? "You've reached the oldest public recipe."
                    : "The public recipe box will fill as kitchens publish their first recipes."}
              </Text>
            </>}
              title={hasQuery ? "No matching recipes yet" : after ? "That's every recipe" : "No public recipes yet"}
              action={hasQuery ? (
                <Button href="/recipes" variant="outline" tone="secondary">Clear search</Button>
              ) : after ? (
                <Button href="/recipes" variant="outline" tone="secondary">Back to the newest</Button>
              ) : null} />
          )}
        </div>
      </section>
    </CookbookPage>
  );
}

/** A number at its end shares a line with its word, as in "4 servings". Other words wrap freely. */
function recipeByline(recipe: PublicRecipe): string {
  return [`By ${chefDisplayName(recipe.chef.username)}`, formatServingsLabel(recipe.servings)].filter(Boolean).join(" • ").replace(/(\d) (?=\S+$)| (?=\d\S*$)/, "$1\u00a0");
}

/** One compact line in the list view: a small thumbnail, the title and the byline. */
function RecipeLine({ recipe, imageProps }: { recipe: PublicRecipe; imageProps: ImageLoadingProps }) {
  return (
    <Item
      as="article"
      // Plain, so the lines sit close together; a list of many recipes is what this view is for.
      variant="plain"
      href={`/recipes/${recipe.id}`}
      className="[overflow-wrap:anywhere]"
      title={recipe.title}
      description={recipeByline(recipe)}
      media={recipe.coverImageUrl ? <img {...photoSources(recipe.coverImageUrl, ROW_PHOTO_SIZES)} alt="" {...imageProps} /> : <ChefHat />}
      mediaSize={recipe.coverImageUrl ? "sm" : "icon"}
    />
  );
}

function RecipeRow({
  recipe,
  imageProps,
}: {
  recipe: PublicRecipe;
  imageProps: ImageLoadingProps;
}) {
  const byline = recipeByline(recipe);

  return (
    <Item
      as="article"
      // HX ShowMore lists rows without lines between them, so each row is outlined.
      variant="outline"
      href={`/recipes/${recipe.id}`}
      className="[overflow-wrap:anywhere]"
      title={recipe.title}
      description={
        <>
          {recipe.description ? <Text lines={2}>{recipe.description}</Text> : null}
          <Text size="sm">{byline}</Text>
        </>
      }
      media={recipe.coverImageUrl ? <img {...photoSources(recipe.coverImageUrl, LIST_PHOTO_SIZES)} alt="" {...imageProps} /> : <ChefHat />}
      mediaSize={recipe.coverImageUrl ? "lg" : "icon"}
      mediaAbove={recipe.coverImageUrl ? "sm" : undefined}
      actions={recipe.coverProvenanceLabel ? <CoverProvenanceBadge label={recipe.coverProvenanceLabel} /> : undefined}
      stackBelow="sm"
    />
  );
}
