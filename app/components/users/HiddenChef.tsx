import { isRouteErrorResponse, useRouteError } from "react-router";
import { CookbookPage } from "~/components/cookbook/page";
import { RouteErrorContent } from "~/components/errors/route-error";
import { Button } from "~/components/ouro/button/button";
import { PageHeader } from "~/components/ouro/page-header/page-header";

/**
 * The error boundary of every page about one chef. A chef the viewer hid (hiddenChefResponse) gets a page that says so;
 * any other error gets the app's usual error screen, inside the app's own layout.
 */
export function HiddenChefErrorBoundary() {
  const error = useRouteError();
  if (!isRouteErrorResponse(error) || error.status !== 404 || (error.data as { hidden?: unknown } | null)?.hidden !== true) {
    return <RouteErrorContent error={error} />;
  }
  return (
    <CookbookPage>
      <PageHeader
        eyebrow="Chefs"
        title="You've hidden this chef."
        size="lg"
        divider
        description="You reported or blocked them, so Spoonjoy keeps them out of your kitchen. If you only blocked them, unblock them in Settings to see them again."
      />
      <div className="mt-6 flex flex-wrap gap-3">
        <Button href="/recipes" variant="outline" tone="secondary">Browse recipes</Button>
      </div>
    </CookbookPage>
  );
}
