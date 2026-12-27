# SwipeActions

Generated from the source beside it and installed with it, so the two match.

A list row with actions beside it that a horizontal swipe reveals: swipe toward the start for the `trailing` actions (Delete, Archive), toward the end for the `leading` ones (Pin). Wrap the row, usually an `Item`, and name it with `label`. The swipe is for touch and pen, and it is never the only way: a long press on the row opens the same actions as a `Menu` at the finger, for anyone who cannot swipe, and the row's actions button opens that menu too.

```tsx
import { SwipeActions } from "@/components/ouro/swipe-actions/swipe-actions";

<ItemGroup label="Recipes">
  {recipes.map((recipe) => (
    <SwipeActions
      key={recipe.id}
      label={recipe.title}
      leading={[{ label: "Pin", tone: "primary", onClick: () => pin(recipe) }]}
      trailing={[
        {
          label: "Delete",
          tone: "destructive",
          onClick: () => {
            remove(recipe);
            toast("Recipe deleted", { action: { label: "Undo", onClick: () => restore(recipe) } });
          },
        },
        { label: "Archive", onClick: () => archive(recipe) },
      ]}
    >
      <Item href={`/recipes/${recipe.id}`} title={recipe.title} />
    </SwipeActions>
  ))}
</ItemGroup>
```

- When it cannot be undone, open a `ConfirmDialog` from `onClick` instead.
- Use `Item` with `actions` instead when the buttons should always show, and `Menu` with `contextTrigger` for actions on something that is not a list row.

An action that removes its row (Delete, chosen from the actions menu by keyboard) hands focus to the next row's actions button, or the row before's when it was the last, so a keyboard or screen reader user keeps their place in the list.

Props (* is required):
- actionsLabel: string = "Actions for {label}". The accessible name of the row's actions button; `{label}` is the row's `label`. Translate it with the rest of your interface.
- children*: ReactNode. The row itself, usually an `Item`. It may be a link (`<Item href>`): a tap follows it and a swipe does not.
- className: string. Layout only: margins (`mt-2`). Appearance classes warn in development; give an action a `tone`.
- label*: string. Names the row for its actions button: "Braised short ribs" gives "Actions for Braised short ribs". It is always required.
- leading: readonly SwipeAction[]. The actions a swipe toward the end reveals at the start edge, the first one outermost. A full swipe runs the first.
- trailing: readonly SwipeAction[]. The actions a swipe toward the start reveals at the end edge, the first one outermost. A full swipe runs the first.

```ts
interface SwipeAction {
  /** The button's text: a short verb, such as "Delete" or "Pin". */
  label: string;
  /** Runs when the action is chosen: by a tap on its button, from the actions menu, or by a full swipe when it is the first action of its side. The row then closes. */
  onClick: () => void;
  /** The button's color, a theme token name: `destructive` for an action that deletes. @default "secondary" */
  tone?: ToneName | undefined;
}
type ToneName = "primary" | "secondary" | "destructive" | "success" | "warning";
```
