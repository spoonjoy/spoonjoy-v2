import { useEffect } from "react";
import { isRouteErrorResponse, useLocation } from "react-router";
import { CookbookPage } from "~/components/cookbook/page";
import { PageHeader } from "~/components/ouro/page-header/page-header";
import { Text } from "~/components/ouro/text/text";
import { Button } from "~/components/ouro/button/button";
import { OneTimeValueNote } from "~/components/errors/one-time-value-note";
import { isNetworkFailure } from "~/lib/network-failure";
import { noteSeen, useAccountInTab, useMayHaveEnded, useShowsOneTimeValue } from "~/lib/one-time-value";

// The words for a route error: what happened, in plain language, by status.
export function routeErrorCopy(error: unknown): { status: number; title: string; message: string } {
  if (isNetworkFailure(error)) {
    return { status: 503, title: "We can't reach Spoonjoy.", message: "The connection dropped before this page arrived. Check your connection and try again." };
  }
  const isResponse = isRouteErrorResponse(error);
  const status = isResponse ? error.status : 500;
  if (status === 404) {
    return { status, title: "Page not found.", message: "The page you're looking for doesn't exist or may have moved." };
  }
  if (status === 403) return { status, title: "Not allowed.", message: "You don't have access to this page." };
  if (status === 401) return { status, title: "Please sign in.", message: "You need to be signed in to view this page." };
  if (isResponse && status === 503 && typeof error.data === "string" && error.data.trim()) {
    // The database was briefly unavailable: the page says so and that trying again will work.
    return { status, title: "Not just now.", message: error.data };
  }
  if (isResponse && status >= 400 && status < 500) {
    const message = typeof error.data === "string" && error.data.trim() ? error.data : "Try again, or head back home.";
    return { status, title: "We can't open that.", message };
  }
  return { status, title: "That's on our side.", message: "We hit an unexpected snag. Try again in a moment." };
}

// The generic error screen, used by the root boundary (inside its own <main>) and by route
// boundaries that only special-case some errors (inside the app's <main>).
export function RouteErrorContent({ error }: { error: unknown }) {
  const { status, title, message } = routeErrorCopy(error);
  const { pathname, search } = useLocation();
  useAccountInTab();
  // A page that is gone, or closed to this person, such as when they are signed out, shows nothing it held.
  const oneTimeValue = useShowsOneTimeValue(![401, 403, 404, 410].includes(status));
  // The page that could say whether it did is the one that didn't load.
  const inDoubt = useMayHaveEnded();
  useEffect(() => {
    if (oneTimeValue) noteSeen(oneTimeValue);
  }, [oneTimeValue]);
  const tryAgain = status === 503 || inDoubt;
  return (
    // The mark tells ~/lib/kept-typing that nobody threw away what was typed on the page this replaced.
    <CookbookPage>
      <PageHeader eyebrow="Spoonjoy" title={title} size="lg" divider description={message} data-route-error="" />
      {oneTimeValue ? <OneTimeValueNote {...oneTimeValue} /> : null}
      {inDoubt ? <Text className="mt-6">Spoonjoy hasn't confirmed whether your new link or token still works. Try again before you leave this page, or you won't see it again.</Text> : null}
      <div className="mt-6 flex flex-wrap gap-3">
        {tryAgain ? <Button href={`${pathname}${search}`}>Try again</Button> : null}
        {isNetworkFailure(error) ? null : <Button href="/" variant={tryAgain ? "outline" : undefined} tone={tryAgain ? "secondary" : undefined}>Go home</Button>}
        {status === 401 ? <Button href="/login" variant="outline" tone="secondary">Log in</Button> : null}
      </div>
    </CookbookPage>
  );
}
