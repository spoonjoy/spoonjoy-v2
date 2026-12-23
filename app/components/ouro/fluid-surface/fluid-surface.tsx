"use client";

import { type JSX, type KeyboardEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Alert } from "~/components/ouro/alert/alert";
import { Button } from "~/components/ouro/button/button";
import { ComposedTree, type ComposedRenderer, type ComposedSurfaceProps } from "~/components/ouro/composed-surface/composed-surface";
import {
  carryRun,
  compileFluid,
  COMPONENTS,
  FLUID_BACK,
  FLUID_STATE_ROOT,
  fluidReads,
  loadCatalog,
  pressFluid,
  renderFluid,
  setPointer,
  startRun,
  writeFluid,
  type CompiledFluid,
  type ComposedNode,
  type FluidProblem,
  type FluidRun,
  type Json,
  type Obj,
} from "~/lib/ouro/a2ui-core";
import { cn } from "~/lib/ouro/cn";
import { useDevWarnings } from "~/lib/ouro/use-dev-messages";

/** A problem with a program, a press or a write: a JSON pointer into it, and one sentence (core's `FluidProblem`). */
export type FluidSurfaceProblem = FluidProblem;

/** Where a person is in a surface, plain JSON for your app to keep: the states' values by name, and the views they went through. */
export type FluidSurfaceRun = FluidRun;

/** A read the surface needs: one of your app's actions whose consent is read, its input, and the data pointer its result goes to. */
export interface FluidSurfaceRead {
  path: string;
  action: string;
  input: Obj;
}

/** Props for {@link FluidSurface}. */
export interface FluidSurfaceProps {
  /** The app's A2UI catalog, generated from its actions by core's `ouro-a2ui-catalog.mts catalog`, as A2UISurface takes it. */
  catalog: unknown;
  /**
   * The surface's behaviour as data: core's Ouro Fluid program, `{ "fluid": 1, "start", "views", "state", "on" }`. A
   * new program, such as one a patch gave, takes over at once, and the person keeps every value whose state it keeps,
   * and the view they are on. A program that doesn't lower keeps the last one that did, and `onProblems` says why.
   *
   * @claim "the person keeps every value whose state it keeps" registry/ouro/components/ouro/fluid-surface/fluid-surface.test.tsx verify:testExists(registry/ouro/components/ouro/fluid-surface/fluid-surface.test.tsx::FluidSurface > takes a new program at once and keeps the step, the search and the running timer)
   */
  program: unknown;
  /** The app's data the program reads, such as a recipe. The person's answers in its fields are kept over it. @default {} */
  data?: Obj | undefined;
  /** Runs a pressed read or write action button, and a consequential one once the person confirms (ComposedSurface's `onPress`). */
  onPress: ComposedSurfaceProps["onPress"];
  /** A person-only action button hands the person to your app's own screen: take them there to do it. */
  onHandoff: ComposedSurfaceProps["onHandoff"];
  /** Where the person was, to resume when the surface starts: a run your app kept from `onRunChange`, on this device or another. @default the program's start */
  run?: FluidRun | undefined;
  /** Hears the run as it changes, to keep it (or not), so the person can resume where they were. */
  onRunChange?: ((run: FluidRun) => void) | undefined;
  /** Hears the reads the surface needs as they change: run them with your app's own read actions and put what they give in `data`. */
  onReads?: ((reads: readonly FluidSurfaceRead[]) => void) | undefined;
  /** Hears why a program can't run, or why a part can't be drawn; the person sees a short alert instead of the view. */
  onProblems?: ((problems: readonly FluidProblem[]) => void) | undefined;
  /** Your app's own components, the program's `part` blocks, by the name your catalog declares them under. @default {} */
  components?: ComposedSurfaceProps["components"];
  /** The clock, in whole milliseconds since the epoch, for timers. @default Date.now */
  now?: (() => number) | undefined;
  /** Layout only: margins, width (`max-w-md`). */
  className?: string | undefined;

  /** Not a prop. The person's place is `run`: `<FluidSurface run={kept} onRunChange={keep}>`. */
  state?: { "Use run={kept} onRunChange={keep}": never };
}

/** What lowering a program gave: the program to run, or why it can't. */
type Lowered = { fluid: CompiledFluid } | { problems: FluidProblem[] };

function lower(catalog: unknown, program: unknown): Lowered {
  try {
    return compileFluid(loadCatalog(catalog), program);
  } catch (error) {
    return { problems: [{ path: "/catalog", message: (error as Error).message }] };
  }
}

/** The clock as the surface reads it: a fixed time on a server and while hydrating, so the HTML matches, then the reader's. */
function useClock(now: () => number): [number, () => number] {
  const store = useRef<{ value: number; tell: Set<() => void> }>({ value: 0, tell: new Set() });
  // React renders again only when the value differs, so telling every listener on each read costs nothing.
  const read = useCallback(() => {
    store.current.value = Math.trunc(now());
    for (const tell of store.current.tell) tell();
    return store.current.value;
  }, [now]);
  const subscribe = useCallback(
    (tell: () => void) => {
      store.current.tell.add(tell);
      read();
      // Stryker disable next-line ArrowFunction: an unmounted surface's clock is read by nothing, as its wake timer is cleared
      return () => void store.current.tell.delete(tell);
    },
    [read],
  );
  // Stryker disable next-line ArrowFunction: only a server render and hydration read the server snapshot, and these tests run in a browser
  /* istanbul ignore next @preserve -- only a server render and hydration read it */
  const server = () => 0;
  return [useSyncExternalStore(subscribe, () => store.current.value, server), read];
}

/** The app's own components in the tree that `renderers` can't draw. */
function missingParts(node: ComposedNode, renderers: Readonly<Record<string, ComposedRenderer>>, found = new Set<string>()): string[] {
  if (!(Object.hasOwn(COMPONENTS, node.component) || node.component === "ActionButton" || Object.hasOwn(renderers, node.component))) found.add(node.component);
  for (const child of node.children) missingParts(child, renderers, found);
  return [...found];
}

/** A surface's own control: it changes what the surface shows, and its press stays in the surface. */
function ViewButton({ node, onPress }: { node: ComposedNode; onPress: (node: ComposedNode) => void }): JSX.Element {
  const p = node.props as { label: string; emphasis?: string; current?: boolean; "@label"?: string };
  // A primary control is Button's default, solid in the primary tone; the one the surface shows now is soft in it.
  const look = p.emphasis === "primary" ? {} : p.current === true ? ({ tone: "primary", variant: "soft" } as const) : ({ tone: "secondary", variant: "soft" } as const);
  return (
    <Button {...look} data-fluid-id={node.id} aria-current={p.current === true ? "true" : undefined} aria-label={p["@label"]} onClick={() => onPress(node)}>
      {p.label}
    </Button>
  );
}

/**
 * Runs an Ouro Fluid program, a surface's behaviour as data, and draws it with Ouro HX: its views, the state it keeps,
 * and its own controls (the next step, a peek at another view and back, filtering, picking and drilling in) come from
 * the program, which core checks against your catalog and lowers to the composed tree, so a new program or a patch
 * to one takes effect at once, without a release. Its own controls only change what the surface shows; its action buttons
 * are your app's declared actions, with their consent, as in ComposedSurface. Back puts the person where they were: the
 * control that opened the peek in view and focused, with the values they had. Escape leaves a peek as the platform's
 * own back. A program that can't run shows a short alert, and `onProblems` gets the details.
 *
 * Use ComposedSurface instead for a tree an agent composed with no behaviour of its own, A2UISurface for A2UI messages,
 * and HX's components directly when your own code, not a program, decides the layout.
 *
 * @claim "Back puts the person where they were" registry/ouro/components/ouro/fluid-surface/fluid-surface.test.tsx verify:testExists(registry/ouro/components/ouro/fluid-surface/fluid-surface.test.tsx::FluidSurface > peeks at the ingredients and goes back to the same step with the timer still running, focus on the control that opened the peek)
 * @claim "Escape leaves a peek as the platform's own back" registry/ouro/components/ouro/fluid-surface/fluid-surface.test.tsx verify:testExists(registry/ouro/components/ouro/fluid-surface/fluid-surface.test.tsx::FluidSurface > leaves a peek with Escape, as the platform's own back)
 * @claim "its action buttons are your app's declared actions" registry/ouro/components/ouro/fluid-surface/fluid-surface.test.tsx verify:testExists(registry/ouro/components/ouro/fluid-surface/fluid-surface.test.tsx::FluidSurface > presses an action button with the catalog's label and the prepared input, and a view button never reaches the app)
 * @claim "A program that can't run shows a short alert" registry/ouro/components/ouro/fluid-surface/fluid-surface.test.tsx verify:testExists(registry/ouro/components/ouro/fluid-surface/fluid-surface.test.tsx::FluidSurface > shows a short alert for a program it can't run, and keeps the last one that ran when a new one can't)
 *
 * @group Display
 * @see https://ui.ouroboros.bot/docs/fluid-surface
 *
 * @example
 * <FluidSurface
 *   catalog={recipeCatalog}
 *   program={cookMode}
 *   data={{ recipe }}
 *   run={kept}
 *   onRunChange={keep}
 *   onPress={(press) => callTool(press.action, press.input)}
 *   onHandoff={({ action }) => navigate(`/recipes/${id}?do=${action}`)}
 * />
 */
export function FluidSurface(props: FluidSurfaceProps): JSX.Element {
  const { catalog, program, data, onPress, onHandoff, run: resume, onRunChange, onReads, onProblems, components, now = Date.now, className, state } = props;
  const lowered = useMemo(() => lower(catalog, program), [catalog, program]);
  // The program that runs, the newest that lowered, and the run carried over to it; null until one lowers.
  const [held, setHeld] = useState<{ fluid: CompiledFluid; run: FluidRun } | null>(null);
  let live = held;
  if ("fluid" in lowered && lowered.fluid !== held?.fluid) {
    live = { fluid: lowered.fluid, run: carryRun(lowered.fluid, held?.run ?? resume ?? startRun(lowered.fluid)) };
    setHeld(live);
  }
  // The person's answers in the app's data, by pointer, kept over what the app gives.
  const [answers, setAnswers] = useState<Obj>({});
  const current = useMemo(() => Object.entries(answers).reduce<Json>((d, [pointer, value]) => setPointer(d, pointer, value), data ?? {}), [answers, data]);
  // The id to focus once the press's render has committed; a ref, so focusing it renders nothing again.
  const restore = useRef<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const [at, read] = useClock(now);
  const shown = live ? renderFluid(live.fluid, current, live.run, at) : null;
  const tree = shown && "tree" in shown ? shown : null;
  const renderers: Readonly<Record<string, ComposedRenderer>> = { ...components, ViewButton: (node) => <ViewButton node={node} onPress={pressNode} /> };
  const missing = tree ? missingParts(tree.tree, renderers) : [];
  // Stryker disable next-line ObjectLiteral: an empty object gives no reads either, as it has no reads
  const asked = live ? fluidReads(live.fluid, current, live.run, at) : { reads: [] };
  // A part the app can't draw would leave a gap, so it is a problem, never drawn as nothing; so is a read the app can't run.
  const problems = [
    ...("problems" in lowered ? lowered.problems : []),
    ...(shown && "problems" in shown ? shown.problems : []),
    ...missing.map((name) => ({ path: "/components", message: `${name} is your app's own component, and components has no renderer for it.` })),
    ...("problems" in asked ? asked.problems : []),
  ];
  const problemText = JSON.stringify(problems);
  const wakeAt = tree?.wakeAt;

  function update(fluid: CompiledFluid, next: FluidRun) {
    setHeld({ fluid, run: next });
    onRunChange?.(next);
  }
  function press(on: string, from?: string, value?: string) {
    // Escape reaches here while a program that can't run shows its alert, and does nothing.
    if (!live) return;
    const r = pressFluid(live.fluid, current, live.run, { on, value, from }, read());
    /* istanbul ignore next @preserve -- core lowered every event a control can send */
    // Stryker disable next-line ConditionalExpression,OptionalChaining,StringLiteral: core lowered every event a control can send, so it refuses none here
    if ("problems" in r) return onProblems?.(r.problems);
    update(live.fluid, r.run);
    // After a peek, where the person was; after any other press, its control, or what took its id, as a press can take
    // its own control away.
    restore.current = r.focus ?? from ?? null;
  }
  function pressNode(node: ComposedNode) {
    press(String(node.props.event), node.id, node.props.value === undefined ? undefined : String(node.props.value));
  }
  function onWrite(pointer: string, value: Json) {
    // A field draws only while a program runs.
    const { fluid, run } = live!;
    if (!pointer.startsWith(`${FLUID_STATE_ROOT}/`)) return setAnswers((a) => ({ ...a, [pointer]: value }));
    const r = writeFluid(fluid, run, pointer, value);
    /* istanbul ignore next @preserve -- core lowered every field to a state that takes what it writes */
    // Stryker disable next-line ConditionalExpression,OptionalChaining,StringLiteral: core lowered every field to a state that takes what it writes, so it refuses none here
    if ("problems" in r) return onProblems?.(r.problems);
    update(fluid, r.run);
  }

  // A running timer's text changes each second: read the clock again then.
  useEffect(() => {
    // Stryker disable next-line ConditionalExpression: with no timer running, reading the clock again changes nothing on screen
    if (wakeAt === undefined) return;
    const timer = setTimeout(read, Math.max(0, wakeAt - now()));
    // Stryker disable next-line ArrowFunction: a timeout that fires after a change or an unmount only reads the clock, which redraws nothing new
    return () => clearTimeout(timer);
  }, [wakeAt, read, now]);
  // Back where the person was: the control that opened the peek or was pressed, focused and so scrolled into view, or
  // the surface itself at a new view's start or where a press took its control away, so a screen reader reads on from there.
  useLayoutEffect(() => {
    if (restore.current === null) return;
    const el = root.current!;
    (el.querySelector<HTMLElement>(`[data-fluid-id="${CSS.escape(restore.current)}"]`) ?? el).focus();
    restore.current = null;
  });
  const reads = JSON.stringify("reads" in asked ? asked.reads : []);
  useEffect(() => {
    if (reads !== "[]") onReads?.(JSON.parse(reads) as FluidSurfaceRead[]);
  }, [reads, onReads]);
  useEffect(() => {
    if (problemText !== "[]") onProblems?.(JSON.parse(problemText) as FluidProblem[]);
  }, [problemText, onProblems]);
  useDevWarnings(
    "FluidSurface",
    process.env.NODE_ENV !== "production"
      ? () => [state !== undefined && ["state is not a prop; the person's place is run", "<FluidSurface run={kept} onRunChange={keep} />"]]
      : /* istanbul ignore next @preserve -- production only */ undefined,
  );
  // Escape leaves a peek as the platform's own back, when it comes from the surface's own page (not a dialog's) and
  // nothing there took it first. At the view the surface started on, it changes nothing.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && !event.defaultPrevented && root.current!.contains(event.target as Node)) press(FLUID_BACK);
  };
  const body: ReactNode =
    tree && !missing.length ? (
      <ComposedTree tree={tree.tree} data={tree.data} onPress={onPress} onHandoff={onHandoff} components={renderers} onWrite={onWrite} />
    ) : (
      <Alert tone="destructive" title="This view can't be shown" description="It didn't pass the checks for composed UI." />
    );
  return (
    // The surface takes focus when a press shows a view of its own or takes its control away, so a screen reader reads on from its start.
    <div ref={root} tabIndex={-1} data-ouro="fluid-surface" data-slot="fluid-surface" onKeyDown={onKeyDown} className={cn("min-w-0", className)}>
      {body}
    </div>
  );
}
