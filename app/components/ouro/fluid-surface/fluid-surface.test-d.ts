import { createElement, type ComponentProps } from "react";
import { expectTypeOf } from "vitest";
import { FluidSurface, type FluidSurfaceProps, type FluidSurfaceRead, type FluidSurfaceRun } from "~/components/ouro/fluid-surface/fluid-surface";

// Type tests: `pnpm typecheck` compiles this file.

declare const catalog: unknown;
declare const program: unknown;
declare const kept: FluidSurfaceRun;

expectTypeOf<{ catalog: unknown; program: unknown; onPress: () => void; onHandoff: () => void }>().toExtend<FluidSurfaceProps>();
expectTypeOf<{ catalog: unknown; program: unknown; onPress: () => Promise<void>; onHandoff: () => void; run: FluidSurfaceRun; onRunChange: (run: FluidSurfaceRun) => void; onReads: (reads: readonly FluidSurfaceRead[]) => void; now: () => number; className: "max-w-md" }>().toExtend<FluidSurfaceProps>();
expectTypeOf<ComponentProps<typeof FluidSurface>>().toEqualTypeOf<FluidSurfaceProps>();
expectTypeOf<FluidSurfaceRead>().toEqualTypeOf<{ path: string; action: string; input: { [k: string]: import("~/lib/ouro/a2ui-core").Json } }>();

// Every action button needs somewhere to go: a person-only one hands off, the rest run.
expectTypeOf<{ catalog: unknown; program: unknown; onPress: () => void }>().not.toExtend<FluidSurfaceProps>();

// The person's place is `run`, never `state`.
expectTypeOf<{ catalog: unknown; program: unknown; onPress: () => void; onHandoff: () => void; state: () => void }>().not.toExtend<FluidSurfaceProps>();

// @ts-expect-error onHandoff is required.
createElement(FluidSurface, { catalog, program, onPress: () => {} });
createElement(FluidSurface, { catalog, program, run: kept, onPress: () => {}, onHandoff: () => {} });
