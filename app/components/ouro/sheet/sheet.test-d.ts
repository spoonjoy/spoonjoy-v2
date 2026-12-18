import { createElement, type ComponentProps, type ReactElement } from "react";
import { expectTypeOf } from "vitest";
import { Sheet, type SheetProps } from "~/components/ouro/sheet/sheet";

// A call site's props, typed as the component takes them. A case below keeps children in the props object because it
// checks the props a call passes, children among them, and a .ts file has no JSX to put children in; an app's lint
// (react(no-children-prop)) flags children passed in createElement's props, so the check doesn't call createElement.
const propsOf = <P>(value: P): P => value;

// Type tests: `pnpm typecheck` compiles this file, and every `@ts-expect-error`
// fails the check if the line below it stops being an error.

const trigger = createElement("button") as ReactElement;
type SetOpen = (open: boolean) => void;

// Valid shapes: a trigger, or open with onOpenChange.
expectTypeOf<{ title: "Save"; trigger: ReactElement; children: "Body" }>().toExtend<SheetProps>();
expectTypeOf<{ title: "Save"; open: boolean; onOpenChange: SetOpen; children: "Body" }>().toExtend<SheetProps>();
expectTypeOf<{
  title: "Save";
  trigger: ReactElement;
  hideTitle: true;
  description: "Pick one";
  side: "left";
  snapPoints: [0.5, "320px", "20rem", 1];
  keepMounted: true;
  className: "mx-auto";
  children: "Body";
}>().toExtend<SheetProps>();
expectTypeOf<{ title: "Save"; open: boolean; onOpenChange: SetOpen; keepMounted: false; children: "Body" }>().toExtend<SheetProps>();
expectTypeOf<ComponentProps<typeof Sheet>>().toEqualTypeOf<SheetProps>();

// The title is required.
expectTypeOf<{ trigger: ReactElement; children: "Body" }>().not.toExtend<SheetProps>();
// Exactly one way to open: neither, both, or open without onOpenChange fail.
expectTypeOf<{ title: "Save"; children: "Body" }>().not.toExtend<SheetProps>();
expectTypeOf<{ title: "Save"; trigger: ReactElement; open: true; onOpenChange: SetOpen; children: "Body" }>().not.toExtend<SheetProps>();
expectTypeOf<{ title: "Save"; open: true; children: "Body" }>().not.toExtend<SheetProps>();
// Snap points take fractions, px or rem, not percentages.
expectTypeOf<{ title: "Save"; trigger: ReactElement; snapPoints: ["50%"]; children: "Body" }>().not.toExtend<SheetProps>();
// Unknown sides fail.
expectTypeOf<{ title: "Save"; trigger: ReactElement; side: "center"; children: "Body" }>().not.toExtend<SheetProps>();
// keepMounted takes a boolean.
expectTypeOf<{ title: "Save"; trigger: ReactElement; keepMounted: "yes"; children: "Body" }>().not.toExtend<SheetProps>();
// The guessed names are declared `never`.
expectTypeOf<{ title: "Save"; trigger: ReactElement; isOpen: true; children: "Body" }>().not.toExtend<SheetProps>();
expectTypeOf<{ title: "Save"; trigger: ReactElement; onClose: () => void; children: "Body" }>().not.toExtend<SheetProps>();
expectTypeOf<{ title: "Save"; trigger: ReactElement; position: "bottom"; children: "Body" }>().not.toExtend<SheetProps>();
expectTypeOf<{ title: "Save"; trigger: ReactElement; size: 400; children: "Body" }>().not.toExtend<SheetProps>();

// JSX: the same rules at a call site.
// @ts-expect-error -- neither trigger nor open
propsOf<ComponentProps<typeof Sheet>>({ title: "Save", children: "Body" });
propsOf<ComponentProps<typeof Sheet>>({ title: "Save", trigger, children: "Body" });
