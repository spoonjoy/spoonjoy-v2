# Slider

Generated from the source beside it and installed with it, so the two match.

A labeled slider on the Field contract: pass `label`, and a `defaultValue` (or `value` with `onValueChange`). A value array, `defaultValue={[20, 80]}`, gives a range with a thumb per value. `showValue` shows the value, formatted with `format`. Each thumb has a 44px touch area on phones.

```tsx
import { Slider } from "@/components/ouro/slider/slider";

<Slider label="Servings" name="servings" defaultValue={4} min={1} max={12} showValue />
<Slider label="Price" name="price" defaultValue={[10, 40]} format={{ style: "currency", currency: "USD" }} showValue />
```

- Use `NumberField` instead when people need an exact number, and `RadioGroup` for a few named choices.

In a right-to-left page (`dir="rtl"` on `<html>`) the track runs from the right, and ArrowLeft raises the value.

Props (* is required):
- className: string. Layout only: margins, width, grid placement (`mt-4`, `col-span-2`). Appearance classes warn in development; style sliders in your theme.
- defaultValue: Value. The starting value, when the slider keeps its own. An array gives a range: `defaultValue={[20, 80]}`.
- description: ReactNode. Supporting text under the label, read after the label through `aria-describedby`.
- disabled: boolean. Disables the slider and fades it.
- error: ReadonlyErrorMessages. What is wrong, from your server action or client check. The message (or several, as a list) shows under the slider, which gets `aria-invalid` and the destructive color. A message is text or a React node (one with a link); an empty string or array means valid.
- format: Intl.NumberFormatOptions. How the value reads, as `Intl.NumberFormat` options, for `showValue` and screen readers: `{ style: "percent" }`, `{ style: "currency", currency: "EUR" }`.
- hideLabel: boolean. Hides the label visually; screen readers still read it as the slider's name.
- label*: string. What the slider sets, shown above it and read as its name. Required: every control needs a name. To hide it visually, keep it and add `hideLabel`.
- largeStep: number = 10. The step for Page Up, Page Down and Shift with an arrow key.
- locale: Intl.LocalesArgument = the browser's, once hydrated; en-US in the server's HTML. The locale for `format`.
- max: number = 100. The highest value.
- min: number = 0. The lowest value.
- name: string. The form field name the value submits under; a range submits one entry per thumb.
- onValueChange: ((value: SliderOutput<Value>) => void). Called with the new value as the user drags, presses the track or uses the keyboard: a number, or an array for a range.
- onValueCommitted: ((value: SliderOutput<Value>) => void). Called once the user lets go (or with each key press), with the final value. Use it to save.
- ref: Ref<HTMLInputElement>. The first thumb's `<input type="range">`.
- showValue: boolean. Shows the formatted value at the end of the slider; a range shows both ends: `$10 – $40`.
- step: number = 1. The distance between values.
- thumbLabels: readonly string[] = ["Minimum", "Maximum"]. What each thumb of a range is called, before the label: screen readers hear "Minimum, Price". Translate them with your app.
- value: Value. The value, when you control it. An array gives a thumb per value: `value={[20, 80]}` is a range.

```ts
type ErrorMessage = string | ReactElement;
type ReadonlyErrorMessages = ErrorMessage | readonly ErrorMessage[];
type SliderOutput<Value extends SliderValue> = Value extends readonly number[] ? number[] : number;
type SliderValue = number | readonly number[];
```
