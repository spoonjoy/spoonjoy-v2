// The meal plan in a calendar app: the cook's private link to their plan's iCal feed, made, copied, opened in their
// calendar app, replaced or turned off from one sheet. Only the link's hash is kept, so the link shows once, when it
// is made; after that the sheet says when it was made and offers a new one instead.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CalendarPlus } from "lucide-react";
import { useFetcher, useLocation, type FetcherWithComponents } from "react-router";
import { calendarLinkIn, errorsFor, webcalUrl, type PlanActionAnswer } from "~/domains/planning";
import { Button } from "~/components/ouro/button/button";
import { CopyButton } from "~/components/ouro/copy-button/copy-button";
import { LocalDate } from "~/components/ouro/local-date/local-date";
import { Sheet } from "~/components/ouro/sheet/sheet";
import { Text } from "~/components/ouro/text/text";
import { TextField } from "~/components/ouro/text-field/text-field";
import { useCurrentAnswer } from "~/hooks/use-current-answer";
import { forgetOneTimeValue, hasOneTimeValue, useOneTimeAnswer, useOneTimeValueInDoubt } from "~/lib/one-time-value";
import { claim } from "~/lib/ouro/claims";

const MAKE = "make-feed-link";
const REVOKE = "revoke-feed-link";

type FeedFormProps = { fetcher: FetcherWithComponents<PlanActionAnswer>; intent: string; children: ReactNode };

// Sent apart from the plan's own forms, so adding a meal meanwhile can't drop the answer with a new link in it.
function FeedForm({ fetcher, intent, children }: FeedFormProps) {
  return (
    <fetcher.Form method="post">
      <input type="hidden" name="intent" value={intent} />
      {children}
    </fetcher.Form>
  );
}

/** What the last make or turn-off did, or "" when there is nothing to say. */
function feedResult(answer: PlanActionAnswer, freshUrl: string | null) {
  if (freshUrl) {
    if (answer?.intent !== MAKE || !answer.feedUrl) return "Copy your calendar link now: Spoonjoy shows it only this once.";
    const made = answer.replaced ? "Made a new calendar link; the old one no longer works." : "Made your calendar link.";
    return `${made} Copy it now: Spoonjoy shows it only this once.`;
  }
  if (answer?.intent !== REVOKE || answer.revoked === undefined) return "";
  return answer.revoked ? "Turned off your calendar link. Calendars subscribed to it stop getting your plan." : "There was no calendar link to turn off.";
}

export type CalendarFeedProps = {
  /** When the cook's link was made, as an ISO instant, or null when they have none. */
  madeAt: string | null;
  /** The page's own answer, for a form sent without JavaScript. */
  answer: PlanActionAnswer;
};

/** The header's Add to calendar button, and the sheet it opens. */
export function CalendarFeed({ madeAt, answer: pageAnswer }: CalendarFeedProps) {
  const { pathname } = useLocation();
  // Open from the start only when the plan comes back after an error page, with a new link still to show.
  const [open, setOpen] = useState(() => hasOneTimeValue(pathname));
  // One each, so turning a link off, which never waits, doesn't drop the answer with a new link in it.
  const making = useFetcher<PlanActionAnswer>();
  const ending = useFetcher<PlanActionAnswer>();
  const lastMaking = useCurrentAnswer(making.data, making.state !== "idle");
  const lastEnding = useCurrentAnswer(ending.data, ending.state !== "idle");
  // Only the later of the two is still current.
  const answer = making.data || ending.data ? (lastMaking ?? lastEnding) : pageAnswer;
  const lastMade = answer?.intent === MAKE && answer.feedUrl ? answer : undefined;
  // A link made in this visit shows until the sheet closes; reopened, the sheet treats it like any older link.
  const made = useOneTimeAnswer(lastMade, calendarLinkIn, madeAt === null ? [] : [madeAt]);
  const freshUrl = made?.feedUrl ?? null;
  // Turn off may have ended it, and the plan hasn't said yet.
  const inDoubt = useOneTimeValueInDoubt() !== null;
  const error = errorsFor(answer, MAKE)?.general ?? errorsFor(answer, REVOKE)?.general;
  const turnedOff = answer?.intent === REVOKE && answer.revoked !== undefined;
  // After a turn-off, whose button is gone, the focus lands on the one that makes a link.
  const makeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (turnedOff) makeButton.current?.focus();
  }, [turnedOff]);
  // The answer says whether there is a link before the page's reload brings `madeAt`, so the sheet changes once. After
  // that the page knows better: a link made just before Turn off is gone, though its answer came later.
  const hasLink = Boolean(made) || (lastMade !== undefined && making.state !== "idle") || (madeAt !== null && !turnedOff);

  // Only the button opens the sheet, so the sheet's own change is always a close.
  function close() {
    // One in doubt hasn't been seen since, so it stays for when the sheet opens again.
    if (!inDoubt) forgetOneTimeValue();
    setOpen(false);
  }

  return (
    <>
      <Button variant="outline" tone="secondary" size="sm" startIcon={CalendarPlus} onClick={() => setOpen(true)}>
        Add to calendar
      </Button>
      <Sheet
        open={open}
        onOpenChange={close}
        title="Add your meal plan to a calendar"
        description={claim("A private link lets your calendar app show the meals you plan, from four weeks back to thirteen weeks ahead. Anyone with the link can see your plan, so give it only to your calendar.", { source: { test: "test/domains/planning/feed-link.server.test.ts::the calendar feed behind a link > gives the owner and the plan's live entries from four weeks back to thirteen weeks on, with each recipe's servings" }, verify: [{ testExists: "test/domains/planning/feed-link.server.test.ts::the calendar feed behind a link > gives the owner and the plan's live entries from four weeks back to thirteen weeks on, with each recipe's servings" }] })}
        className="mx-auto max-w-lg"
      >
        {/* The link is a secret: analytics never records a click or an address inside this sheet. */}
        <div className="ph-no-capture grid gap-4">
          {/* One status line, there from the sheet's start, so a screen reader hears each change to it; empty, it takes no room. */}
          <Text role="status" className="empty:-mb-4">{feedResult(answer, freshUrl)}</Text>
          {error ? <Text role="alert" tone="destructive">{error}</Text> : null}
          {freshUrl ? (
            <>
              {/* The new link takes the focus from the button that made it, which is gone. */}
              <TextField label="Calendar link" value={freshUrl} readOnly autoFocus />
              <div className="flex flex-wrap gap-2">
                <Button href={webcalUrl(freshUrl)} size="sm">Open in calendar app</Button>
                <CopyButton value={freshUrl} label="Copy link" />
              </div>
              <Text size="sm" tone="muted">Using Google Calendar? Copy the link, then add it under Other calendars, From URL.</Text>
            </>
          ) : inDoubt ? (
            <Text tone="muted">Spoonjoy is checking whether your new link still works.</Text>
          ) : hasLink && madeAt ? (
            <Text tone="muted">
              You made your link on <LocalDate value={madeAt} />. Spoonjoy can't show it again; to add your plan to
              another calendar, make a new link, and the old one stops working.
            </Text>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {freshUrl ? null : (
              <FeedForm fetcher={making} intent={MAKE}>
                {/* A link made before Turn off is answered may be the one it ends. */}
                <Button ref={makeButton} type="submit" size="sm" disabled={ending.state === "submitting"} loading={making.state !== "idle"} loadingLabel="Making a calendar link">
                  {hasLink ? "Make a new link" : "Make a calendar link"}
                </Button>
              </FeedForm>
            )}
            {hasLink ? (
              <FeedForm fetcher={ending} intent={REVOKE}>
                <Button type="submit" variant="outline" tone="destructive" size="sm" loading={ending.state !== "idle"} loadingLabel="Turning off the calendar link">
                  Turn off link
                </Button>
              </FeedForm>
            ) : null}
          </div>
        </div>
      </Sheet>
    </>
  );
}
