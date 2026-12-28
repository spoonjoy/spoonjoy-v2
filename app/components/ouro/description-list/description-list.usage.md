# DescriptionList

Generated from the source beside it and installed with it, so the two match.

One thing's details as pairs of a term and its value: a recipe's prep time and servings, an order's date and total, an account's email. In a narrow space, a phone or a side sheet, each term sits above its details; once the list is 28rem wide the terms form a column beside them, separated by space. It takes the width it is given.

```tsx
import { DescriptionList } from "@/components/ouro/description-list/description-list";

<DescriptionList
  items={[
    { term: "Prep time", details: "20 minutes" },
    { term: "Cook time", details: "4 hours" },
    { term: "Serves", details: "6" },
  ]}
/>
```

- Use `Table` instead to compare many things across the same columns, and `ItemGroup` for a list of things a person opens or acts on.

Props (* is required):
- className: string. Layout only: margins, width (`mt-6`, `max-w-2xl`). Appearance classes warn in development.
- items*: readonly DescriptionListItem[]. The pairs, in order: `{ term, details }`.
- ref: Ref<HTMLDListElement>. Reaches the rendered element.
- stackBelow: "sm" | "md" | "xs" | "never" = "sm". While the list itself is narrower than this, each term sits above its details, as on a phone or in a narrow sheet; from it up, the terms form a column beside them. `xs` is 18rem (288px), `sm` 28rem (448px), `md` 32rem (512px), and `never` keeps them side by side at every width. The list's own width decides, not the window's, so a list in a side sheet stacks on a wide screen too.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.

```ts
interface DescriptionListItem {
  /** What the details describe: "Prep time", "Email". */
  term: ReactNode;
  /** The value: text, a link, a badge. */
  details: ReactNode;
}
```
