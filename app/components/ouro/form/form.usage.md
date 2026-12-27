# Form

Generated from the source beside it and installed with it, so the two match.

A form that validates with the browser's own constraints (`required`, `type="email"`, `pattern`) and shows server errors on the matching fields. Pass `errors` straight from your action; each message lands on the field with that `name`, and focus moves to the first field with an error. Bind an accepted action answer with the framework-free `formErrors` constructor in `@/lib/ouro/form-answer`. Server errors only show: unlike the browser's checks they never block the next submit, so the user can always send the form again.

```tsx
import { Form } from "@/components/ouro/form/form";

// Checked in the browser, with no router or server: each submit's own answer, so the same mistake shows again.
import { formErrors } from "@/lib/ouro/form-answer";
const [answer, setAnswer] = useState<{ errors: FormErrors }>();
<Form
  errors={formErrors(answer, answer?.errors)}
  onSubmit={(event) => {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("name"));
    setAnswer({ errors: name === "admin" ? { name: "That name is taken." } : {} });
  }}
>
  <TextField label="Display name" name="name" required />
  <Button type="submit">Save</Button>
</Form>
// With a router: the action's answer.
import { formErrors } from "@/lib/ouro/form-answer";
const actionData = useActionData<typeof action>();
<Form method="post" errors={formErrors(actionData, actionData?.errors)} render={<RouterForm />}>
  <TextField label="Email" name="email" type="email" required />
  <Button type="submit">Save</Button>
</Form>
// The action answers { errors: { general, email } }: map its keys to this form's field names.
const errors = actionData?.errors;
<Form method="post" errors={formErrors(actionData, { form: errors?.general, email: errors?.email })} render={<RouterForm />}>
  <TextField label="Email" name="email" type="email" required />
  <Button type="submit">Subscribe</Button>
</Form>
```

- Use `EditSheet` instead for a form in a dialog that saves and closes, and a plain `<form>` when nothing needs validating.

A submit is checked in this order. First the browser's own checks (`required`, `type="email"`, `pattern`): a failure stops the submit, marks each failing field with the browser's message and moves focus to the first. Then your `onSubmit`, which runs only when those pass and can still call `event.preventDefault()`. Then the server, whose answer comes back as `errors`.

Props (* is required):
- children*: ReactNode. The fields and the submit button.
- className: string. Layout only: margins, width, grid placement. Fields stack with a gap by default; appearance classes warn in development.
- errors: ReadonlyFormErrors | FormErrorValue | null. Errors by field name, from your action or submit handler: `errors={formErrors(actionData, actionData?.errors)}` (import `formErrors` from `@/lib/ouro/form-answer`). Each changed answer, including an equal one, shows its messages again and moves focus once. Rebuilding the value or its mapped messages with the same answer is not a new answer: nothing moves. Each one shows on the field with that `name`, which gets `aria-invalid` and links the message, in the server HTML too. A field's own `error` prop wins over it, and a message goes away once the user changes that field. When new errors arrive, focus moves to the first field with one, in page order. The `form` key shows in an alert at the top of the form, in the server HTML too; a key no rendered field is named joins it once the page hydrates, and warns in development.
- errorSummary: FormErrorSummary. Translates the summary a screen reader hears first after a submit that leaves field errors: how many problems there are, and the first in page order, which is the field focus moves to. `label` is that field's label text, or `undefined` when it cannot be read; `message` is its error, or `""` when that cannot be read. A message at the top of the form counts as one problem. The summary is visually hidden: each field shows its own error.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.

```ts
type ErrorMessage = string | ReactElement;
type FormErrorSummary = (
  count: number,
  first: {
    label: string | undefined;
    message: string;
  },
) => string;
type FormErrorValue = ReadonlyFormErrors & { readonly [errorValueBrand]: true };
type ReadonlyErrorMessages = ErrorMessage | readonly ErrorMessage[];
type ReadonlyFormErrors = Readonly<Record<string, ReadonlyErrorMessages | null | undefined>>;
```
