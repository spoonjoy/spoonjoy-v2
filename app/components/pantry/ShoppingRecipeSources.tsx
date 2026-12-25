import { useId } from "react";
import { Cover } from "~/components/ouro/cover/cover";
import { Heading } from "~/components/ouro/text/heading";
import { Link } from "~/components/ouro/link/link";
import { Text } from "~/components/ouro/text/text";
import { CoverProvenanceBadge } from "~/components/recipe/CoverProvenanceBadge";
import { shoppingRecipeSourceSummary, type ShoppingRecipeSource } from "~/lib/shopping-recipe-sources";

/**
 * The chef's recipes that call for what is on the shopping list, beside the list on a wide window, as spoonjoy-apple's
 * ShoppingRecipeSourcesPane shows them. app/styles/tailwind.css shows it on a wide page, and fold.css under Add from
 * recipe on a page folded in two.
 */
export function ShoppingRecipeSources({ sources }: { sources: ShoppingRecipeSource[] }) {
  const id = useId();
  return (
    <aside className="sj-shopping-sources" aria-labelledby={`${id}-heading`} data-testid="shopping-recipe-sources">
      <Text size="sm" tone="muted">From the list</Text>
      <Heading id={`${id}-heading`} level={2} size="xl" className="mt-1">For these recipes</Heading>
      <Text tone="muted" className="mt-1">Recipes that call for what you are buying.</Text>
      {sources.length === 0 ? (
        <Text tone="muted" className="mt-4">Add a recipe&apos;s ingredients to the list and the recipe shows up here.</Text>
      ) : (
        <ul className="sj-list-ruled mt-4">
          {sources.map((source) => (
            <li key={source.id} className="flex items-center gap-3 py-3">
              {/* Its cover, or its initial without one; decoration, since the title is beside it. */}
              <Cover data-testid={`shopping-recipe-source-cover-${source.id}`} title={source.title} src={source.coverImageUrl ?? undefined} />
              <div className="min-w-0 flex-1">
                <Link href={`/recipes/${source.id}`} tone="secondary" aria-describedby={`${id}-${source.id}`}>
                  {source.title}
                </Link>
                <Text id={`${id}-${source.id}`} size="sm" tone={source.remainingItemIds.length === 0 ? "success" : "muted"}>
                  {shoppingRecipeSourceSummary(source)}
                </Text>
              </div>
              <CoverProvenanceBadge label={source.coverProvenanceLabel} />
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}
