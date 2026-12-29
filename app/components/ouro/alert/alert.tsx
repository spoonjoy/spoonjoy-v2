"use client";

import type { ComponentType, HTMLAttributes, JSX, ReactNode, Ref, SVGProps } from "react";
import { Button } from "~/components/ouro/button/button";
import { fontFor, toneFor } from "~/lib/ouro/appearance-hints";
import { useAppearanceClassNameCheck } from "~/lib/ouro/class-name-check";
import { cn } from "~/lib/ouro/cn";
import { useFocusHandoff } from "~/lib/ouro/focus-handoff";
import { useMergedRef } from "~/lib/ouro/refs";
import { StatusRow } from "~/lib/ouro/status-row";
import { toneWarning, type ToneName } from "~/lib/ouro/tones";
import { useDevWarnings } from "~/lib/ouro/use-dev-messages";

/** An icon component, such as one from `lucide-react` or `@heroicons/react`. */
export type AlertIcon = ComponentType<SVGProps<SVGSVGElement>>;

/** The props Alert adds to the `<div>` attributes it passes through. */
export interface AlertOwnProps {
  /**
   * What happened, in a few words: "Recipe saved", "Not saved: you're offline". Required, so every
   * alert says what it is about.
   * @claim "Required, so every alert says what" registry/ouro/components/ouro/alert/alert.test-d.ts verify:fileLine(registry/ouro/components/ouro/alert/alert.test-d.ts, /title is required/)
   */
  title: ReactNode;
  /** More detail, or what to do next, under the title. */
  description?: ReactNode;
  /**
   * Color role from the theme, which also sets how urgently screen readers hear it:
   * `destructive` and `warning` are `role="alert"` (spoken at once), the others
   * `role="status"` (spoken politely). `primary` is for information, `secondary` for a
   * neutral note. shadcn's `variant="destructive"` is `tone="destructive"`.
   * @default "secondary"
   */
  tone?:
    | "primary"
    | "secondary"
    | "destructive"
    | "success"
    | "warning"
    | (string & { 'danger and error are "destructive"; info is "primary"; neutral is "secondary"': never })
    | undefined;
  /**
   * A control, usually a small Button: `action={<Button size="sm">Retry</Button>}`. It sits at the end of the
   * same row as the text where they fit, and under the text where they don't.
   * @claim "It sits at the end of the" registry/ouro/components/ouro/alert/alert.test.tsx verify:testExists(registry/ouro/components/ouro/alert/alert.test.tsx::Alert > puts an action at the end of the text's row where they fit, as one compact band, and under the text where they don't)
   */
  action?: ReactNode;
  /**
   * Shows a close button that calls this. Remove the alert from your state in it. When
   * the alert goes, keyboard focus moves to the next control after it, or to the one
   * before it when nothing follows, so it is not lost to the page.
   */
  onDismiss?: (() => void) | undefined;
  /** The close button's accessible name, for other languages. @default "Dismiss" */
  dismissLabel?: string | undefined;
  /**
   * The icon at the start, as a component: `icon={WifiOffIcon}`. Destructive, success and warning have their own
   * by default, and primary and secondary a small tone dot. Pass `null` to show none.
   * @claim "Destructive, success and warning have" registry/ouro/components/ouro/alert/alert.test.tsx verify:testExists(registry/ouro/components/ouro/alert/alert.test.tsx::Alert > gives every tone a distinct look)
   * @claim "primary and secondary a small tone dot" registry/ouro/components/ouro/alert/alert.test.tsx verify:testExists(registry/ouro/components/ouro/alert/alert.test.tsx::Alert > renders the title and description in a status region by default)
   * @claim "Pass `null` to show none" registry/ouro/components/ouro/alert/alert.test.tsx verify:testExists(registry/ouro/components/ouro/alert/alert.test.tsx::Alert > takes an icon component, or none)
   */
  icon?: AlertIcon | null | undefined;
  /** Layout only: margins, width, grid placement (`mt-4`). Appearance classes warn in development; use `tone`. */
  className?: string | undefined;
  ref?: Ref<HTMLDivElement> | undefined;

  /** Not a prop. Ouro UI uses `tone`: `<Alert tone="destructive">`. */
  variant?: { 'Use <Alert tone="destructive">': never };
  /** Not a prop. Ouro UI uses `tone`: `<Alert tone="destructive">`. */
  severity?: { 'Use <Alert tone="destructive">': never };
  /** Not a prop. Ouro UI uses `tone`: `<Alert tone="primary">`. */
  status?: { 'Use <Alert tone="primary">': never };
  /** Not a prop. Ouro UI uses `onDismiss`: `<Alert onDismiss={() => setOpen(false)}>`. */
  onClose?: { 'Use <Alert onDismiss={() => setOpen(false)}>': never };
  /** Not a prop. Alert takes `title` and `description`: `<Alert title="…" description="…">`. */
  children?: { 'Use <Alert title="..." description="...">': never };
}

/** Props for {@link Alert}: its own props and the `<div>` attributes it passes through. */
export type AlertProps = Omit<HTMLAttributes<HTMLDivElement>, keyof AlertOwnProps | "role"> & AlertOwnProps;

const tones: Record<ToneName, string> = {
  primary: "bg-primary/10",
  secondary: "bg-foreground/[0.04] ring-1 ring-inset ring-border/60",
  destructive: "bg-destructive/10",
  success: "bg-success/10",
  warning: "bg-warning/10",
};

/** Tones a reader must hear at once. */
const urgent = new Set<ToneName>(["destructive", "warning"]);

function Glyph({ children, ...props }: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...props}>
      {children}
    </svg>
  );
}

function SuccessIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <Glyph {...props}>
      <circle cx="10" cy="10" r="7.5" />
      <path d="m6.75 10.25 2.25 2.25 4.25-4.75" />
    </Glyph>
  );
}

function WarningIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <Glyph {...props}>
      <path d="M8.7 3.3a1.5 1.5 0 0 1 2.6 0l6 10.5a1.5 1.5 0 0 1-1.3 2.2H4a1.5 1.5 0 0 1-1.3-2.2z" />
      <path d="M10 8v3.5M10 13.75v.01" />
    </Glyph>
  );
}

function ErrorIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <Glyph {...props}>
      <circle cx="10" cy="10" r="7.5" />
      <path d="m7.5 7.5 5 5m0-5-5 5" />
    </Glyph>
  );
}

/** The tone icons. Primary and secondary, the information tones, show a small tone dot instead, so a note stays calm. */
const icons: Partial<Record<ToneName, AlertIcon>> = {
  destructive: ErrorIcon,
  success: SuccessIcon,
  warning: WarningIcon,
};

function CloseIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <Glyph {...props}>
      <path d="m5.5 5.5 9 9m0-9-9 9" />
    </Glyph>
  );
}

function alertHint(token: string): string {
  if (/^text-(xs|sm|base|lg|xl|\dxl)$/.test(token)) return `remove "${token}"; Alert sets its own size`;
  if (token.startsWith("font-")) return fontFor("Alert", token);
  return `tone="${toneFor(token)}"`;
}

/** The tone another library's severity or status names. Development only. */
function toneFromSeverity(value: unknown): ToneName {
  const name = String(value);
  if (/error|danger/.test(name)) return "destructive";
  if (/warn/.test(name)) return "warning";
  if (/success/.test(name)) return "success";
  return "primary";
}

/**
 * An inline message in the page: something saved, something failed, something to know
 * before going on. It has a title, an optional description and action, and a close
 * button when you pass `onDismiss`. Destructive and warning alerts are spoken at once
 * (`role="alert"`); the others politely (`role="status"`). A long word in the title or
 * description, such as an address in an error, wraps inside the alert however narrow it is.
 *
 * In and around forms, use Alert for a message that belongs to neither a field nor the form
 * as a whole: a reorder or a deletion the server refused, an imported step the parser rejected. Render it where the action was taken, with `action` for the way out.
 *
 * Use `Toast` instead for a brief message that disappears by itself, `ConfirmDialog` to
 * ask before a destructive action, and `Field`'s `error` for a message about one field.
 * Use `Form`'s `errors` instead for what a submit returned: a field's name as the key puts
 * the message under that field, and the `form` key shows it at the top of the form.
 *
 * @group Display
 * @see https://ui.ouroboros.bot/docs/alert
 * @claim "A long word in the title or" registry/ouro/components/ouro/alert/alert.test.tsx verify:testExists(registry/ouro/components/ouro/alert/alert.test.tsx::Alert > wraps a long word in its title and description inside its box, as an address in an error is)
 *
 * @example
 * <Alert tone="success" title="Recipe saved" />
 * <Alert
 *   tone="destructive"
 *   title="Not saved: you're offline"
 *   description="Check your connection and try again."
 *   action={<Button size="sm" onClick={retry}>Try again</Button>}
 *   onDismiss={() => setError(null)}
 * />
 */
export function Alert(props: AlertProps): JSX.Element {
  const {
    title,
    description,
    tone: toneProp = "secondary",
    action,
    onDismiss,
    dismissLabel = "Dismiss",
    icon,
    className,
    // Guard props (hint types), dropped here so they never reach the DOM.
    variant,
    severity,
    status,
    onClose,
    children,
    ref,
    ...rest
  } = props;
  // When the alert leaves while it holds focus (its dismiss button, or an action that removes it),
  // focus goes to what now stands where it stood: the next control, or the last one before it.
  const merged = useMergedRef(ref, useFocusHandoff<HTMLDivElement>());
  // A tone that is not one of Ouro UI's (a type error) warns and renders the default.
  const tone = Object.hasOwn(tones, toneProp) ? (toneProp as ToneName) : "secondary";
  useAppearanceClassNameCheck(
    "Alert",
    className,
    process.env.NODE_ENV !== "production" ? alertHint : /* istanbul ignore next @preserve -- production only */ "",
  );
  useDevWarnings(
    "Alert",
    process.env.NODE_ENV !== "production"
      ? () => [
          tone !== toneProp &&
            (/^(info|error)$/.test(String(toneProp))
              ? [`tone="${toneProp}" is not a tone; use "primary", "secondary", "destructive", "success", "warning"`, `<Alert tone="${toneFromSeverity(toneProp)}">`]
              : toneWarning("Alert", String(toneProp), Object.keys(tones))),
          variant !== undefined && [`variant="${String(variant)}" is not a prop`, `<Alert tone="${String(variant) === "destructive" ? "destructive" : "secondary"}">`],
          severity !== undefined && ["severity is not a prop", `<Alert tone="${toneFromSeverity(severity)}">`],
          status !== undefined && ["status is not a prop", `<Alert tone="${toneFromSeverity(status)}">`],
          onClose !== undefined && ["onClose is not a prop", "<Alert onDismiss={() => setOpen(false)}>"],
          children !== undefined && ["Alert takes no children", '<Alert title="…" description="…">'],
        ]
      : /* istanbul ignore next @preserve -- production only */ undefined,
  );
  const compact = description !== undefined && action !== undefined;
  return (
    <div
      data-slot="alert"
      {...rest}
      ref={merged}
      role={urgent.has(tone) ? "alert" : "status"}
      data-ouro="alert"
      data-tone={tone}
      className={cn(
        "box-border flex w-full items-start gap-3 rounded-ouro-lg border-0 text-foreground forced-colors:outline forced-colors:outline-1 forced-colors:-outline-offset-1 forced-colors:outline-[CanvasText] ouro-arrive",
        compact ? "px-4 py-3 sm:items-center sm:py-2" : "p-4",
        tones[tone],
        className,
      )}
    >
      <StatusRow
        slot="alert"
        tone={tone}
        icon={icon === undefined ? icons[tone] : icon}
        title={title}
        description={description}
        action={action}
      />
      {onDismiss && (
        <Button
          variant="plain"
          tone="secondary"
          size="sm"
          aria-label={dismissLabel}
          data-ouro-control="alert"
          data-ouro-part="dismiss"
          onClick={() => onDismiss()}
          className="-my-1.5 -me-2 w-(--ouro-button-h) px-0"
        >
          <CloseIcon data-slot="alert-close-icon" aria-hidden="true" className="size-ouro-4" />
        </Button>
      )}
    </div>
  );
}
