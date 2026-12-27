"use client";

import "~/lib/ouro/last-input";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { JSX, MouseEvent, ReactNode, Ref } from "react";
import { Button } from "~/components/ouro/button/button";
import { Field } from "~/components/ouro/field/field";
import { FieldControl, type FieldControlProps } from "~/components/ouro/field/field-parts";
import { contractWarnings } from "~/components/ouro/field/field-styles";
import { cn } from "~/lib/ouro/cn";
import { useMergedRef } from "~/lib/ouro/refs";
import { FieldOwnerContext, type ReadonlyErrorMessages } from "~/lib/ouro/use-field";
import { useDevWarnings } from "~/lib/ouro/use-dev-messages";
import {
  adornmentClass,
  controlSizeWarning,
  controlVariantWarning,
  endSlotClass,
  groupBaseClass,
  groupSizes,
  groupVariants,
  inputClass,
  nativeClearClass,
  textFieldTypes,
  typeDefaults,
  typeWarning,
  type TextFieldType,
} from "~/components/ouro/text-field/text-field-styles";

/** The props TextField adds to the input attributes it passes through. */
export interface TextFieldOwnProps {
  /**
   * What the field is for, shown above it and read as its name. Required: every control
   * needs a name. To hide it visually, keep it and add `hideLabel`. A placeholder is not a label.
   * @claim "Required: every control needs a name" registry/ouro/components/ouro/text-field/text-field.test-d.ts verify:fileLine(registry/ouro/components/ouro/text-field/text-field.test-d.ts, /expectTypeOf<\{\stype:\s"email"\s\}>\(\)\.not\.toExtend<TextFieldProps>/)
   */
  label: string;
  /** Hides the label visually; screen readers still read it as the field's name. */
  hideLabel?: boolean | undefined;
  /** Supporting text under the label, read after the label through `aria-describedby`. */
  description?: ReactNode | undefined;
  /**
   * What is wrong, from your server action or client check. The message (or several, as a
   * list) shows under the field, which gets `aria-invalid`. A message is text or a React node (one with a link); an empty string or array means valid.
   */
  error?: ReadonlyErrorMessages | undefined;
  /**
   * The field must be filled: it gets `required` and `aria-required`, and the label a marker. In a `Form`, submitting it
   * empty shows the browser's message under the field and never calls `onSubmit`, so write no check of your own.
   * @claim "submitting it empty shows" registry/ouro/components/ouro/form/form.test.tsx verify:testExists(registry/ouro/components/ouro/form/form.test.tsx::Form errors are display-only (review fix round 1, finding 1) > still blocks a submit on the browser's own constraints)
   */
  required?: boolean | undefined;
  /** Disables the field, its buttons included, and fades it. */
  disabled?: boolean | undefined;
  /** The form field name the value submits under. */
  name?: string | undefined;
  /**
   * What kind of text it holds. Each type sets the phone keyboard (`inputMode`) and autofill
   * (`autoComplete`) for you; pass either to override. `password` adds a show/hide button;
   * `date` and `time` open the OS picker. Other kinds of value have their own component:
   * `NumberField` for numbers (`inputMode="numeric"` here for digit codes), `DatePicker` for a
   * date picked from a calendar, `DatePicker` beside a `type="time"` TextField for a date and
   * time (there is no `datetime-local`), and `FileField` for files. Any other string is a type
   * error whose message names them.
   * @default "text"
   * @claim "Each type sets the phone keyboard" registry/ouro/components/ouro/text-field/text-field.test.tsx verify:testExists(registry/ouro/components/ouro/text-field/text-field.test.tsx::TextField > lets the app's inputMode and autoComplete win over the type's defaults)
   * @claim "Each type sets the phone keyboard" registry/ouro/components/ouro/text-field/text-field.test.tsx verify:testExists(registry/ouro/components/ouro/text-field/text-field.test.tsx::TextField types > turns off capitalization and spell check for email and url)
   * @claim "Other kinds of value have their" registry/ouro/components/ouro/text-field/text-field.test.tsx verify:testExists(registry/ouro/components/ouro/text-field/text-field.test.tsx::TextField types > renders a text input with a decimal keyboard and points to NumberField for type=number)
   * @claim "Other kinds of value have their" registry/ouro/components/ouro/text-field/text-field.test.tsx verify:fileLine(registry/ouro/components/ouro/text-field/text-field.test.tsx, /\["datetime-local",\s"has\sno\sdate-and-time\sfield/)
   */
  type?:
    | "text"
    | "email"
    | "password"
    | "tel"
    | "url"
    | "search"
    | "date"
    | "time"
    | (string & { 'number is <NumberField> (digit codes: inputMode="numeric"); a calendar or datetime-local is <DatePicker>; file is <FileField>': never })
    | undefined;
  /**
   * The frame. `outline` draws the bordered box. `plain` draws no border, background or side
   * padding, for a field inside a frame your app draws (a search row with its own rules and
   * a button beside the input); it keeps the focus outline, and the error message still shows
   * under it, but with no border to turn red, color your own frame for an invalid field.
   * Any other string is a type error whose message names the fix. @default "outline"
   * @claim "`plain` draws no border, background or" registry/ouro/components/ouro/text-field/text-field.test.tsx verify:testExists(registry/ouro/components/ouro/text-field/text-field.test.tsx::TextField variant and size > draws no frame of its own with variant plain, and still outlines on keyboard focus)
   * @claim "`plain` draws no border, background or" registry/ouro/components/ouro/text-field/text-field.test.tsx verify:testExists(registry/ouro/components/ouro/text-field/text-field.test.tsx::TextField variant and size > keeps a plain field's buttons inside its box)
   */
  variant?: "outline" | "plain" | (string & { 'default is "outline"; ghost, unstyled and borderless are "plain"': never }) | undefined;
  /**
   * Control size. `sm` matches Button's `sm`: 36px tall (32px from the `sm` breakpoint) with
   * 14px text for fine pointers and 16px text for coarse pointers, with 12px side padding (10px) and a 44px coarse-pointer box. Adornment
   * icons size to the field (1.25em at `sm`, 16px at `md`, 20px at `lg`). `md` is 44px tall with 16px text on phones and steps down to desktop
   * density from the `sm` breakpoint (640px). `lg` is 56px tall (48px on desktop) with 20px
   * text at every width, for a page's main search. The font family is inherited, so set a
   * display font on a parent. It replaces the input's own `size` attribute (a width in
   * characters); set the width with `className`. @default "md"
   * @claim "`sm` matches Button's `sm`: 36px tall (32px" registry/ouro/components/ouro/text-field/text-field.test.tsx verify:testExists(registry/ouro/components/ouro/text-field/text-field.test.tsx::TextField variant and size > sizes sm like Button sm and keeps md, icons following each size)
   * @claim "Adornment icons size to the field" registry/ouro/components/ouro/text-field/text-field.test.tsx verify:testExists(registry/ouro/components/ouro/text-field/text-field.test.tsx::TextField variant and size > sizes sm like Button sm and keeps md, icons following each size) verify:testExists(registry/ouro/components/ouro/text-field/text-field.test.tsx::TextField variant and size > sets 20px text in a taller box with size lg, at phone and desktop widths)
   * @claim "`md` is 44px tall with 16px" registry/ouro/components/ouro/text-field/text-field.touch.test.tsx verify:testExists(registry/ouro/components/ouro/text-field/text-field.touch.test.tsx::keeps 16px text and a 44px box on a landscape phone, past the sm breakpoint)
   * @claim "`lg` is 56px tall (48px on" registry/ouro/components/ouro/text-field/text-area.test.tsx verify:testExists(registry/ouro/components/ouro/text-field/text-area.test.tsx::TextArea variant and size > sets 20px text on 28px lines with size lg, at phone and desktop widths)
   * @claim "`md` is 44px tall with 16px" registry/ouro/components/ouro/text-field/text-field.test.tsx verify:testExists(registry/ouro/components/ouro/text-field/text-field.test.tsx::TextField looks > uses a 16px font on phones, so iOS does not zoom on focus, and a 44px box)
   * @claim "`lg` is 56px tall (48px on" registry/ouro/components/ouro/text-field/text-field.test.tsx verify:testExists(registry/ouro/components/ouro/text-field/text-field.test.tsx::TextField variant and size > sets 20px text in a taller box with size lg, at phone and desktop widths)
   */
  size?: "sm" | "md" | "lg" | (string & { 'default is "md"; "sm" matches Button sm; "lg" is 20px text. For a width, use className="w-40"': never }) | undefined;
  /**
   * Text or an icon inside the box, before the input: `"$"`, `<SearchIcon />`. Text is also
   * read as part of the field's description. Replaces shadcn's InputGroup.
   */
  startAdornment?: ReactNode | undefined;
  /** Text or an icon inside the box, after the input: `"kg"`, `<CheckIcon />`. Text is also read as part of the description. */
  endAdornment?: ReactNode | undefined;
  /**
   * An example of what to type, shown while the field is empty: `"you@example.com"`. It is
   * not a label; pass `label`, which stays visible.
   */
  placeholder?: string | undefined;
  /** Adds a button that empties the field and puts focus back in it. It shows while there is text. */
  clearable?: boolean | undefined;
  /**
   * The name of the clear button that `clearable` adds, as visually hidden text. Translate it with your app.
   * @default "Clear"
   */
  clearLabel?: string | undefined;
  /**
   * The name of a password field's show/hide button, as visually hidden text and not an
   * `aria-label`, so a test's `getByLabel("Password")` finds the input alone; find the button
   * with `getByRole("button", { name: "Show password" })`. It stays the same while the password
   * shows; the button's pressed state (`aria-pressed`) says whether it does. Translate it with your app.
   * @default "Show password"
   */
  showPasswordLabel?: string | undefined;
  /**
   * Layout only: margins, width, grid placement (`mt-4`, `col-span-2`). Appearance classes
   * warn in development; style fields in your theme.
   */
  className?: string | undefined;
  /** The input element. */
  ref?: Ref<HTMLInputElement> | undefined;

  /** Not a prop. Ouro UI uses `error`: `<TextField error="Required.">`. */
  errorMessage?: { 'Use <TextField error="Required.">': never };
  /** Not a prop. Ouro UI uses `description`: `<TextField description="We never share it.">`. */
  helperText?: { 'Use <TextField description="...">': never };
  /** Not a prop. `error` marks the field invalid: `<TextField error="What is wrong">`. */
  isInvalid?: { 'Use <TextField error="What is wrong">': never };
  /** Not a prop. `error` marks the field invalid: `<TextField error="What is wrong">`. */
  invalid?: { 'Use <TextField error="What is wrong">': never };
  /** Not a prop. Ouro UI uses `required`: `<TextField required>`. */
  isRequired?: { 'Use <TextField required>': never };
  /** Not a prop. Ouro UI uses `disabled`: `<TextField disabled>`. */
  isDisabled?: { 'Use <TextField disabled>': never };
  /** Not a prop. Ouro UI uses `startAdornment`: `<TextField startAdornment={<SearchIcon />}>`. */
  startIcon?: { 'Use <TextField startAdornment={<SearchIcon />}>': never };
  /** Not a prop. Ouro UI uses `startAdornment`: `<TextField startAdornment={<SearchIcon />}>`. */
  leftIcon?: { 'Use <TextField startAdornment={<SearchIcon />}>': never };
  /** Not a prop. Ouro UI uses `endAdornment`: `<TextField endAdornment={<CheckIcon />}>`. */
  endIcon?: { 'Use <TextField endAdornment={<CheckIcon />}>': never };
  /** Not a prop. Ouro UI uses `endAdornment`: `<TextField endAdornment={<CheckIcon />}>`. */
  rightIcon?: { 'Use <TextField endAdornment={<CheckIcon />}>': never };
  /** Not a prop. Ouro UI uses `startAdornment`: `<TextField startAdornment="$">`. */
  prefix?: { 'Use <TextField startAdornment="$">': never };
  /** Not a prop. Ouro UI uses `endAdornment`: `<TextField endAdornment="kg">`. */
  suffix?: { 'Use <TextField endAdornment="kg">': never };
  /** Not a prop. Ouro UI uses `clearable`: `<TextField clearable>`. */
  isClearable?: { 'Use <TextField clearable>': never };
  /** Not a prop. TextField is one line; use `TextArea` for several: `<TextArea label="Notes" autoGrow />`. */
  multiline?: { 'Use <TextArea label="Notes" autoGrow />': never };
}

/** Props for {@link TextField}: its own props and the input attributes it passes through. */
export type TextFieldProps = Omit<FieldControlProps, keyof TextFieldOwnProps | "render"> & TextFieldOwnProps;

/** Field's messages and root name TextField. */
const owner = { name: "TextField", data: "text-field" };
const quietOwner = { ...owner, quiet: true } as const;

const preventFocusMove = (event: MouseEvent) => event.preventDefault();

/** An adornment that is text, and so part of the field's description. */
const isText = (node: ReactNode): node is string | number => typeof node === "string" || typeof node === "number";

/** The value prop as text, to know whether there is something to clear. */
const textOf = (value: unknown): string => String(value ?? "");

/**
 * Icons drawn in the text color at 16px, like the other Ouro icons.
 *
 * @claim "Icons drawn in the text color" registry/ouro/components/ouro/text-field/text-field.tsx verify:fileLine(registry/ouro/components/ouro/text-field/text-field.tsx, /viewBox="0\s0\s16\s16"/)
 * @claim "Icons drawn in the text color" registry/ouro/components/ouro/text-field/text-field.tsx verify:fileLine(registry/ouro/components/ouro/text-field/text-field.tsx, /stroke="currentColor"/)
 */
function Icon({ children }: { children: ReactNode }): JSX.Element {
  return (
    <svg
      data-slot="text-field-icon"
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-ouro-4"
    >
      {children}
    </svg>
  );
}

/**
 * A labeled one-line text input on the Field contract: pass `label`, and `error` from your
 * server action or client check. The `type` sets the phone keyboard and autofill, `password`
 * gets a show/hide button that keeps focus in the input, `clearable` adds a clear button, and
 * `startAdornment`/`endAdornment` put text or icons inside the box. Escape
 * empties a filled `type="search"` field, as Chromium's own search field does.
 *
 * Use `TextArea` instead for several lines, `NumberField` for numbers, `DatePicker` for a date picked from a calendar, `FileField` for files, and `Field` with
 * `FieldControl` when the control is not a text input.
 *
 * Not here, because each has its own component:
 *
 * - Numbers: `NumberField` parses, steps and formats them. A digit code (a PIN, a postcode) stays a TextField with `inputMode="numeric"`, or is an `OtpField`.
 *
 * - A date picked from a calendar: `DatePicker`. `type="date"` here opens the OS picker.
 *
 * - A date and time together: there is no `datetime-local`. Use a `DatePicker` and a `type="time"` TextField side by side, and join the two values on the server.
 *
 * - Files: `FileField`.
 *
 * - Several lines: `TextArea`.
 *
 * `variant="plain"` draws no frame, and `size="lg"` sets 20px text: together they put the
 * field inside a row your app frames, such as a page's main search between two rules.
 *
 * For native-host quiet reading, see the [Resting caret guide](https://ui.ouroboros.bot/docs/resting-caret/).
 *
 * @group Forms
 * @see https://ui.ouroboros.bot/docs/text-field
 *
 * @example
 * <TextField label="Email" type="email" name="email" required error={errors?.email} />
 * <TextField label="Password" type="password" name="password" autoComplete="new-password" />
 * <TextField label="Search recipes" hideLabel type="search" clearable startAdornment={<SearchIcon />} />
 * <TextField label="Price" startAdornment="$" endAdornment="per jar" />
 *
 * @example
 * // A hero search: the row draws the rules, the field has no frame and large text.
 * <form action="/recipes" className="flex items-center gap-3 border-y border-border font-mono">
 *   <SearchIcon aria-hidden="true" className="size-5 shrink-0" />
 *   <TextField label="Search recipes" hideLabel type="search" name="q" placeholder="tomato, beans, lemon" variant="plain" size="lg" className="flex-1" />
 *   <Button type="submit">Search</Button>
 * </form>
 * @claim "` sets 20px text: together they put the" registry/ouro/components/ouro/text-field/text-field.test.tsx verify:testExists(registry/ouro/components/ouro/text-field/text-field.test.tsx::TextField variant and size > sits inside the app's own bordered row: the row draws the one frame)
 * @claim "` sets 20px text: together they put the" registry/ouro/components/ouro/text-field/text-field.test.tsx verify:testExists(registry/ouro/components/ouro/text-field/text-field.test.tsx::TextField variant and size > sets 20px text in a taller box with size lg, at phone and desktop widths)
 * @claim "Not here, because each has its" registry/ouro/components/ouro/text-field/text-field.test.tsx verify:testExists(registry/ouro/components/ouro/text-field/text-field.test.tsx::TextField types > renders a text input and lists the types for any other type)
 * @claim "A date and time together: there" registry/ouro/components/ouro/text-field/text-field.test.tsx verify:fileLine(registry/ouro/components/ouro/text-field/text-field.test.tsx, /\["datetime-local",\s"has\sno\sdate-and-time\sfield/)
 */
export function TextField(props: TextFieldProps): JSX.Element {
  const {
    label,
    hideLabel,
    description,
    error,
    required,
    disabled,
    name,
    type: typeProp = "text",
    variant: variantProp = "outline",
    size: sizeProp = "md",
    startAdornment,
    endAdornment,
    clearable,
    clearLabel = "Clear",
    showPasswordLabel = "Show password",
    className,
    ref,
    value,
    defaultValue,
    onChange,
    readOnly,
    inputMode,
    "aria-describedby": describedByProp,
    // Guard props (hint types), dropped here so they never reach the DOM.
    errorMessage,
    helperText,
    isInvalid,
    invalid,
    isRequired,
    isDisabled,
    startIcon,
    leftIcon,
    endIcon,
    rightIcon,
    prefix,
    suffix,
    isClearable,
    multiline,
    onKeyDown,
    ...rest
  } = props;
  // A type that is not one of TextField's (a type error) warns and renders the default.
  const type: TextFieldType = textFieldTypes.includes(typeProp as TextFieldType) ? (typeProp as TextFieldType) : "text";
  const variant = Object.hasOwn(groupVariants, variantProp) ? (variantProp as keyof typeof groupVariants) : "outline";
  const size = Object.hasOwn(groupSizes, sizeProp) ? (sizeProp as keyof typeof groupSizes) : "md";
  const defaults = typeDefaults[type];
  const id = useId();
  const startId = `${id}-start`;
  const endId = `${id}-end`;
  const inputRef = useRef<HTMLInputElement | null>(null);
  // Only a constraint can make the browser report a message, and only a message needs the empty error slot.
  const constrained =
    required === true ||
    type === "email" ||
    type === "url" ||
    ["pattern", "minLength", "maxLength", "min", "max", "step"].some((name) => name in rest);

  useDevWarnings(
    "TextField",
    process.env.NODE_ENV !== "production"
      ? () => [
          type !== typeProp && typeWarning(String(typeProp), label),
          variant !== variantProp && controlVariantWarning("TextField", String(variantProp)),
          size !== sizeProp && controlSizeWarning("TextField", sizeProp, '"sm", "md" or "lg"'),
          ...contractWarnings("TextField", { errorMessage, helperText, isInvalid, invalid, isRequired, isDisabled }),
          startIcon !== undefined && ["startIcon is not a prop", "<TextField startAdornment={<SearchIcon />}>"],
          leftIcon !== undefined && ["leftIcon is not a prop", "<TextField startAdornment={<SearchIcon />}>"],
          endIcon !== undefined && ["endIcon is not a prop", "<TextField endAdornment={<CheckIcon />}>"],
          rightIcon !== undefined && ["rightIcon is not a prop", "<TextField endAdornment={<CheckIcon />}>"],
          prefix !== undefined && ["prefix is not a prop", `<TextField startAdornment="${String(prefix)}">`],
          suffix !== undefined && ["suffix is not a prop", `<TextField endAdornment="${String(suffix)}">`],
          isClearable !== undefined && ["isClearable is not a prop", "<TextField clearable>"],
          multiline !== undefined && ["multiline is not a prop; TextField is one line", '<TextArea label="Notes" autoGrow />'],
        ]
      : /* istanbul ignore next @preserve -- production only */ undefined,
  );

  // Whether there is text to clear: the value when controlled, else what the user typed.
  const [typed, setTyped] = useState(() => textOf(defaultValue) !== "");
  const filled = value === undefined ? typed : textOf(value) !== "";
  const handleChange: NonNullable<FieldControlProps["onChange"]> = (event) => {
    setTyped(event.currentTarget.value !== "");
    onChange?.(event);
  };
  // Escape empties a search field in every browser: Chromium does it natively, WebKit and Firefox do not.
  const handleKeyDown: NonNullable<FieldControlProps["onKeyDown"]> = (event) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.key !== "Escape" || type !== "search" || event.nativeEvent.isComposing || event.currentTarget.value === "") return;
    event.preventDefault();
    clear();
  };
  // A form reset puts back the default value after the reset event, so read it a task later.
  useEffect(() => {
    const form = inputRef.current!.form;
    if (!clearable || !form) return;
    const onReset = () => setTimeout(() => setTyped(inputRef.current?.value !== ""));
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, [clearable]);

  const clear = () => {
    const input = inputRef.current!;
    // Set the value the way typing does, so React's onChange and Base UI's onValueChange fire
    // for a controlled field and an uncontrolled one alike.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
  };

  // Showing the password changes the input's type, which resets the cursor in some browsers:
  // remember the selection while the input has focus, and put it back after the change.
  const [revealed, setRevealed] = useState(false);
  const selection = useRef<[number | null, number | null] | null>(null);
  const toggle = () => {
    const input = inputRef.current!;
    if (input.ownerDocument.activeElement === input) selection.current = [input.selectionStart, input.selectionEnd];
    setRevealed((shown) => !shown);
  };
  // A password submitted while it shows would reach password managers as text, so hide it
  // when the form submits (before the app's own submit handler runs).
  const password = type === "password";
  useEffect(() => {
    const form = inputRef.current!.form;
    if (!password || !form) return;
    const onSubmit = () => flushSync(() => setRevealed(false));
    form.addEventListener("submit", onSubmit);
    return () => form.removeEventListener("submit", onSubmit);
  }, [password]);
  useLayoutEffect(() => {
    const saved = selection.current;
    if (!saved) return;
    selection.current = null;
    const input = inputRef.current!;
    // Chrome rebuilds the input's editor on the next layout after a type change, which moves
    // the cursor to the start: lay out first, then set the selection.
    void input.offsetWidth;
    input.setSelectionRange(saved[0], saved[1]);
  }, [revealed]);

  // Pressing the box outside the input (its padding, a text adornment) focuses the input, as
  // pressing a plain input's padding does. Buttons and links inside keep their own focus.
  const focusInput = (event: MouseEvent<HTMLDivElement>) => {
    // Only controls inside the box count: a dialog around the field has a tabindex too.
    if (event.currentTarget.contains((event.target as HTMLElement).closest("button, a, input, select, textarea, [tabindex]"))) return;
    event.preventDefault();
    inputRef.current!.focus();
  };

  const setRef = useMergedRef(ref, inputRef);

  const hasStart = (startAdornment ?? false) !== false;
  const hasEnd = (endAdornment ?? false) !== false;
  const describedBy =
    [isText(startAdornment) && startId, isText(endAdornment) && endId, describedByProp].filter(Boolean).join(" ") || undefined;
  const showClear = clearable && filled && !disabled && !readOnly;

  return (
    <FieldOwnerContext.Provider value={constrained ? owner : quietOwner}>
      <Field
        label={label}
        hideLabel={hideLabel}
        description={description}
        error={error}
        required={required}
        disabled={disabled}
        name={name}
        className={className}
      >
        <div
          data-slot="text-field-group"
          data-ouro-input-group=""
          data-variant={variant}
          data-size={size}
          className={cn(groupBaseClass, groupVariants[variant], groupSizes[size])}
          onMouseDown={focusInput}
        >
          {hasStart && (
            <span data-slot="text-field-adornment" id={startId} data-ouro-adornment="start" className={adornmentClass}>
              {startAdornment}
            </span>
          )}
          <FieldControl
            data-slot="input"
            {...defaults}
            {...rest}
            ref={setRef}
            value={value}
            defaultValue={defaultValue}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            readOnly={readOnly}
            type={password && revealed ? "text" : type}
            inputMode={inputMode ?? (typeProp === "number" ? "decimal" : defaults.inputMode)}
            aria-describedby={describedBy}
            render={(controlProps) => (
              <input data-slot="input" {...controlProps} data-ouro-control="text-field" data-ouro-part="input" className={cn(inputClass, clearable && type === "search" && nativeClearClass)} />
            )}
          />
          {/* The buttons are named by visually hidden text, not `aria-label`: an aria-label is
              label text, so a label lookup for the field ("Password") would also find a button
              whose label contains it ("Show password"). */}
          {(showClear || password) && (
            <span data-slot="text-field-actions" className={cn(endSlotClass, variant === "plain" && "last:me-0")}>
              {showClear && (
                <Button
                  variant="plain"
                  tone="secondary"
                  size="sm"
                  data-ouro-clear=""
                  data-ouro-control="text-field"
                  data-ouro-part="clear"
                  className="aspect-square px-0"
                  onMouseDown={preventFocusMove}
                  onClick={clear}
                >
                  <Icon>
                    <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
                  </Icon>
                  <span data-slot="text-field-clear-label" className="sr-only">{clearLabel}</span>
                </Button>
              )}
              {password && (
                <Button
                  variant="plain"
                  tone="secondary"
                  size="sm"
                  data-ouro-show-password=""
                  data-ouro-control="text-field"
                  data-ouro-part="show-password"
                  aria-pressed={revealed}
                  disabled={disabled}
                  className="aspect-square px-0"
                  onMouseDown={preventFocusMove}
                  onClick={toggle}
                >
                  <Icon>
                    <path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z" />
                    <circle cx="8" cy="8" r="2" />
                    {revealed && <path d="M2.5 2.5l11 11" />}
                  </Icon>
                  <span data-slot="text-field-reveal-label" className="sr-only">{showPasswordLabel}</span>
                </Button>
              )}
            </span>
          )}
          {hasEnd && (
            <span data-slot="text-field-adornment" id={endId} data-ouro-adornment="end" className={adornmentClass}>
              {endAdornment}
            </span>
          )}
        </div>
      </Field>
    </FieldOwnerContext.Provider>
  );
}
