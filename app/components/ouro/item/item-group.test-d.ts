import { type ComponentProps } from "react";
import { expectTypeOf } from "vitest";
import { ItemGroup, type ItemGroupProps } from "~/components/ouro/item/item-group";

// Type tests: `pnpm typecheck` compiles this file.

expectTypeOf<ComponentProps<typeof ItemGroup>>().toEqualTypeOf<ItemGroupProps>();
expectTypeOf<{ label: "Tokens"; empty: "None"; variant: "outline"; ordered: true }>().toExtend<ItemGroupProps>();
expectTypeOf<{ "aria-label": "Tokens"; variant: "plain"; columns: 2 }>().toExtend<ItemGroupProps>();
expectTypeOf<{ label: "Projects"; columns: { sm: 2; lg: 3 } }>().toExtend<ItemGroupProps>();
expectTypeOf<{ label: "Projects"; columns: { base: 1; md: 2 } }>().toExtend<ItemGroupProps>();

expectTypeOf<{ title: "Tokens" }>().not.toExtend<ItemGroupProps>();
expectTypeOf<{ items: [] }>().not.toExtend<ItemGroupProps>();
expectTypeOf<{ divided: true }>().not.toExtend<ItemGroupProps>();
expectTypeOf<{ variant: "separated" }>().not.toExtend<ItemGroupProps>();
expectTypeOf<{ columns: 4 }>().not.toExtend<ItemGroupProps>();
expectTypeOf<{ columns: { sm: 4 } }>().not.toExtend<ItemGroupProps>();
expectTypeOf<{ columns: { xl: 2 } }>().not.toExtend<ItemGroupProps>();
