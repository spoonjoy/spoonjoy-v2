// The household page's Leave section. The last person to leave deletes the household, so they are told what goes first.
import { useState } from "react";
import { Form as RouterForm, useSubmit } from "react-router";
import { Button } from "~/components/ouro/button/button";
import { ConfirmDialog } from "~/components/ouro/dialog/confirm-dialog";
import { Form } from "~/components/ouro/form/form";
import { SectionHeader } from "~/components/ouro/section-header/section-header";
import { Text } from "~/components/ouro/text/text";
import type { HouseholdDeparture } from "~/domains/households-and-identity";

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

// The box's description is a paragraph, so its lists are spans, and each line ends in a full stop for a screen reader,
// which reads the description as one run of text. The part that scrolls has no label: a label would be read in place of
// the text inside it.
function WhatGoes({ departure: { name, lists, meals, earlierMeals }, changed }: { departure: HouseholdDeparture; changed: boolean }) {
  return (
    <span role="group" tabIndex={0} className="block max-h-[40dvh] space-y-3 overflow-y-auto wrap-anywhere">
      {changed ? <span className="block">This household changed after you opened the page, so nothing was deleted. Check what goes now. </span> : null}
      <span className="block">You’re the last person in {name}, so leaving deletes it for good. You can’t undo this. </span>
      {lists.length > 0 ? (
        <span className="block">
          <span className="block font-medium text-foreground">Shared lists: </span>
          {lists.map((list) => <span key={list.id} className="block">{list.name}, {count(list.items, "item")}. </span>)}
        </span>
      ) : null}
      {meals.length + earlierMeals > 0 ? (
        <span className="block">
          <span className="block font-medium text-foreground">Planned meals: </span>
          {meals.map((meal) => <span key={meal.id} className="block">{meal.day}: {meal.type}, {meal.title}. </span>)}
          {earlierMeals > 0 ? <span className="block">{count(earlierMeals, "meal")} from earlier days. </span> : null}
        </span>
      ) : null}
      <span className="block">Invites you’ve sent stop working. Your own lists, meal plan and recipes stay.</span>
    </span>
  );
}

function nothingGoes({ name, lists }: HouseholdDeparture) {
  const empty = lists.length > 0 ? `Nothing is on its shared lists (${lists.map((list) => list.name).join(", ")}) or its meal plan.` : "Its lists and meal plan are empty.";
  return `You’re the last person in ${name}, so leaving deletes it for good. ${empty} Invites you’ve sent stop working.`;
}

/** What the form sends while the page has yet to say what goes; the server answers with what does. */
export const ASK_FIRST = "ask";

/**
 * `departure` is what goes when the person leaves, or null while others stay. `asked` is the server's answer to a Leave
 * it held back: what goes now, and whether that changed since the page said so.
 */
export function LeaveHousehold({ departure, asked, onAskedClose }: {
  departure: HouseholdDeparture | null;
  asked: { departure: HouseholdDeparture; changed: boolean } | null;
  onAskedClose: () => void;
}) {
  const submit = useSubmit();
  const [asking, setAsking] = useState(false);
  const holdsSomething = departure ? departure.lists.some((list) => list.items > 0) || departure.meals.length + departure.earlierMeals > 0 : false;
  // A box that closed because someone joined must not come back by itself when they leave.
  if (asking && !holdsSomething) setAsking(false);
  const goes = asked?.departure ?? (asking && holdsSomething ? departure : null);
  return (
    <section className="mt-10" aria-labelledby="household-leave">
      <SectionHeader id="household-leave" title="Leave" />
      <Form
        method="post"
        render={<RouterForm />}
        className="mt-4"
        onSubmit={(event) => {
          if (!holdsSomething) return;
          event.preventDefault();
          setAsking(true);
        }}
      >
        <input type="hidden" name="intent" value="leave" />
        {departure ? <input type="hidden" name="departureVersion" value={holdsSomething ? ASK_FIRST : departure.version} /> : null}
        {departure && !holdsSomething ? <Text id="household-leave-deletes" className="wrap-anywhere">{nothingGoes(departure)}</Text> : null}
        <div className="flex">
          <Button
            type="submit"
            // Safari doesn't focus a clicked button, and closing the box returns focus to what had it.
            onClick={(event) => event.currentTarget.focus()}
            variant="outline"
            tone="destructive"
            aria-haspopup={holdsSomething ? "dialog" : undefined}
            aria-describedby={departure && !holdsSomething ? "household-leave-deletes" : undefined}
          >
            Leave household
          </Button>
        </div>
      </Form>
      {goes ? (
        <ConfirmDialog
          open
          onOpenChange={() => {
            setAsking(false);
            onAskedClose();
          }}
          title={`Leave and delete ${goes.name}?`}
          description={<WhatGoes departure={goes} changed={asked?.changed ?? false} />}
          confirmLabel="Leave and delete household"
          tone="destructive"
          onConfirm={() => void submit({ intent: "leave", departureVersion: goes.version }, { method: "post" })}
        />
      ) : null}
    </section>
  );
}
