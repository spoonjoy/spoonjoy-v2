# Combobox

Generated from the source beside it and installed with it, so the two match.

A text input that filters a list of items as people type, on the Field contract: pass `label`, `items`, and `error` from your server action or client check. It picks one item, several as chips with `multiple`, or accepts any text with `allowCustomValue`.

```tsx
import { Combobox } from "@/components/ouro/combobox/combobox";

<Combobox label="Herb" name="herb" items={["Basil", "Dill", "Thyme"]} />
<Combobox label="Tags" name="tags" multiple items={tags} defaultValue={["Quick"]} />
<Combobox label="Recipe" items={results} loading={searching} onInputChange={search} />
<Combobox label="To" multiple autoHighlight items={people} resultsFor={answeredQuery} loading={searching} onInputChange={search} />
<Combobox label="Cuisine" name="cuisine" allowCustomValue items={["Italian", "Thai"]} />
<Combobox label="Tags" name="tags" multiple allowCustomValue items={["Weeknight", "Vegan"]} />
```

- Use `Select` instead for a short list people don't need to search, and `TextField` for free text with no suggestions.

Pass `onInputChange` and `loading` to search on your server. Add `autoHighlight` and `resultsFor` to wait for the typed query's answer when Enter arrives before the results.

Props (* is required):
- autoHighlight: boolean. The first item that matches is highlighted as people type, so Enter picks it.
- className: string. Layout only: margins, width, grid placement (`mt-4`, `col-span-2`). Appearance classes warn in development; style fields in your theme.
- clearLabel: string = "Clear" (one value), "Clear all selections" (multiple). The name of the button that clears the selected value, as text rather than an `aria-label`, so a test's label lookup for the field finds the field alone. With `multiple`, it clears all selections without clearing the search.
- closeLabel: string = "Close". The name of the sheet's close button on a phone: an icon button in the top corner, distinct from `doneLabel`'s visible footer button with `multiple`. Translate it with your app.
- description: ReactNode. Supporting text under the label, read after the label through `aria-describedby`.
- disabled: boolean. Disables the field and its buttons, and fades it.
- doneLabel: string = "Done". The label of the button that closes the sheet on a phone with `multiple`. Translate it with your app.
- empty: ReactNode. Content for the empty state in place of `emptyLabel`, such as a picture with words: `empty={<Empty icon={<SearchIcon />} title="No herbs by that name" />}`, in the popup and in the phone's sheet alike.
- emptyLabel: string = "No results". The text the list shows when nothing matches. Translate it with your app.
- error: ReadonlyErrorMessages. What is wrong, from your server action or client check. The message (or several, as a list) shows under the field, which gets `aria-invalid`.
- hideLabel: boolean. Hides the label visually; screen readers still read it as the field's name.
- items*: readonly ComboboxItem[]. What people pick from: strings, or `{ value, label }` objects. Combobox filters them as people type, unless you pass `onInputChange`, which makes them your search results.
- label*: string. What the field is for, shown above it and read as its name. Required: every control needs a name. To hide it visually, keep it and add `hideLabel`. A placeholder is not a label.
- loading: boolean. A search is running: the list shows a spinner and `loadingLabel`, and is `aria-busy`.
- loadingLabel: string = "Loading…". The text the list shows while `loading`. Translate it with your app.
- name: string. The form field name the picked value submits under; `multiple` submits one entry per pick.
- onInputChange: ((text: string) => void). Called with the text as people type. Pass it to search on your server: Combobox then shows `items` as you give them, without filtering, and you set `loading` while a search runs.
- onInputKeyDown: ((event: KeyboardEvent<HTMLInputElement>) => void). Called on each key pressed in the input, before Combobox acts on it. Call `event.preventDefault()` to stop Combobox's own handling of that key (Enter picking, Tab, the arrows), such as to move on from an empty input on Enter.
- placeholder: string. An example shown while the input is empty: `"Search herbs"`. It is not a label; pass `label`.
- readOnly: boolean. People can see the field and what is picked but not change it: the input takes no text, nothing in the list can be picked, and the clear and remove buttons go. The list still opens, to browse.
- ref: Ref<HTMLInputElement>. The input element. On a phone, it is the search input in the sheet, while the sheet is open.
- required: boolean. Something must be picked: the input gets `aria-required`, and the label a marker.
- resultsFor: string | null. The query that `items` answer; `null` means no answer yet. With `autoHighlight`, Enter waits for this query's answer and picks its first enabled, unpicked item. Queries compare ignoring case and extra spaces.
- searchPlaceholder: string = "Search". The prompt in the phone sheet's search input. Translate it with your app.

And the props of at most one of these; mixing them is a type error.

Custom. A Combobox that accepts any text, suggesting matching items as people type.
- allowCustomValue*: true. Accept any text: the value is what is in the input, and items are suggestions.
- customValueLabel: ((text: string) => string) = (text) => `Use “${text}”`. The sheet's row (on a phone) that keeps what was typed, from the text. Translate it with your app.
- defaultValue: string. The text at first, when the field keeps its own.
- multiple: false. One typed value. With `multiple` too, typed text becomes chips: see `ComboboxTokensProps`.
- onValueChange: ((value: string) => void). Called with the text as people type or pick a suggestion. A suggestion puts its `label` in the input, and the text is the value, so an `{ value, label }` item submits its label.
- value: string. The text, when you control it.

Multiple. A Combobox that picks several items, shown as chips in the input.
- allowCustomValue: false. Also take typed text as chips: see `ComboboxTokensProps`.
- clearSearchLabel: string = "Clear search". The name of the button that clears the search without removing selected chips. Translate it with your app.
- defaultValue: string[]. The chips at first, when the field keeps its own.
- inputValue: string. The input's text, when you control it with `onInputChange`. Set it to `""` in `onValueChange` to clear the input after a pick.
- multiple*: true. Pick several items, shown as chips; the value is an array.
- onValueChange: ((value: string[]) => void). Called with the chips' values: picked items' values, and typed text with `allowCustomValue`.
- removeLabel: ((label: string) => string) = (label) => `Remove ${label}`. The name of a chip's remove button, from the chip's label, as visually hidden text and not an `aria-label`. Translate it with your app.
- selectedLabel: string = "Selected". The label before selected values in the phone sheet. Translate it with your app.
- value: string[]. The chips' values, when you control them.

Single. A Combobox that picks one item: its value, or `null` when nothing is picked.
- allowCustomValue: false. Accept any text, not only an item.
- defaultValue: string | null. The item picked at first, when the field keeps its own.
- inputValue: string. The input's text, when you control it with `onInputChange`. Set it to `""` in `onValueChange` to clear the input after a pick.
- multiple: false. Pick several items, shown as chips.
- onValueChange: ((value: string | null) => void). Called with the picked item's value, or `null` when cleared.
- value: string | null. The picked item's value, when you control it; `null` is nothing picked.

Tokens. A token input: picks several items as chips, and makes typed text a chip too, as for a recipe's tags. Suggestions match ignoring case and extra spaces.
- allowCustomValue*: true. Typed text becomes a chip too, on Enter or at a comma.
- clearSearchLabel: string = "Clear search". The name of the button that clears the search without removing selected chips. Translate it with your app.
- customValueLabel: ((text: string) => string) = (text) => `Use “${text}”`. The sheet's row (on a phone) that adds what was typed as a chip, from the text. Translate it with your app.
- defaultValue: string[]. The chips at first, when the field keeps its own.
- inputValue: string. The input's text, when you control it with `onInputChange`. Set it to `""` in `onValueChange` to clear the input after a pick.
- multiple*: true. Pick several items, shown as chips; the value is an array.
- onValueChange: ((value: string[]) => void). Called with the chips' values: picked items' values, and typed text with `allowCustomValue`.
- removeLabel: ((label: string) => string) = (label) => `Remove ${label}`. The name of a chip's remove button, from the chip's label, as visually hidden text and not an `aria-label`. Translate it with your app.
- selectedLabel: string = "Selected". The label before selected values in the phone sheet. Translate it with your app.
- value: string[]. The chips' values, when you control them.

```ts
type ComboboxItem = string | ComboboxItemObject;
interface ComboboxItemObject {
  /** What the item submits, and what `value` and `onValueChange` hold. */
  value: string;
  /** What the item shows, on its row and on its chip with `multiple`; screen readers hear it first. */
  label: string;
  /** The item shows but can't be picked. */
  disabled?: boolean | undefined;
  /** A second, muted line under the label, such as a person's job title or email. It stays on one line, cut with an ellipsis, and shows whole on hover (its `title`). */
  description?: string | undefined;
  /** A picture before the label, on the row and, with `multiple`, on the chip: an `Avatar` with `alt=""` (the label already names it) and `size="xs"`, which fits a chip. */
  media?: ReactNode;
  /** A small mark at the row's end, such as a `<Badge>` that says "1:1". */
  meta?: ReactNode;
}
type ErrorMessage = string | ReactElement;
type ReadonlyErrorMessages = ErrorMessage | readonly ErrorMessage[];
```
