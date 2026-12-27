import { Empty } from "~/components/ouro/empty/empty";
import type { Route } from "./+types/search";
import { Form, useLoaderData } from "react-router";
import { BookOpen, ChefHat, Search as SearchIcon, ShoppingCart, Users } from "lucide-react";
import { Button } from "~/components/ouro/button/button";
import { Heading } from "~/components/ouro/text/heading";
import { Badge } from "~/components/ouro/badge/badge";
import { Item } from "~/components/ouro/item/item";
import { Link } from "~/components/ouro/link/link";
import { ItemGroup } from "~/components/ouro/item/item-group";
import { Tabs } from "~/components/ouro/tabs/tabs";
import { TextField } from "~/components/ouro/text-field/text-field";
import { Text } from "~/components/ouro/text/text";
import { CookbookPage } from "~/components/cookbook/page";
import { CoverProvenanceBadge } from "~/components/recipe/CoverProvenanceBadge";
import { getRequestDb } from "~/lib/route-platform.server";
import { requestD1 } from "~/lib/d1-read.server";
import { getUserId } from "~/lib/session.server";
import { useUrlSyncedInput } from "~/hooks/useUrlSyncedInput";
import { useMediaQuery } from "~/lib/ouro/use-media-query";
import {
  normalizeSearchScope,
  searchSpoonjoy,
  searchSpoonjoyFromD1,
  type SearchEntityType,
  type SearchResult,
  type SearchScope,
} from "~/lib/search.server";
import { listImageProps, type ImageLoadingProps } from "~/lib/image-loading";
import { LIST_PHOTO_SIZES, photoSources } from "~/lib/photo-variants";
import { claim } from "~/lib/ouro/claims";

const SCOPE_LABELS: Record<SearchScope, string> = {
  all: "Everything",
  recipes: "Recipes",
  cookbooks: "Cookbooks",
  chefs: "Chefs",
  "shopping-list": "Shopping List",
};

// The app's scope bar labels, for the row the scopes make below lg: at a phone's or a Duo page's width the full names ran
// the last scope past the row's edge, where only a swipe found it. The column beside the results keeps the full names.
const SCOPE_ROW_LABELS: Record<SearchScope, string> = {
  all: "All",
  recipes: "Recipes",
  cookbooks: "Books",
  chefs: "Chefs",
  "shopping-list": "Shopping",
};

const SCOPE_DESCRIPTIONS: Record<SearchScope, string> = {
  all: "Recipes, cookbooks, chefs, and your private list when signed in.",
  recipes: "Dishes, ingredients, steps, and source notes.",
  cookbooks: "Collections by title, author, and included recipes.",
  chefs: "Kitchen pages by chef username.",
  "shopping-list": "Your private list by ingredient, unit, category, and checked state.",
};

const RESULT_LABELS: Record<SearchEntityType, string> = {
  recipe: "Recipe",
  cookbook: "Cookbook",
  chef: "Chef",
  "shopping-list-item": "Shopping List",
};

const RESULT_ICONS = {
  recipe: ChefHat,
  cookbook: BookOpen,
  chef: Users,
  "shopping-list-item": ShoppingCart,
} satisfies Record<SearchEntityType, typeof ChefHat>;

const SEARCH_SCOPES: SearchScope[] = ["all", "recipes", "cookbooks", "chefs", "shopping-list"];

export function meta({}: Route.MetaArgs) {
  return [
    { title: "Search Spoonjoy" },
    { name: "description", content: "Search Spoonjoy recipes, cookbooks, chefs, and private shopping list items." },
  ];
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const query = url.searchParams.get("q") ?? "";
  const scope = normalizeSearchScope(url.searchParams.get("scope"));
  const userId = await getUserId(request, context.cloudflare?.env);
  const searchOptions = { query, scope, viewerId: userId, limit: 30 };
  // On the Worker, search runs on the D1 binding (freshness check and search in one
  // batch); Prisma is only the fallback where there is no binding.
  const d1 = requestD1(context);
  const results = d1
    ? await searchSpoonjoyFromD1(d1, searchOptions)
    : await searchSpoonjoy(await getRequestDb(context), searchOptions);

  return {
    query,
    scope,
    isAuthenticated: Boolean(userId),
    results,
  };
}

function resultCountLabel(count: number) {
  return `${count} ${count === 1 ? "result" : "results"}`;
}

function ResultCard({ result, imageProps }: { result: SearchResult; imageProps: ImageLoadingProps }) {
  const Icon = RESULT_ICONS[result.type];
  const coverProvenanceLabel = typeof result.metadata.coverProvenanceLabel === "string"
    ? result.metadata.coverProvenanceLabel
    : null;
  const isPrivate = result.type === "shopping-list-item";
  // The link is named by the card's visible type, Private mark, title and byline, so a screen
  // reader hears what a sighted reader sees first and voice control can say any of it (product
  // audit 2026-10-09, finding 19; WCAG 2.5.3). The title is the result's heading.
  return (
    <Item
      as="article"
      href={result.href}
      title={
        <>
          <Badge variant="outline">{RESULT_LABELS[result.type]}</Badge>
          {isPrivate ? <> <Badge variant="outline">Private</Badge></> : null}{" "}
          <Heading level={2} size="md" className="inline wrap-anywhere">{result.title}</Heading>{" "}
          <Text size="sm" className="block">{result.subtitle}</Text>
        </>
      }
      description={<>
        <CoverProvenanceBadge label={coverProvenanceLabel} />
        <Text size="sm" lines={2}>{result.snippet}</Text>
      </>}
      media={result.imageUrl ? <img {...photoSources(result.imageUrl, LIST_PHOTO_SIZES)} alt="" {...imageProps} /> : <Icon />}
      mediaSize={result.imageUrl ? "lg" : "icon"}
      mediaAbove={result.imageUrl ? "sm" : undefined}
      stackBelow="sm"
    />
  );
}

export default function Search() {
  const { query, scope, isAuthenticated, results } = useLoaderData<typeof loader>();
  const hasQuery = query.trim().length > 0;
  const searchInputRef = useUrlSyncedInput(query);
  const showPrivatePrompt = scope === "shopping-list" && !isAuthenticated;
  // From lg the scopes stand in a column beside the results. Narrower, they stack above them, so they run in a row there,
  // as the app's scope bar does, and leave the first screen to the results.
  const scopesBesideResults = useMediaQuery("(min-width: 64rem)", true);
  const resultCounts = results.reduce<Record<SearchEntityType, number>>(
    (counts, result) => ({
      ...counts,
      [result.type]: counts[result.type] + 1,
    }),
    { recipe: 0, cookbook: 0, chef: 0, "shopping-list-item": 0 },
  );
  const scopeHref = (searchScope: SearchScope) => {
    const params = new URLSearchParams();
    params.set("scope", searchScope);
    if (query.trim()) params.set("q", query.trim());
    return `/search?${params.toString()}`;
  };

  return (
    <CookbookPage>
      {/* Held like a book (fold.css), the heading, field and quick filters keep the left page and the results run down
          the right. */}
      <section data-fold-book="">
        <header data-fold-page="left" className="grid gap-8 border-b border-[var(--sj-border-strong)] py-8 lg:grid-cols-[minmax(0,1fr)_20.625rem]">
          <div className="max-w-3xl">
            <div className="sj-eyebrow">
              <SearchIcon className="size-3.5" aria-hidden="true" />
              Kitchen index
            </div>
            <h1 className="mt-3 font-sj-display text-4xl/10 font-semibold text-[var(--sj-ink)] sm:text-6xl/14 lg:text-7xl/16">
              Find the thing you meant to cook.
            </h1>
            <Form method="get" role="search" className="mt-8 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
              <input type="hidden" name="scope" value={scope} />
              <TextField
                ref={searchInputRef}
                type="search"
                name="q"
                label="Search terms"
                hideLabel
                defaultValue={query}
                // Off, so a document-level Back does not restore stale typed text over the
                // server-rendered query (the browser skips form restoration for these fields).
                autoComplete="off"
                placeholder="tomato basil"
                startAdornment={<SearchIcon />}
                size="lg"
              />
              <Button type="submit">Search</Button>
            </Form>
          </div>

          {/* A <div>, not <aside>: root.tsx already wraps every route in a <main> landmark, so
              an <aside> here would nest a complementary landmark inside it and fail
              landmark-complementary-is-top-level. These result counts are also tightly
              coupled to the page's own search results, not tangential content, so a plain
              container is the right call rather than another named landmark. */}
          {/* Hidden on a phone, where it pushed the results under the tab bar; the result rows name their kind. */}
          <div className="sj-receipt hidden p-5 sm:block">
            <p className="sj-eyebrow">Quick filters</p>
            <ul className="mt-4 space-y-0">
              {(
                [
                  ["recipes", resultCounts.recipe],
                  ["cookbooks", resultCounts.cookbook],
                  ["chefs", resultCounts.chef],
                  ["shopping-list", resultCounts["shopping-list-item"]],
                ] as const
              ).map(([kind, count]) => {
                const row = <><span>{SCOPE_LABELS[kind]}</span>{" "}<strong className="font-sj-ui">{count}</strong></>;
                return (
                  <li key={kind} className="border-b border-[color-mix(in_srgb,var(--sj-border)_65%,transparent)] text-base">
                    {/* A kind with results narrows the search to it, as its scope tab does; one without has none to show.
                        No underline, as on the chef page's counts: over the panel's ruled background the contrast audit
                        reads the underline as the text's background (3.89:1 in dark, Journeys job 159624536859). A whole
                        row on a touch screen too, where a link that stands alone shrinks to its words. */}
                    {count > 0 ? (
                      <Link href={scopeHref(kind)} inline={false} tone="secondary" className="flex min-h-11 items-center justify-between gap-4 py-2.5 no-underline pointer-coarse:flex">{row}</Link>
                    ) : (
                      <span className="flex justify-between gap-4 py-2.5">{row}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </header>

        {/* One column of minmax(0, 1fr) below lg, so the row of scope tabs scrolls inside it instead of widening it. On a
            phone the row stands alone under the header's rule, as the app's scope bar does: the chosen tab names the scope,
            and the heading and description above it pushed the first result under the tab bar. */}
        <div className="grid grid-cols-1 gap-8 py-8 lg:grid-cols-[13.75rem_minmax(0,1fr)]">
          <div className="border-[var(--sj-border)] sm:border-t sm:pt-4 lg:border-r lg:border-t-0 lg:pr-6 lg:pt-0">
            <Heading level={2} size="lg" className="hidden sm:block">{SCOPE_LABELS[scope]}</Heading>
            <p className="mt-2 hidden text-sm/6 text-[var(--sj-ink-soft)] sm:block">{SCOPE_DESCRIPTIONS[scope]}</p>
            <Tabs
              label="Search scope"
              orientation={scopesBesideResults ? "vertical" : "horizontal"}
              className="sm:mt-5"
              value={scope}
              items={SEARCH_SCOPES.map((searchScope) => ({
                value: searchScope,
                href: scopeHref(searchScope),
                label: (scopesBesideResults ? SCOPE_LABELS : SCOPE_ROW_LABELS)[searchScope],
              }))}
            />
            <p className="text-base/6 text-[var(--sj-ink-soft)] font-sj-ui mt-5 hidden text-xs/5 uppercase tracking-[0.14em] sm:block">
              {claim("Shopping List results are private to your signed-in kitchen.", { source: { test: "test/lib/search.server.test.ts::search.server > keeps shopping-list search private to the signed-in owner" }, verify: [{ testExists: "test/lib/search.server.test.ts::search.server > keeps shopping-list search private to the signed-in owner" }] })}
            </p>
          </div>

          {/* <section>, not <main>: root.tsx already renders the page's only <main>. */}
          <section aria-label="Search results">
            <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <Heading level={2} size="xl">{hasQuery ? `Results for "${query.trim()}"` : "Recently searchable"}</Heading>
                <Text tone="muted" size="sm" className="mt-1">{resultCountLabel(results.length)}</Text>
              </div>
            </div>

            {showPrivatePrompt ? (
              <div className="mb-4 border-y border-[var(--sj-brass)] bg-[color-mix(in_srgb,var(--sj-brass)_12%,var(--sj-panel-solid))] py-4 text-sm text-[var(--sj-ink)]">
                Log in to search your private shopping list.
              </div>
            ) : null}

            {!hasQuery ? (
              <div className="mb-4 border-y border-dashed border-[var(--sj-border-strong)] py-4">
                <Text tone="muted" size="sm" className="leading-6">
                  Try searching by ingredient, step wording, cookbook theme, chef username, or shopping list category.
                </Text>
              </div>
            ) : null}

            {results.length > 0 ? (
              <ItemGroup aria-label="Results" variant="divided">
                {results.map((result, index) => (
                  <ResultCard key={`${result.type}:${result.id}`} result={result} imageProps={listImageProps(index)} />
                ))}
              </ItemGroup>
            ) : (
              <Empty headingLevel={2} align="start" description={<>
                <Text tone="muted" className="mx-auto mt-2 max-w-xl">
                  Broaden the scope, try an ingredient, or search for a chef username.
                </Text>
              </>} title="No matches yet" />
            )}
          </section>
        </div>
      </section>
    </CookbookPage>
  );
}
