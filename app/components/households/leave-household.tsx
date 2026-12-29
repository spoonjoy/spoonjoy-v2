// The household page's Leave section. The last person to leave deletes the household, so they are told what goes first.
import { Form as RouterForm, useSubmit } from "react-router";
import { Button } from "~/components/ouro/button/button";
import { ConfirmDialog } from "~/components/ouro/dialog/confirm-dialog";
import { Form } from "~/components/ouro/form/form";
import { SectionHeader } from "~/components/ouro/section-header/section-header";
import { Text } from "~/components/ouro/text/text";
import type { HouseholdDeparture } from "~/domains/households-and-identity";

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

// The box's description is a paragraph, so its lists are spans, and each line ends in a full stop for a screen reader,
// which reads the description as one run of text.
function WhatGoes({ departure: { name, lists, meals, earlierMeals }, changed }: { departure: HouseholdDeparture; changed: boolean }) {
  return (
    <span role="region" aria-label="What leaving deletes" tabIndex={0} className="block max-h-[40dvh] space-y-3 overflow-y-auto wrap-anywhere">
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
  const empty = lists.length > 0 ? `Nothing is on its shared lists (${lists.map((list) => list.name).join(", ")}) or its meal plan.` : "It has no shared lists or planned meals.";
  return `You’re the last person in ${name}, so leaving deletes it for good. ${empty} Invites you’ve sent stop working.`;
}

/**
 * `departure` is what goes when the person leaves, or null while others stay. `changed` is the same, read again when
 * they pressed Leave and it was no longer what the page had told them; nothing was deleted.
 */
export function LeaveHousehold({ departure, changed, onChangedClose }: { departure: HouseholdDeparture | null; changed: HouseholdDeparture | null; onChangedClose: () => void }) {
  const submit = useSubmit();
  const confirmProps = (goes: HouseholdDeparture, isChanged: boolean) => ({
    title: `Leave and delete ${goes.name}?`,
    description: <WhatGoes departure={goes} changed={isChanged} />,
    confirmLabel: "Leave and delete household",
    tone: "destructive" as const,
    onConfirm: () => void submit({ intent: "leave", departureVersion: goes.version }, { method: "post" }),
  });
  const holdsSomething = departure !== null && (departure.lists.some((list) => list.items > 0) || departure.meals.length + departure.earlierMeals > 0);
  return (
    <section className="mt-10" aria-labelledby="household-leave">
      <SectionHeader id="household-leave" title="Leave" />
      {holdsSomething ? (
        <ConfirmDialog
          {...confirmProps(departure, false)}
          trigger={<Button variant="outline" tone="destructive" className="mt-4">Leave household</Button>}
        />
      ) : (
        <Form method="post" render={<RouterForm />} className="mt-4">
          <input type="hidden" name="intent" value="leave" />
          {departure ? (
            <>
              <Text id="household-leave-deletes">{nothingGoes(departure)}</Text>
              <input type="hidden" name="departureVersion" value={departure.version} />
            </>
          ) : null}
          <div className="flex">
            <Button type="submit" variant="outline" tone="destructive" aria-describedby={departure ? "household-leave-deletes" : undefined}>
              Leave household
            </Button>
          </div>
        </Form>
      )}
      {changed ? <ConfirmDialog key={changed.version} open onOpenChange={onChangedClose} {...confirmProps(changed, true)} /> : null}
    </section>
  );
}
