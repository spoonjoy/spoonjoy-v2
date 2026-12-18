import { createElement, type ComponentProps } from "react";
import { expectTypeOf } from "vitest";
import { PaneHeader, type PaneHeaderProps } from "~/components/ouro/pane-header/pane-header";

// Type tests: `pnpm typecheck` compiles this file.

expectTypeOf<object>().toExtend<PaneHeaderProps>();
expectTypeOf<{ title: "Calendar"; controls: null; actions: null; className: "px-4" }>().toExtend<PaneHeaderProps>();
expectTypeOf<ComponentProps<typeof PaneHeader>>().toEqualTypeOf<PaneHeaderProps>();
expectTypeOf<{ flush: true; scrolled: boolean }>().toExtend<PaneHeaderProps>();
expectTypeOf<PaneHeaderProps["flush"]>().toEqualTypeOf<boolean | undefined>();
expectTypeOf<PaneHeaderProps["scrolled"]>().toEqualTypeOf<boolean | undefined>();
expectTypeOf<{ scrolled: "yes" }>().not.toExtend<PaneHeaderProps>();

// Guessed props name the fix.
expectTypeOf<{ heading: "x" }>().not.toExtend<PaneHeaderProps>();
expectTypeOf<{ action: null }>().not.toExtend<PaneHeaderProps>();

// @ts-expect-error heading is not a prop.
createElement(PaneHeader, { heading: "x" });
