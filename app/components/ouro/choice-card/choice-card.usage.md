# ChoiceCard

Generated from the source beside it and installed with it, so the two match.

A set of choices shown as cards, each with a picture, a label and a line of description, for picking exactly one: a cover photo, a plan, a layout. The cards are a native radio group under a legend, so the arrow keys move between them, a plain form submits the chosen value, and screen readers hear "Cover photo, radio group" and each card's label and description. The chosen card takes the primary color and a check.

```tsx
import { ChoiceCard } from "@/components/ouro/choice-card/choice-card";

<ChoiceCard
  legend="Cover photo"
  name="cover"
  items={photos.map((photo) => ({ value: photo.id, label: photo.title, media: <img src={photo.url} alt="" /> }))}
/>
```

- Use `RadioGroup` instead for plain text choices, `SegmentedControl` for two to five short options that switch a view, and `Select` for a long list.

Props (* is required):
- className: string. Layout only: margins, width (`mt-6`). Appearance classes warn in development.
- columns: 2 | 3 | 4 = 3. How many cards a row holds on a wide screen; on a phone each row holds one, or two with `columns` of 3 or more.
- defaultValue: string. The value chosen at first, for an uncontrolled group.
- description: ReactNode. Supporting text under the legend, read with the group.
- disabled: boolean. Disables every card.
- error: ReadonlyErrorMessages. What is wrong, shown under the cards in the destructive tone and read with each choice.
- hideLegend: boolean. Keeps the legend for screen readers only, when a heading above already says it.
- items*: readonly ChoiceCardItem[]. The choices.
- legend*: string. What is being chosen, above the cards and read as the group's name.
- name: string. The form field name the chosen value submits under.
- onValueChange: ((value: string) => void). Called with the value of the card the person chooses.
- ref: Ref<HTMLFieldSetElement>. Reaches the rendered element.
- required: boolean. A choice must be made before the form submits; the legend shows the required mark.
- value: string. The chosen value, for a controlled group; pair it with `onValueChange`.

```ts
interface ChoiceCardItem {
  /** What the group submits when this card is chosen, and its `value` then. */
  value: string;
  /** The choice's name, under its media. */
  label: string;
  /** Supporting text under the label, read after it. */
  description?: ReactNode | undefined;
  /** A picture of the choice above its label, such as `<img src={cover} alt="" />`: give it `alt=""` when the label says what it shows. It fills the card's width. */
  media?: ReactNode | undefined;
  /** Disables this one card; the arrow keys skip it. */
  disabled?: boolean | undefined;
}
type ErrorMessage = string | ReactElement;
type ReadonlyErrorMessages = ErrorMessage | readonly ErrorMessage[];
```
