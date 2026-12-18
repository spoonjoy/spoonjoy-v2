"use client";

import { useState, type ButtonHTMLAttributes, type JSX, type KeyboardEvent, type MouseEvent, type PointerEvent, type Ref } from "react";

export type NativeButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "ref"> & {
  ref?: Ref<HTMLButtonElement> | undefined;
  /** Keeps a disabled button focusable: it sets `aria-disabled` instead of the `disabled` attribute. */
  focusableWhenDisabled?: boolean | undefined;
};

/**
 * A native `<button>` with the disabled handling Ouro's controls share: it
 * defaults to `type="button"`, marks a disabled button with `data-disabled`,
 * and, with `focusableWhenDisabled`, keeps it focusable with `aria-disabled`
 * while its click, press and key handlers stay silent.
 *
 * Internal: Ouro UI components use it; apps don't need to.
 *
 * @example
 * <NativeButton disabled focusableWhenDisabled onClick={save}>Save</NativeButton>
 */
export function NativeButton({ disabled = false, focusableWhenDisabled = false, type = "button", onClick, onMouseDown, onKeyDown, onKeyUp, onPointerDown, ref, ...rest }: NativeButtonProps): JSX.Element {
  const keep = disabled && focusableWhenDisabled;
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      disabled={disabled && !focusableWhenDisabled}
      aria-disabled={keep ? true : rest["aria-disabled"]}
      data-disabled={disabled ? "" : rest["data-disabled" as keyof typeof rest]}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        if (disabled) event.preventDefault();
        else onClick?.(event);
      }}
      onMouseDown={(event: MouseEvent<HTMLButtonElement>) => {
        if (!disabled) onMouseDown?.(event);
      }}
      onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
        if (disabled) event.preventDefault();
        else onPointerDown?.(event);
      }}
      onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
        if (!disabled) onKeyDown?.(event);
        else if (keep && event.key !== "Tab") event.preventDefault();
      }}
      onKeyUp={(event: KeyboardEvent<HTMLButtonElement>) => {
        if (!disabled) onKeyUp?.(event);
      }}
    />
  );
}

export type NativeToggleProps = Omit<NativeButtonProps, "aria-pressed"> & {
  /** Whether the toggle is on, when it is controlled. */
  pressed?: boolean | undefined;
  /** Whether the toggle starts on, when it keeps its own state. */
  defaultPressed?: boolean | undefined;
  /** Called with the new state when a click flips it. */
  onPressedChange?: ((pressed: boolean) => void) | undefined;
};

/**
 * A {@link NativeButton} that flips between on and off: it reports its state
 * with `aria-pressed` and `data-pressed`, and a click flips it unless the
 * button is disabled.
 *
 * Internal: Ouro UI components use it; apps don't need to.
 *
 * @example
 * <NativeToggle defaultPressed onPressedChange={setBold}>Bold</NativeToggle>
 */
export function NativeToggle({ pressed, defaultPressed = false, onPressedChange, onClick, ...rest }: NativeToggleProps): JSX.Element {
  const [inner, setInner] = useState(defaultPressed);
  const on = pressed ?? inner;
  return (
    <NativeButton
      {...rest}
      aria-pressed={on}
      data-pressed={on ? "" : undefined}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        if (pressed === undefined) setInner(!on);
        onPressedChange?.(!on);
      }}
    />
  );
}
