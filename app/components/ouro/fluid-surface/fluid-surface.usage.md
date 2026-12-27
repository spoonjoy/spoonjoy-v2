# FluidSurface

Generated from the source beside it and installed with it, so the two match.

Runs an Ouro Fluid program, a surface's behaviour as data, and draws it with Ouro HX: its views, the state it keeps, and its own controls (the next step, a peek at another view and back, filtering, picking and drilling in) come from the program, which core checks against your catalog and lowers to the composed tree, so a new program or a patch to one takes effect at once, without a release. Its own controls only change what the surface shows; its action buttons are your app's declared actions, with their consent, as in ComposedSurface.

```tsx
import { FluidSurface } from "@/components/ouro/fluid-surface/fluid-surface";

<FluidSurface
  catalog={recipeCatalog}
  program={cookMode}
  data={{ recipe }}
  run={kept}
  onRunChange={keep}
  onPress={(press) => callTool(press.action, press.input)}
  onHandoff={({ action }) => navigate(`/recipes/${id}?do=${action}`)}
/>
```

- Use ComposedSurface instead for a tree an agent composed with no behaviour of its own, A2UISurface for A2UI messages, and HX's components directly when your own code, not a program, decides the layout.

Props (* is required):
- catalog*: unknown. The app's A2UI catalog, generated from its actions by core's `ouro-a2ui-catalog.mts catalog`, as A2UISurface takes it.
- className: string. Layout only: margins, width (`max-w-md`).
- components: ComposedSurfaceProps["components"] = {}. Your app's own components, the program's `part` blocks, by the name your catalog declares them under.
- data: Obj = {}. The app's data the program reads, such as a recipe. The person's answers in its fields are kept over it.
- now: (() => number) = Date.now. The clock, in whole milliseconds since the epoch, for timers.
- onHandoff*: ComposedSurfaceProps["onHandoff"]. A person-only action button hands the person to your app's own screen: take them there to do it.
- onPress*: ComposedSurfaceProps["onPress"]. Runs a pressed read or write action button, and a consequential one once the person confirms (ComposedSurface's `onPress`).
- onProblems: ((problems: readonly FluidProblem[]) => void). Hears why a program can't run, or why a part can't be drawn; the person sees a short alert instead of the view.
- onReads: ((reads: readonly FluidSurfaceRead[]) => void). Hears the reads the surface needs as they change: run them with your app's own read actions and put what they give in `data`.
- onRunChange: ((run: FluidRun) => void). Hears the run as it changes, to keep it (or not), so the person can resume where they were.
- program*: unknown. The surface's behaviour as data: core's Ouro Fluid program, `{ "fluid": 1, "start", "views", "state", "on" }`. A new program, such as one a patch gave, takes over at once, and the person keeps every value whose state it keeps, and the view they are on. A program that doesn't lower keeps the last one that did, and `onProblems` says why.
- run: FluidRun = the program's start. Where the person was, to resume when the surface starts: a run your app kept from `onRunChange`, on this device or another.

```ts
interface ComposedHandoff {
  action: string;
  how: string;
}
type ComposedRenderer = (node: ComposedNode, children: ReactNode[]) => ReactNode;
interface ComposedSurfaceProps {
  /** The composed tree to draw: core's `ComposedNode`, its values resolved. Check one you didn't resolve yourself with core's `validateTree` against the app's catalog first; A2UI's resolver already has. */
  tree: ComposedNode;
  /** Runs a pressed read or write button, and a consequential one once the person confirms. */
  onPress: (press: PersonPress, button: ComposedNode) => void | Promise<void>;
  /** A person-only button never runs from composed UI: take the person to your app's own screen for it. */
  onHandoff: (handoff: ComposedHandoff) => void;
  /** The data model the tree's fields start from, such as an MCP tool result's `structuredContent.ouro.data`. A TextField, Checkbox or Select shows what it holds at the field's `value` pointer and writes the person's answer there. @default {} */
  data?: Obj | undefined;
  /** Your app's own components, by the name your catalog declares them under (the actions file's `components` export): a renderer draws its component and may use HX's components. @default {} */
  components?: Readonly<Record<string, ComposedRenderer>> | undefined;
  /** Layout only: margins, width (`max-w-md`). */
  className?: string | undefined;
}
interface FluidSurfaceRead {
  path: string;
  action: string;
  input: Obj;
}
```
