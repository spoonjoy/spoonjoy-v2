export { thumbClass, trackClass };

// Class strings for Switch, apart from the component so its file exports only components
// (React Fast Refresh). Class strings are literal so the app's Tailwind finds them when it
// compiles.

/**
 * The track: 40x24 on touch screens, beside a 24px label line, stepping down to 36x20 beside
 * a 20px line from the `sm` breakpoint with a fine pointer, so a landscape phone keeps the
 * phone size. Off, it is the muted surface inside a 1px `muted-foreground` hairline, which keeps
 * 3:1 against the page (WCAG 1.4.11); with more contrast the hairline is 2px. On, it fills with
 * the primary color, so on and off differ by fill, not only by hue. Its hit area is 44px on
 * touch screens.
 * `--ouro-switch-thumb` is the thumb's size at each density.
 *
 * @internal
 * @claim "Off, it is the muted surface" registry/ouro/components/ouro/switch/switch.test.tsx verify:testExists(registry/ouro/components/ouro/switch/switch.test.tsx::Switch look and motion > tells on from off without hue, with a 1px off hairline at 3:1 against the page, in light and dark)
 * @claim "with more contrast the hairline is" registry/ouro/components/ouro/switch/switch.test.tsx verify:testExists(registry/ouro/components/ouro/switch/switch.test.tsx::Switch look and motion > draws the off hairline 1px, and 2px with more contrast, with the thumb in the same place)
 * @claim "Its hit area is 44px on" registry/ouro/components/ouro/switch/switch.touch.test.tsx verify:testExists(registry/ouro/components/ouro/switch/switch.touch.test.tsx::gives the switch a 44px hit area, though it is 24px tall)
 * @claim "The track: 40x24 on touch screens" registry/ouro/components/ouro/switch/switch.touch.test.tsx verify:testExists(registry/ouro/components/ouro/switch/switch.touch.test.tsx::keeps the phone size and 16px label on a landscape phone, past the sm breakpoint)
 * @claim "which keeps 3:1 against the page" https://www.w3.org/TR/WCAG22/#non-text-contrast verify:urlOk(https://www.w3.org/TR/WCAG22/#non-text-contrast)
 * @claim "`--ouro-switch-thumb` is the thumb's size at" registry/ouro/components/ouro/switch/switch-styles.ts verify:fileLine(registry/ouro/components/ouro/switch/switch-styles.ts, /\[--ouro-switch-thumb:var\(--ouro-size-5\)\]\ssm:pointer-fine:\[--ouro-switch-thumb:var\(--ouro-size-4\)\]/)
 */
const trackClass =
  "group relative m-0 box-border inline-flex h-ouro-6 w-ouro-10 shrink-0 items-center p-px sm:pointer-fine:h-ouro-5 sm:pointer-fine:w-ouro-9 " +
  "[--ouro-switch-thumb:var(--ouro-size-5)] sm:pointer-fine:[--ouro-switch-thumb:var(--ouro-size-4)] " +
  "[--corner-shape:round] [corner-shape:round] rounded-full border border-solid border-muted-foreground bg-muted data-checked:border-primary data-checked:bg-primary " +
  // WebKit can retain the dark muted fill under forced colors, so set both system pairs explicitly.
  "forced-colors:border-[CanvasText] forced-colors:bg-[Canvas] forced-colors:data-checked:border-[Highlight] forced-colors:data-checked:bg-[Highlight] " +
  // More contrast trades the padding for a 2px hairline, so the thumb keeps its place.
  "contrast-more:border-2 contrast-more:p-0 " +
  "cursor-default select-none touch-manipulation [-webkit-tap-highlight-color:transparent] " +
  "outline-ring outline-offset-2 focus-visible:outline-2 focus-visible:outline-solid " +
  "aria-invalid:ring-2 aria-invalid:ring-destructive " +
  "data-disabled:cursor-not-allowed data-disabled:opacity-50";

/**
 * The thumb slides 16px in the press duration when a pointer turns the switch on or off. While the
 * pointer is down it stretches 4px toward the way it will travel: toward the inline end when
 * off, toward the start when on (right and left in a left-to-right page). With reduced motion it
 * neither slides nor stretches. When Space or Enter turns it, the thumb lands at once, and it lands
 * at once while a key is the last press on the page's document, until a pointer presses there, so a change the key asked for that arrives later lands too, though the mouse moves.
 * The solid thumb contrasts with its track and reads the theme's small shadow; the track's fill tells on from off.
 *
 * @internal
 * @claim "The thumb slides 16px in the" registry/ouro/components/ouro/switch/switch.test.tsx verify:testExists(registry/ouro/components/ouro/switch/switch.test.tsx::Switch look and motion > fills the track with the primary color and moves the thumb to the end when on)
 * @claim "When Space or Enter turns it, the thumb lands at once" registry/ouro/components/ouro/switch/switch.test.tsx verify:testExists(registry/ouro/components/ouro/switch/switch.test.tsx::Switch turned by a key > lands the thumb on the frame %s turns it, with nothing sliding (%s motion))
 * @claim "so a change the key asked for that arrives later lands too" registry/ouro/components/ouro/switch/switch.test.tsx verify:testExists(registry/ouro/components/ouro/switch/switch.test.tsx::Switch turned by a key > lands at once when the change a key asked for arrives later, as a saved setting's does)
 * @claim "until a pointer presses there" registry/ouro/components/ouro/switch/switch.test.tsx verify:testExists(registry/ouro/components/ouro/switch/switch.test.tsx::Switch turned by a key > slides again for a pointer after a key has turned it, on the track and on its label)
 * @claim "While the pointer is down it" registry/ouro/components/ouro/switch/switch.test.tsx verify:testExists(registry/ouro/components/ouro/switch/switch.test.tsx::Switch look and motion > widens the thumb toward its travel while the pointer is down)
 * @claim "The thumb slides 16px in the" registry/ouro/components/ouro/switch/switch.test.tsx verify:testExists(registry/ouro/components/ouro/switch/switch.test.tsx::Switch look and motion > stretches by scaling and slides on translate, never by animating its width, with one timing for both)
 */
const thumbClass =
  "pointer-events-none block size-(--ouro-switch-thumb) [--corner-shape:round] [corner-shape:round] rounded-full " +
  "bg-(--muted-foreground) data-checked:bg-(--primary-foreground) shadow-(--shadow-sm) " +
  // The linear mix moves contrast-color's white/black decision to the 3:1 boundary.
  // Lifting its black choice to grey still keeps 3:1; older browsers keep the theme foregrounds.
  "dark:ring-1 dark:ring-foreground/30 dark:[background-color:contrast-color(var(--muted))] " +
  "dark:data-checked:[background-color:color-mix(in_srgb,contrast-color(color-mix(in_srgb-linear,var(--primary)_60%,black)),white_25%)] " +
  "forced-colors:bg-[CanvasText] forced-colors:data-checked:bg-[HighlightText] forced-colors:bg-none " +
  "forced-colors:dark:[background-color:CanvasText] forced-colors:dark:data-checked:[background-color:HighlightText] " +
  // Translate and origin have no logical form, so a right-to-left page reverses them: the thumb
  // starts at the inline start and slides toward the inline end either way.
  "translate-x-0 data-checked:translate-x-ouro-4 rtl:data-checked:-translate-x-ouro-4 " +
  "origin-left rtl:origin-right " +
  "motion-safe:[transition:translate_var(--ouro-duration-press)_var(--ouro-ease-out),scale_var(--ouro-duration-press)_var(--ouro-ease-out)] " +
  "motion-safe:group-active:not-data-disabled:scale-x-[1.2] " +
  "motion-safe:group-active:not-data-disabled:data-checked:translate-x-ouro-3 rtl:motion-safe:group-active:not-data-disabled:data-checked:-translate-x-ouro-3";
