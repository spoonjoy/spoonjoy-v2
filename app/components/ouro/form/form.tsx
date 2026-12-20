"use client";

import { Form as BaseForm } from "@base-ui/react/form";
import { isValidElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX, type ReactNode, type Ref } from "react";
import { useAppearanceClassNameCheck } from "~/lib/ouro/class-name-check";
import { cn } from "~/lib/ouro/cn";
import { formErrorIdentity, type FormErrorIdentity, type FormErrorValue, type ReadonlyFormErrors } from "~/lib/ouro/form-answer";
import { useDevWarnings } from "~/lib/ouro/use-dev-messages";
import { useMergedRef } from "~/lib/ouro/refs";
import { errorMessageKey, errorMessages, FormErrorsContext, type ErrorMessage } from "~/lib/ouro/use-field";

/**
 * Errors by field name: one message, or several as an array. A React Router action returns
 * this shape. A message is text or a React node, so it can carry a link. The `form` key holds
 * messages about the whole form. A key may hold nothing (`undefined`, `null`, an empty string
 * or list), so an object mapped from an action's answer needs no cleanup.
 * @claim "A key may hold nothing (`undefined`" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form > treats no errors, null and an empty object as the same, and an element with a loop in its props as new)
 * @claim "A key may hold nothing (`undefined`" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form-level messages (review fix round 1, finding 3) > follows its own fix: an object mapped key by key shows the message once and warns about nothing, whatever is missing)
 */
export type { FormErrors } from "~/lib/ouro/form-answer";

/** A read-only error projection, including the frozen arrays returned by `formErrors`. */
export type { ReadonlyFormErrors } from "~/lib/ouro/form-answer";

/** What a {@link FormProps.errorSummary} receives: the number of problems, and the first one in page order. */
export type FormErrorSummary = (
  count: number,
  first: {
    label: string | undefined;
    message: string;
  },
) => string;

/** Props for {@link Form}: a `<form>`'s attributes, one complete `errors` value, and Base UI Form's `render`. */
export type FormProps = Omit<BaseForm.Props, "className" | "errors" | "children"> & {
  /**
   * Errors by field name, from your action or submit handler: `errors={formErrors(actionData, actionData?.errors)}`
   * (import `formErrors` from `@/lib/ouro/form-answer`). Each changed answer, including an equal one, shows its
   * messages again and moves focus once. Rebuilding the value or its mapped messages with
   * the same answer is not a new answer: nothing moves.
   * Each one shows on the field with that `name`, which gets `aria-invalid` and links the
   * message, in the server HTML too. A field's own `error` prop wins over it, and a message
   * goes away once the user changes that field. When new errors arrive, focus moves to the
   * first field with one, in page order. The `form` key shows in an alert at the top of
   * the form, in the server HTML too; a key no rendered field is named joins it once the
   * page hydrates, and warns in development. A message is text or a React node (a message
   * with a link), and an array is several messages.
   *
   * With the same answer, a message the user cleared stays cleared, even if its key goes away and comes
   * back; messages the user hasn't cleared update in place (new text, a new React node), without moving
   * focus or replacing the alert, though a screen reader may read changed alert text.
   * No answer (`null`/`undefined`) is not a new answer either, and keeps what the user cleared.
   * Cached/reused or primitive answers need `{ key }`, changed only when a new answer comes in, never
   * when a submit starts: `formErrors(data, data.errors, { key: savedAt })`. Form doesn't work out which of
   * a router's data belongs to this form: pass this form's own.
   *
   * A plain object (`errors={{ email: "Taken." }}`) works for errors you show yourself, compared by
   * content, so the same mistake twice doesn't show again; use `formErrors` for answers, from the first
   * render: switching between the two is not a new answer, and keeps what the user cleared. JSON, a
   * spread, structured cloning or a server component's props keep only the messages:
   * build the value beside Form, on the server and in the browser.
   *
   * These errors only show: they never block the next submit, so the user can always send
   * the form again (a server error may be fixed by changing another field, or by trying
   * again). The browser's own checks (`required`, `type="email"`) still block a submit.
   * @claim "works for errors you show yourself, compared by" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form > compares errors by content: an equal object rebuilt on every render shows nothing again and moves no focus)
   * @claim "works for errors you show yourself, compared by" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form > answer-bearing errors > seeds representation switches without inventing arrival, losing a clear or moving focus)
   * @claim "Each changed answer, including an equal" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form > a new answer and a re-render > keeps a cleared message cleared through the next submit's own re-render, then shows the equal answer and moves focus once when it arrives)
   * @claim "Rebuilding the value or its mapped" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form > compares errors by content: an equal object rebuilt on every render shows nothing again and moves no focus)
   * @claim "Each one shows on the field" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form server rendering > links a form error to its control in the server HTML (task 1 review, finding 1))
   * @claim "The `form` key shows in an" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form-level messages (review fix round 1, finding 3) > shows a form error and keys no field claims in an alert at the top of the form)
   * @claim "The `form` key shows in an" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form-level messages (review fix round 1, finding 3) > warns in development about a key no field claims, naming the key, the form's fields and both fixes)
   * @claim "No answer (`null`/`undefined`) is not a new answer" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form > answer-bearing errors > preserves a clear through omission, empty projections and absent answers, then restores it on the next accepted answer)
   * @claim "Cached/reused or primitive answers need `{" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form > answer-bearing errors > keeps a cached answer cleared for key zero, including rebuilt sources, and restores once for its next acceptance key)
   * @claim "These errors only show: they never" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form errors are display-only (review fix round 1, finding 1) > resubmits a TextField after a server error, with the field unchanged)
   */
  errors?: ReadonlyFormErrors | FormErrorValue | null | undefined;
  /** Not a prop. Bind the accepted answer inside `errors`: `errors={formErrors(answer, messages)}`. */
  result?: { 'Use errors={formErrors(answer, messages)}': never };
  /**
   * Translates the summary a screen reader hears first after a submit that leaves field errors:
   * how many problems there are, and the first in page order, which is the field focus moves to.
   * `label` is that field's label text, or `undefined` when it cannot be read; `message` is its
   * error, or `""` when that cannot be read. A message at the top of the form counts as one
   * problem. The summary is visually hidden: each field shows its own error.
   * @example
   * <Form errors={errors} errorSummary={(count, first) => `No se pudo guardar: ${count}. ${first.label ?? ""}: ${first.message}`}>
   * @claim "Translates the summary a screen reader" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form error summary > translates the summary through errorSummary, with the count, label and message)
   * @claim "A message at the top of the form counts as one problem" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form error summary > counts a message at the top of the form as one problem, and shows it as well)
   * @claim "The summary is visually hidden" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form error summary > says how many problems there are, and the first in page order, once per submit)
   */
  errorSummary?: FormErrorSummary | undefined;
  /** The fields and the submit button. */
  children: ReactNode;
  /**
   * Layout only: margins, width, grid placement. Fields stack with a gap by default;
   * appearance classes warn in development.
   */
  className?: string | undefined;

  /** Not a prop. Ouro UI uses `errors`: `<Form errors={actionData?.errors}>`. */
  validationErrors?: { 'Use <Form errors={actionData?.errors}>': never };
};

const EMPTY: ReadonlyFormErrors = {};

function maskErrors(projection: ReadonlyFormErrors | null | undefined, cleared: Set<string>): ReadonlyFormErrors {
  return Object.fromEntries(Object.entries(projection ?? EMPTY).filter(([name]) => !cleared.has(name)));
}

/**
 * The message at the top of the form, for the `form` key and keys no field claims: the
 * destructive color, with an outline only while focused.
 * @claim "The message at the top of" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form-level messages (review fix round 1, finding 3) > shows a form error and keys no field claims in an alert at the top of the form)
 */
const formMessageClass =
  "grid gap-1 text-sm leading-5 text-destructive outline-ring outline-offset-2 focus-visible:outline-2 focus-visible:outline-solid";

/** The key for a message about the whole form, shown at its top. */
const FORM_KEY = "form";

/**
 * How deep `sameContent` looks before it calls two values different: past any real message, short of a loop.
 *
 * @claim "How deep `sameContent` looks before it" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form > treats no errors, null and an empty object as the same, and an element with a loop in its props as new)
 */
const MAX_DEPTH = 40;

/**
 * Whether two error values hold the same content: equal text, arrays and plain objects with
 * equal entries, and React elements of the same type and key with equal props. An app that
 * builds its errors object while rendering passes a new, equal one on every render.
 * @claim "Whether two error values hold the" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form > compares errors by content: an equal object rebuilt on every render shows nothing again and moves no focus)
 * @claim "An app that builds its errors" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form > compares errors by content: an equal object rebuilt on every render shows nothing again and moves no focus)
 */
function sameContent(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || depth === MAX_DEPTH) return false;
  if (isValidElement(a) || isValidElement(b)) {
    return isValidElement(a) && isValidElement(b) && a.type === b.type && a.key === b.key && sameContent(a.props, b.props, depth + 1);
  }
  const keys = Object.keys(a);
  return (
    Array.isArray(a) === Array.isArray(b) &&
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameContent((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], depth + 1))
  );
}

/**
 * Whether an element takes focus: hidden inputs and hidden copies of a control do not, and
 * neither does a disabled control, which the user cannot change (a disabled checkbox or
 * radio is a `<span aria-disabled>` that would otherwise accept focus).
 */
const focusable = (element: HTMLElement) =>
  !element.matches('input[type="hidden"], [aria-hidden="true"], [hidden], :disabled, [aria-disabled="true"]');

/** In a radio group, the picked radio is the way in, when it can take focus; otherwise the element itself. */
function entryPoint(element: HTMLElement): HTMLElement {
  if (element.getAttribute("role") !== "radio") return element;
  const picked = element.closest('[role="radiogroup"]')!.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]');
  return picked && focusable(picked) ? picked : element;
}

/**
 * The summary a screen reader hears first: how many problems there are, then the first one's label
 * and message. The message is dropped when its text cannot be read.
 */
const defaultErrorSummary: FormErrorSummary = (count, first) => {
  const problems = `Couldn't save: ${count} ${count === 1 ? "problem" : "problems"}.`;
  return first.message === "" ? problems : `${problems} ${first.label ? `${first.label}: ` : ""}${first.message}`;
};

/**
 * The element that shows a control's error: the one its `aria-describedby` names with an
 * `-error` id, which a Field renders. A radio in a group shares the group's, so the group counts once.
 */
function errorElementOf(control: HTMLElement): HTMLElement | undefined {
  return control
    .getAttribute("aria-describedby")
    ?.split(" ")
    .map((id) => control.ownerDocument.getElementById(id))
    .find((element): element is HTMLElement => element?.id.endsWith("-error") === true);
}

/**
 * A control's label text, read from the page: its radio group's `aria-labelledby`, its own, or
 * its `<label>`. `undefined` for a control whose label cannot be read.
 */
function labelOf(control: HTMLElement): string | undefined {
  const named = control.closest<HTMLElement>('[role="radiogroup"]') ?? control;
  const labelledBy = named.getAttribute("aria-labelledby");
  const text =
    labelledBy === null
      ? (control as Partial<HTMLInputElement>).labels?.[0]?.textContent
      : labelledBy
          .split(" ")
          .map((id) => control.ownerDocument.getElementById(id)?.textContent)
          .filter(Boolean)
          .join(" ");
  return text?.trim() || undefined;
}

/** A control's error text: its first message when several are listed, or "" for a control whose error cannot be read. */
function messageOf(control: HTMLElement): string {
  const error = errorElementOf(control);
  return ((error?.querySelector("li") ?? error)?.textContent ?? "").trim();
}

/** Whether a form's errors hold any message to show: a field's, or one at the top. */
function hasMessages(errors: ReadonlyFormErrors): boolean {
  return Object.values(errors).some((message) => errorMessages(message).length > 0);
}

/**
 * The messages at the top of the form: the `form` key's first, then the keys no field claims.
 * @claim "The messages at the top of the form" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form-level messages (review fix round 1, finding 3) > shows a form error and keys no field claims in an alert at the top of the form)
 */
function topMessagesOf(errors: ReadonlyFormErrors, showsAtTop: (key: string) => boolean): ErrorMessage[] {
  const keys = Object.keys(errors).filter(showsAtTop);
  return [...keys.filter((key) => key === FORM_KEY), ...keys.filter((key) => key !== FORM_KEY)].flatMap((key) =>
    errorMessages(errors[key]),
  );
}

/**
 * The summary of a submit's errors, or `undefined` when no focusable field shows one. Counts each
 * field once, plus one for the messages at the top of the form, and reads the first field in page
 * order: the one focus moves to.
 * @claim "The summary of a submit's errors" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form error summary > has no summary and no alert when the only field with an error cannot take focus)
 * @claim "Counts each field once" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form error summary > counts a radio group once and names it by its legend)
 * @claim "reads the first field in page order" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form error summary > counts several problems and reads the first in page order, not the order the action lists them)
 * @claim "plus one for the messages at the top of the form" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form error summary > counts a message at the top of the form as one problem, and shows it as well)
 */
function summarize(form: HTMLFormElement, topMessages: number, summary: FormErrorSummary): string | undefined {
  const invalid = [...form.querySelectorAll<HTMLElement>('[aria-invalid="true"]')].filter(focusable);
  const first = invalid[0];
  if (!first) return undefined;
  const fields = new Set(invalid.map((control) => errorElementOf(control) ?? control)).size;
  return summary(fields + (topMessages > 0 ? 1 : 0), { label: labelOf(first), message: messageOf(first) });
}

/**
 * A form that validates with the browser's own constraints (`required`, `type="email"`,
 * `pattern`) and shows server errors on the matching fields. Pass `errors` straight from
 * your action; each message lands on the field with that `name`, and focus moves to the
 * first field with an error. Bind an accepted action answer with the framework-free
 * `formErrors` constructor in `@/lib/ouro/form-answer`. Server errors only show: unlike the browser's checks they
 * never block the next submit, so the user can always send the form again. A Form submits
 * only itself: its submit event stops there, so a Form in a sheet inside another Form
 * never submits the outer one. It renders a `<form>`, so `action` and `method` pass
 * through; to submit through React Router, render its `Form`: `render={<RouterForm />}`.
 *
 * A submit is checked in this order. First the browser's own checks (`required`,
 * `type="email"`, `pattern`): a failure stops the submit, marks each failing field with the
 * browser's message and moves focus to the first. Then your `onSubmit`, which runs only when
 * those pass and can still call `event.preventDefault()`. Then the server, whose answer
 * comes back as `errors`.
 *
 * The keys of `errors` are your fields' `name`s, and `form` is the message about the whole
 * form. An action that answers with other keys is mapped where you pass them:
 * `errors={formErrors(data, { form: data?.errors?.general, email: data?.errors?.email })}`. A key that no field
 * in this form is named shows at the top of the form and warns in development with the key,
 * this form's field names and the fix; with two forms on one route, pass each only its own
 * keys.
 *
 * Why `formErrors(answer, messages)`: Form has to tell a new answer from the same one rendered again. `answer`
 * is the object your action or submit handler gave back for this submit, and `messages` are its errors by
 * field name. Each new `answer` object is a new answer, even with the same messages: every message shows
 * again, including one the user cleared, and focus moves once. Rendering again with the same `answer` is not: a
 * message the user cleared by editing its field stays cleared, and focus stays put. So build the value
 * in the render, as the examples do. Form never guesses that an answer arrived from a submit starting, a wait
 * or a navigation. You choose which answer belongs to this form, so with two Forms on one route, pass
 * each its own. When the answer is the same object every time (a cache) or not an object at all, add a
 * key you change when a new answer comes in: `formErrors(data, data.errors, { key: savedAt })`.
 *
 * A plain object, `errors={{ email: "Taken." }}`, still works, but Form compares it by its content: the
 * same mistake made twice looks like no change, so it does not show again. Use `formErrors` for answers,
 * from the first render, while the answer is still `undefined`: switching between a plain object and
 * `formErrors` is not a new answer, so it moves no focus and keeps what the user cleared. The answer lives in memory only: JSON,
 * a spread, structured cloning and passing it from a server component keep the messages and lose the
 * answer. Reconstruct beside Form in each environment, from the answer or key you have there; the value
 * never keeps or serializes the rest of the answer.
 *
 * The message about the whole form is an alert (`role="alert"`). It is in the page only
 * while there is a message, and each answer adds a new one with its text already in it,
 * which is what screen readers announce; `getByRole("alert")` finds nothing on a form
 * without one. A field's message is not an alert: it is that control's description, so
 * assert it with `toHaveAccessibleDescription`.
 *
 * After a submit that leaves field errors, focus moves to the first field, and once the browser has painted
 * that move the alert opens with a visually hidden summary, such as "Couldn't save: 1 problem. Name: You
 * already have a recipe called Pasta.". Screen readers announce the summary after the field, so they speak
 * the field, then its error. The same summary is not announced again while the errors stand,
 * and a changed error, or one the user fixed and got back, announces again. Pass `errorSummary` to translate it.
 * A message at the top of the form counts as one problem.
 *
 * Focus moves to the first field with an error when errors arrive after a submit. A page
 * that loads with `errors` already set (a post without JavaScript, or a reload) shows them
 * in the server HTML and moves no focus: nothing was submitted from this page, and taking
 * focus on load would drop a keyboard or screen-reader user into the middle of a page they
 * have not read. To send them to the errors on load, put an in-page link to the form in
 * your page's own error summary.
 *
 * Use `EditSheet` instead for a form in a dialog that saves and closes, and a plain
 * `<form>` when nothing needs validating.
 *
 * @group Forms
 * @see https://ui.ouroboros.bot/docs/form
 *
 * @example
 * // Checked in the browser, with no router or server: each submit's own answer, so the same mistake shows again.
 * import { formErrors } from "@/lib/ouro/form-answer";
 * const [answer, setAnswer] = useState<{ errors: FormErrors }>();
 * <Form
 *   errors={formErrors(answer, answer?.errors)}
 *   onSubmit={(event) => {
 *     event.preventDefault();
 *     const name = String(new FormData(event.currentTarget).get("name"));
 *     setAnswer({ errors: name === "admin" ? { name: "That name is taken." } : {} });
 *   }}
 * >
 *   <TextField label="Display name" name="name" required />
 *   <Button type="submit">Save</Button>
 * </Form>
 *
 * @example
 * // With a router: the action's answer.
 * import { formErrors } from "@/lib/ouro/form-answer";
 * const actionData = useActionData<typeof action>();
 * <Form method="post" errors={formErrors(actionData, actionData?.errors)} render={<RouterForm />}>
 *   <TextField label="Email" name="email" type="email" required />
 *   <Button type="submit">Save</Button>
 * </Form>
 *
 * @example
 * // The action answers { errors: { general, email } }: map its keys to this form's field names.
 * const errors = actionData?.errors;
 * <Form method="post" errors={formErrors(actionData, { form: errors?.general, email: errors?.email })} render={<RouterForm />}>
 *   <TextField label="Email" name="email" type="email" required />
 *   <Button type="submit">Subscribe</Button>
 * </Form>
 * @claim "Each new `answer` object is a new answer" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form > a new answer and a re-render > keeps a cleared message cleared through the next submit's own re-render, then shows the equal answer and moves focus once when it arrives)
 * @claim "Rendering again with the same `answer` is not" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form > answer-bearing errors > renders new uncleared node props and handlers without restoring a masked error or replacing its alert)
 * @claim "but Form compares it by its content" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form > compares errors by content: an equal object rebuilt on every render shows nothing again and moves no focus)
 * @claim "switching between a plain object and" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form > answer-bearing errors > seeds representation switches without inventing arrival, losing a clear or moving focus)
 * @claim "Server errors only show: unlike the" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form errors are display-only (review fix round 1, finding 1) > still blocks a submit on the browser's own constraints)
 * @claim "Server errors only show: unlike the" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form errors are display-only (review fix round 1, finding 1) > resubmits a TextField after a server error, with the field unchanged)
 * @claim "A Form submits only itself: its" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form submits only itself (review fix round 1, finding 2) > stops its submit event from reaching a Form around it in the React tree)
 * @claim "First the browser's own checks (`required`" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form > validates with the browser's constraints and focuses the first invalid control)
 * @claim "A key that no field in" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form-level messages (review fix round 1, finding 3) > warns in development about a key no field claims, naming the key, the form's fields and both fixes)
 * @claim "A key that no field in" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form-level messages (review fix round 1, finding 3) > shows a form error and keys no field claims in an alert at the top of the form)
 * @claim "Form never guesses that an answer arrived" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form > a new answer and a re-render > keeps a cleared message cleared through the next submit's own re-render, then shows the equal answer and moves focus once when it arrives)
 * @claim "You choose which answer belongs to this form" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form-level messages (review fix round 1, finding 3) > warns in development about a key no field claims, naming the key, the form's fields and both fixes)
 * @claim "Reconstruct beside Form in each environment" registry/ouro/lib/ouro/form-answer.test.ts verify:testExists(registry/ouro/lib/ouro/form-answer.test.ts::formErrors answer value > enumerates and serializes only selected messages, never a cyclic private answer or its getter)
 * @claim "Reconstruct beside Form in each environment" registry/ouro/lib/ouro/form-answer.test.ts verify:testExists(registry/ouro/lib/ouro/form-answer.test.ts::formErrors answer value > interns object keys without retaining the key payload and lets the key override source identity)
 * @claim "It is in the page only" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form-level messages (review fix round 1, finding 3) > adds the alert to the page with its message already in it, each time an answer arrives, so screen readers announce it)
 * @claim "A page that loads with `errors`" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form-level messages (review fix round 1, finding 3) > leaves focus where the browser put it when the page loads with errors)
 * @claim "A page that loads with `errors`" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form-level messages (review fix round 1, finding 3) > puts the form error in the server HTML)
 * @claim "After a submit that leaves field errors" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form error summary > says how many problems there are, and the first in page order, once per submit)
 * @claim "once the browser has painted that move" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form error summary > opens the alert two frames after focus moves to the field, so the summary is announced after the field)
 * @claim "Screen readers announce the summary after the field" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form error summary > opens the alert two frames after focus moves to the field, so the summary is announced after the field)
 * @claim "The same summary is not announced again" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form error summary > does not announce an unchanged summary again, but announces a changed one)
 * @claim "and a changed error, or one the user fixed" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form error summary > announces the same error again once the user has changed the field)
 * @claim "A message at the top of the form counts as one problem" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form error summary > counts a message at the top of the form as one problem, and shows it as well)
 */
export function Form(props: FormProps): JSX.Element {
  const {
    errors: errorsProp,
    result,
    onSubmit,
    children,
    className,
    errorSummary = defaultErrorSummary,
    // Guard props (hint types), dropped here so they never reach the DOM.
    validationErrors,
    ...rest
  } = props;

  useAppearanceClassNameCheck(
    "Form",
    className,
    process.env.NODE_ENV !== "production"
      ? "style fields in your theme (--input, --ring, --radius)"
      : /* istanbul ignore next @preserve -- production only */ "",
  );
  const identity = formErrorIdentity(errorsProp);
  const mode = identity ? "answer" : "raw";
  const accepted = identity?.kind === "none" ? undefined : identity;
  const [shown, setShown] = useState({
    mode,
    source: errorsProp,
    identity: accepted as FormErrorIdentity | undefined,
    rawErrors: errorsProp,
    cleared: new Set<string>(),
    arrivals: 0,
  });
  if (mode !== shown.mode) {
    // A representation switch establishes a baseline, not an accepted answer.
    setShown({ ...shown, mode, source: errorsProp, identity: accepted, rawErrors: maskErrors(errorsProp, shown.cleared) });
  } else if (accepted && (!shown.identity || accepted.kind !== shown.identity.kind || !Object.is(accepted.value, shown.identity.value))) {
    // Answer identity is the sole arrival authority; projection changes never reset a mask.
    setShown({ ...shown, source: errorsProp, identity: accepted, cleared: new Set(), arrivals: shown.arrivals + 1 });
  } else if (mode === "raw" && errorsProp !== shown.source && !sameContent(errorsProp ?? EMPTY, shown.source ?? EMPTY)) {
    setShown({ ...shown, source: errorsProp, rawErrors: errorsProp, cleared: new Set(), arrivals: shown.arrivals + 1 });
  }
  const errors = useMemo(
    () => mode === "answer" ? maskErrors(errorsProp, shown.cleared) : shown.rawErrors,
    [mode, errorsProp, shown.cleared, shown.rawErrors],
  );
  // The alert's state: the arrival it was decided for, its key (a new key is a new element, so a
  // new announcement) and the summary it opens with. A summary equal to the one shown keeps its key,
  // so an unchanged refusal is not announced again.
  const [alert, setAlert] = useState<{ arrival: number; key: number; summary: string | undefined }>({
    arrival: 0,
    key: 0,
    summary: undefined,
  });
  // The key of the alert the page has shown since its focus moved. A new alert with a summary is held out
  // of the page until then (see the effect after focus moves), so it is inserted whole, with its summary.
  const [revealedKey, setRevealedKey] = useState(0);
  const alertHeld = alert.summary !== undefined && alert.key !== revealedKey;
  const clear = useCallback((name: string) => {
    if (!errors || !Object.hasOwn(errors, name)) return;
    // Once the user changes a field, its problem is gone: a later identical error is news.
    setAlert((current) => ({ ...current, summary: undefined }));
    setShown((current) => {
      if (current.cleared.has(name)) return current;
      const next: Record<string, ReadonlyFormErrors[string]> = { ...current.rawErrors };
      delete next[name];
      return { ...current, rawErrors: next, cleared: new Set([...current.cleared, name]) };
    });
  }, [errors, setShown]);

  // The names of the fields in the form, which claim their errors. Fields register once
  // mounted, so the server and the first client render show only the `form` key at the
  // top; keys no field claims (a typo, a field that is not rendered) join it after
  // hydration. A message never shows twice.
  const names = useRef(new Map<string, number>());
  const [claims, setClaims] = useState<{ ready: boolean; names: string[] }>({ ready: false, names: [] });
  const sync = useCallback(() => setClaims({ ready: true, names: [...names.current.keys()] }), []);
  const register = useCallback(
    (name: string) => {
      names.current.set(name, (names.current.get(name) ?? 0) + 1);
      sync();
      return () => {
        const count = names.current.get(name)! - 1;
        if (count === 0) names.current.delete(name);
        else names.current.set(name, count);
        sync();
      };
    },
    [sync],
  );
  useEffect(sync, [sync]);
  const value = useMemo(() => ({ errors: errors ?? EMPTY, clear, register }), [errors, clear, register]);
  const showsAtTop = useCallback(
    (key: string) => key === FORM_KEY || (claims.ready && !claims.names.includes(key)),
    [claims],
  );

  useDevWarnings(
    "Form",
    process.env.NODE_ENV !== "production"
      ? () => [
          validationErrors !== undefined && ["validationErrors is not a prop", "<Form errors={actionData?.errors}>"],
          (result !== undefined || Object.hasOwn(props, "result")) && ["result is not a prop", "errors={formErrors(answer, messages)}"],
          ...Object.keys(errorsProp ?? EMPTY)
            .filter((key) => key !== FORM_KEY && !names.current.has(key) && errorMessages(errorsProp![key]).length > 0)
            .map((key) => unclaimedWarning(key, [...names.current.keys()])),
        ]
      : /* istanbul ignore next @preserve -- production only */ undefined,
  );

  // When new errors arrive, focus the first field showing one, in page order, or the
  // message at the top when no field has one. Not on the first render: a page that loads
  // with errors leaves focus where the browser puts it. The summary is decided right after
  // the commit that shows the errors (before paint, in the same task); the alert that carries
  // it waits for focus, in the effect below.
  const formRef = useRef<HTMLFormElement>(null);
  const messageRef = useRef<HTMLDivElement>(null);
  const focusedFor = useRef(0);
  useLayoutEffect(() => {
    if (alert.arrival === shown.arrivals) return;
    const shownErrors = errors ?? EMPTY;
    const summary = hasMessages(shownErrors)
      ? summarize(formRef.current!, topMessagesOf(shownErrors, showsAtTop).length, errorSummary)
      : undefined;
    setAlert((current) => ({
      arrival: shown.arrivals,
      key: summary === current.summary ? current.key : shown.arrivals,
      summary,
    }));
  }, [alert.arrival, shown.arrivals, errors, showsAtTop, errorSummary]);
  useEffect(() => {
    if (focusedFor.current === alert.arrival) return;
    focusedFor.current = alert.arrival;
    if (!hasMessages(errors ?? EMPTY)) return;
    const invalid = [...formRef.current!.querySelectorAll<HTMLElement>('[aria-invalid="true"]')].find(focusable);
    (invalid ? entryPoint(invalid) : messageRef.current)?.focus();
  }, [alert.arrival, errors]);
  // The alert with a summary is inserted after focus has moved to the field, not with it. The browser
  // sends a focus move to assistive tech in the frame that paints it, so the alert is inserted two frames
  // after focus: the first frame's callbacks run before that frame is painted, the second's after it.
  // A key replaced before its reveal sets a key nothing shows any more, and the newer key stays held.
  useEffect(() => {
    const key = alert.key;
    requestAnimationFrame(() => requestAnimationFrame(() => setRevealedKey(key)));
  }, [alert.key]);

  // A submit stops at its own Form: React bubbles events through portals, so a Form in a
  // sheet would otherwise reach the Form the sheet sits in.
  const submit: NonNullable<BaseForm.Props["onSubmit"]> = (event) => {
    event.stopPropagation();
    onSubmit?.(event);
  };
  const setFormRef = useMergedRef(rest.ref, formRef);

  return (
    <FormErrorsContext.Provider value={value}>
      {/* Base UI's Form runs the browser's checks: it blocks a submit while a constraint
          fails and focuses the first such control. Ouro's errors never reach it, so they
          never block a submit. */}
      <BaseForm data-slot="form" {...rest} ref={setFormRef} onSubmit={submit} data-ouro="form" className={cn("grid min-w-0 gap-5", className)}>
        {/* A new element for each announcement: each arrival, unless its summary repeats the last one. A held
            alert stays out of the page until focus has moved, and an arrival that has no summary decided yet
            waits for the layout effect that decides it, so it is inserted whole. */}
        <FormMessage
          key={alert.key}
          ref={messageRef}
          errors={errors ?? EMPTY}
          showsAtTop={showsAtTop}
          summary={alert.summary}
          pending={alertHeld || (alert.arrival !== shown.arrivals && alert.summary === undefined)}
        />
        {children}
      </BaseForm>
    </FormErrorsContext.Provider>
  );
}

/**
 * The development message for an `errors` key no field in the form is named: the key, the
 * fields there are, and both fixes. Development only.
 * @claim "The development message for an `errors`" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form-level messages (review fix round 1, finding 3) > warns in development about a key no field claims, naming the key, the form's fields and both fixes)
 */
function unclaimedWarning(key: string, fields: string[]): readonly [string, string] {
  const property = (name: string) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name));
  const read = (name: string) => (property(name) === name ? `errors.${name}` : `errors[${property(name)}]`);
  const own = fields.map((name) => `${property(name)}: ${read(name)}`).join(", ");
  return fields.length === 0
    ? [
        `errors has the key "${key}", but the form has no named field, so the message shows at the top of the form`,
        `a message about the whole form goes under the "${FORM_KEY}" key: errors={{ ${FORM_KEY}: ${read(key)} }}`,
      ]
    : [
        `errors has the key "${key}", but the form's fields are named ${fields.join(", ")}, so the message shows at the top of the form`,
        `a message about the whole form goes under the "${FORM_KEY}" key: errors={{ ${FORM_KEY}: ${read(key)}, ${own} }}; ` +
          `one that belongs to another form is left out: errors={{ ${own} }}`,
      ];
}

/**
 * The message at the top of the form. It is in the page only while it has a message or a summary,
 * and it arrives with its text already in it: an element added with `role="alert"` and its text
 * is what screen readers announce, and a test's `getByRole("alert")` finds a message or nothing.
 * The summary comes first and is visually hidden, so an alert whose only text is that summary takes
 * no room.
 * @claim "The summary comes first and is visually hidden" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form error summary > says how many problems there are, and the first in page order, once per submit)
 */
function FormMessage({
  ref,
  errors,
  showsAtTop,
  summary,
  pending,
}: {
  ref: Ref<HTMLDivElement>;
  errors: ReadonlyFormErrors;
  showsAtTop: (key: string) => boolean;
  summary: string | undefined;
  pending: boolean;
}): JSX.Element | null {
  const messages = topMessagesOf(errors, showsAtTop);
  if (pending || (messages.length === 0 && summary === undefined)) return null;
  return (
    <div data-slot="form-message" ref={ref} role="alert" tabIndex={-1} data-ouro="form-message" className={cn(formMessageClass, messages.length === 0 && "sr-only")}>
      {summary !== undefined && <span data-slot="form-summary" className="sr-only">{summary}</span>}
      {messages.map((message, index) => (
        <p data-slot="form-error" key={errorMessageKey(message, index)} className="m-0">
          {message}
        </p>
      ))}
    </div>
  );
}
