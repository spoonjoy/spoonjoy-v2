# Fieldset

Generated from the source beside it and installed with it, so the two match.

A titled group of related fields, such as an address, rendered as a `<fieldset>` named by its legend. `disabled` disables every native control and every `Field` inside it at once.

```tsx
import { Fieldset } from "@/components/ouro/field/fieldset";

<Fieldset legend="Shipping address" description="Where we send your order.">
  <Field label="Street" name="street"><FieldControl autoComplete="street-address" /></Field>
  <Field label="City" name="city"><FieldControl autoComplete="address-level2" /></Field>
</Fieldset>
```

- Use `Field` instead for a single control.

A group of checkboxes or radios that make one choice uses their group component, which takes the same `legend`.

Props (* is required):
- children*: ReactNode. The fields and controls in the group.
- className: string. Layout only: margins, width, grid placement (`mt-6`). Appearance classes warn in development.
- description: ReactNode. Supporting text under the legend, read after it through `aria-describedby`.
- disabled: boolean. Disables every native control and every `Field` inside it, and fades the legend.
- hideLegend: boolean. Hides the legend visually; screen readers still read it as the group's name.
- legend*: string. What the group is, shown above it and read as the group's name. Required: a group of controls needs a name. To hide it visually, keep it and add `hideLegend`.
