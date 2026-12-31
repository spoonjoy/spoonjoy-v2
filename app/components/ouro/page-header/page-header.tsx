"use client";

import type { HTMLAttributes, JSX, ReactNode, Ref } from "react";
import { useAppearanceClassNameCheck } from "~/lib/ouro/class-name-check";
import { cn } from "~/lib/ouro/cn";
import { useDevWarnings } from "~/lib/ouro/use-dev-messages";
import { Heading } from "~/components/ouro/text/heading";

/** The props PageHeader adds to the `<div>` attributes it passes through. */
export interface PageHeaderOwnProps {
  /** The page's title, its `<h1>` (or `<h2>` with `level={2}`). */
  title: ReactNode;
  /** A short line above the title that says what kind of page this is or where it sits: "Settings", "Project". */
  eyebrow?: ReactNode;
  /** A short sentence under the title. */
  description?: ReactNode;
  /** The page's actions, such as Edit and Share buttons: level with the title where they fit, on a row of their own below when they need more room. */
  actions?: ReactNode;
  /**
   * A trail above everything else, such as a `Breadcrumb`.
   *
   * @claim "A trail above everything else, such" registry/ouro/components/ouro/page-header/page-header.test.tsx verify:testExists(registry/ouro/components/ouro/page-header/page-header.test.tsx::PageHeader > puts the trail and the image above the title, the image at full width)
   */
  breadcrumb?: ReactNode;
  /**
   * An image or illustration above the title, at the header's full width with rounded corners.
   * Give an `<img>` its `alt`, or `alt=""` when the title already says what it shows.
   */
  media?: ReactNode;
  /** More under the description, such as badges or a byline. */
  children?: ReactNode;
  /**
   * The title's heading level. `1` for the page title; `2` when the header heads a section
   * inside a page that already has its `<h1>`. @default 1
   */
  level?: 1 | 2 | (number & { 'Use 1 for the page title or 2 for a section': never }) | undefined;
  /** How large the title is: `md` for an app page, `lg` for a landing or profile page. @default "md" */
  size?: "md" | "lg" | (string & { 'Use "md" or "lg"': never }) | undefined;
  /** A line under the header, between it and the page's content. */
  divider?: boolean | undefined;
  /** Layout only: margins, width (`mb-8`, `max-w-5xl`). Appearance classes warn in development. */
  className?: string | undefined;
  ref?: Ref<HTMLDivElement> | undefined;

  /** Not a prop. The text under the title is `description`: `<PageHeader title="…" description="…" />`. */
  subtitle?: { 'Use <PageHeader description="..." />': never };
  /** Not a prop. The text above the title is `eyebrow`: `<PageHeader eyebrow="Settings" title="…" />`. */
  overline?: { 'Use <PageHeader eyebrow="Settings" />': never };
  /** Not a prop. The buttons are `actions`: `<PageHeader actions={<Button>Edit</Button>} />`. */
  action?: { 'Use actions={<Button>Edit</Button>}': never };
  /** Not a prop. The image is `media`: `<PageHeader media={<img src={src} alt="" />} />`. */
  image?: { 'Use media={<img src={src} alt="" />}': never };
  /** Not a prop. The title is `title`: `<PageHeader title="Billing" />`. */
  heading?: { 'Use <PageHeader title="Billing" />': never };
}

/** Props for {@link PageHeader}: its own props and the `<div>` attributes it passes through. */
export type PageHeaderProps = Omit<HTMLAttributes<HTMLDivElement>, keyof PageHeaderOwnProps> & PageHeaderOwnProps;

// A plain button has no edge of its own, so its icon or label, not its box, starts in line with the text above. The plain
// buttons that lead the actions each pull back by their own inset, and give it back when another follows, so whichever one
// starts a line is in step and the spaces between them stay. `menu` is ColorSchemeToggle's one-button form. An open menu
// puts empty spans (focus guards and an owner) beside its trigger, so those don't count.
const plainStartClass =
  "[&>[data-ouro=button][data-variant=plain]]:[--ouro-lead:var(--ouro-button-px)] " +
  "[&>[data-ouro=button][data-variant=plain]:is([aria-label],[aria-labelledby]):has(>[data-ouro-label]>svg:only-child)]:[--ouro-lead:calc((var(--ouro-button-h)-1.25em)/2)] " +
  "[&>[data-variant=menu]]:[--ouro-lead:calc((var(--ouro-size-11)-var(--ouro-size-5))/2)] " +
  "[&>:is([data-ouro=button][data-variant=plain],[data-variant=menu]):not(:not([data-ouro=button][data-variant=plain],[data-variant=menu],span:empty)~*)]:-ms-(--ouro-lead) " +
  "[&>:is([data-ouro=button][data-variant=plain],[data-variant=menu]):has(~:is([data-ouro=button][data-variant=plain],[data-variant=menu]):not(:not([data-ouro=button][data-variant=plain],[data-variant=menu],span:empty)~*))]:me-(--ouro-lead)";

// An invisible letter in the title's type, taking no width: the actions centre on it and its baseline meets the title's,
// so they are level with the title's first line at every size.
const titleLineClass =
  "before:invisible before:-me-2 before:w-0 before:font-[family-name:var(--font-heading,inherit)] before:font-semibold before:content-['i']";
const titleLineSizes = {
  xl: "before:text-2xl",
  "2xl": "before:text-3xl",
  display: "before:text-[2.5rem] before:leading-[1.35] sm:before:text-6xl",
};

/**
 * The top of a page: its title with an optional line above it (`eyebrow`), a description
 * under it, the page's actions beside it, and a trail and an image above. The actions move
 * below the heading when they need more room or would split a title word. The title is the page's
 * `<h1>`, in the theme's heading font; with `level={2}` the header heads a section instead.
 *
 * Use `Heading` instead for a plain title with nothing around it, and `Card` for a block of
 * content with its own title inside a page.
 *
 * @group Layout
 * @see https://ui.ouroboros.bot/docs/page-header
 *
 * @example
 * <PageHeader
 *   eyebrow="Settings"
 *   title="Billing"
 *   description="Your plan, invoices and payment method."
 *   actions={<Button>Change plan</Button>}
 * />
 * @claim "The actions move below the heading" registry/ouro/components/ouro/page-header/page-header.test.tsx verify:testExists(registry/ouro/components/ouro/page-header/page-header.test.tsx::PageHeader > moves actions below the heading before a title word splits in a narrow pane on a wide screen)
 */
export function PageHeader(props: PageHeaderProps): JSX.Element {
  const {
    title,
    eyebrow,
    description,
    actions,
    breadcrumb,
    media,
    children,
    level: levelProp = 1,
    size: sizeProp = "md",
    divider,
    className,
    // Guard props (hint types), dropped here so they never reach the DOM.
    subtitle,
    overline,
    action,
    image,
    heading,
    ...rest
  } = props;
  const level = levelProp === 2 ? 2 : 1;
  const size = sizeProp === "lg" ? "lg" : "md";
  const titleSize = size === "lg" ? "display" : level === 1 ? "2xl" : "xl";
  useAppearanceClassNameCheck(
    "PageHeader",
    className,
    process.env.NODE_ENV !== "production"
      ? (token: string) => `remove "${token}"; PageHeader sets its own look from the theme`
      : /* istanbul ignore next @preserve -- production only */ "",
  );
  useDevWarnings(
    "PageHeader",
    process.env.NODE_ENV !== "production"
      ? () => [
          level !== levelProp && [`level={${String(levelProp)}} is not a level; use 1 or 2`, "<PageHeader level={2} />"],
          size !== sizeProp && [`size="${String(sizeProp)}" is not a size; use "md" or "lg"`, '<PageHeader size="lg" />'],
          subtitle !== undefined && ["subtitle is not a prop", `<PageHeader description="${typeof subtitle === "string" ? subtitle : "..."}" />`],
          overline !== undefined && ["overline is not a prop", `<PageHeader eyebrow="${typeof overline === "string" ? overline : "..."}" />`],
          action !== undefined && ["action is not a prop", "<PageHeader actions={<Button>Edit</Button>} />"],
          image !== undefined && ["image is not a prop", '<PageHeader media={<img src={src} alt="" />} />'],
          heading !== undefined && ["heading is not a prop", `<PageHeader title="${typeof heading === "string" ? heading : "..."}" />`],
        ]
      : /* istanbul ignore next @preserve -- production only */ undefined,
  );
  return (
    <div
      data-slot="page-header"
      {...rest}
      data-ouro="page-header"
      data-size={size}
      className={cn("grid min-w-0 gap-4", divider && "border-0 border-b border-solid border-border pb-6", className)}
    >
      {breadcrumb != null ? (
        <div data-slot="page-header-breadcrumb" className="min-w-0">
          {breadcrumb}
        </div>
      ) : null}
      {media != null ? (
        <div data-slot="page-header-media" className="min-w-0 overflow-hidden rounded-ouro-lg bg-muted [&>img]:block [&>img]:h-full [&>img]:w-full [&>img]:object-cover">
          {media}
        </div>
      ) : null}
      <div data-slot="page-header-content" className="grid min-w-0 gap-2">
        {eyebrow != null ? (
          <p data-slot="page-header-eyebrow" className={"m-0 text-sm leading-5 font-medium text-muted-foreground"}>
            {eyebrow}
          </p>
        ) : null}
        <div data-slot="page-header-row" className="flex min-w-0 flex-wrap items-baseline gap-4">
          {/* The actions wrap when they would split the heading's longest word or leave it a sliver; a word wider than the pane still breaks. */}
          <div data-slot="page-header-heading" className="flex min-w-[min(50%,11rem)] flex-[1_1_min-content] flex-col gap-2">
            <Heading data-slot="page-header-title" level={level} size={titleSize} className="min-w-0 break-words">
              {title}
            </Heading>
            {description != null ? (
              <div data-slot="page-header-description" className={"text-base leading-7 text-muted-foreground"}>
                {description}
              </div>
            ) : null}
            {children != null ? <div data-slot="page-header-extra" className="min-w-0 pt-1">{children}</div> : null}
          </div>
          {actions != null ? (
            <div data-slot="page-header-actions" className={`flex max-w-full flex-none flex-wrap items-center gap-2 ${titleLineClass} ${titleLineSizes[titleSize]} ${plainStartClass}`}>
              {actions}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
