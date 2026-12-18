import { describe, expect, it, vi } from "vitest";
import { mergeTriggerProps } from "~/lib/ouro/merge-trigger-props";

const synthetic = () => ({ nativeEvent: {} }) as { nativeEvent: object; baseUIHandlerPrevented?: boolean; preventBaseUIHandler?: () => void };

describe("mergeTriggerProps", () => {
  it("lets the rightmost value win and keeps what only one set holds", () => {
    expect(mergeTriggerProps({ a: 1, b: 2 }, { b: 3 }, { c: 4 })).toEqual({ a: 1, b: 3, c: 4 });
  });

  it("joins class names rightmost first and merges styles with the rightmost winning", () => {
    expect(mergeTriggerProps({ className: "a", style: { color: "red", top: 1 } }, { className: "b", style: { color: "blue" } })).toEqual({
      className: "b a",
      style: { color: "blue", top: 1 },
    });
    expect(mergeTriggerProps({ className: "a", style: { top: 1 } }, {})).toEqual({ className: "a", style: { top: 1 } });
    expect(mergeTriggerProps({}, { className: "b", style: { top: 2 } })).toEqual({ className: "b", style: { top: 2 } });
    expect(mergeTriggerProps({ className: "a" }, { className: undefined })).toEqual({ className: "a" });
  });

  it("runs handlers right to left, and the rightmost stops those to its left", () => {
    const order: string[] = [];
    const merged = mergeTriggerProps(
      { onClick: () => order.push("first") },
      {
        onClick: (event: unknown) => {
          order.push("second");
          (event as { preventBaseUIHandler: () => void }).preventBaseUIHandler();
        },
      },
    );
    (merged["onClick"] as (event: unknown) => void)(synthetic());
    expect(order).toEqual(["second"]);

    const all: string[] = [];
    const both = mergeTriggerProps({ onClick: () => all.push("first") }, { onClick: () => all.push("second") });
    (both["onClick"] as (event: unknown) => void)(synthetic());
    expect(all).toEqual(["second", "first"]);
  });

  it("marks a lone handler's event preventable and returns the rightmost handler's result", () => {
    const seen = vi.fn((event: { preventBaseUIHandler?: unknown }) => typeof event.preventBaseUIHandler);
    const merged = mergeTriggerProps({ onFocus: seen });
    expect((merged["onFocus"] as (event: unknown) => string)(synthetic())).toBe("function");
    const chained = mergeTriggerProps({ onFocus: () => 1 }, { onFocus: () => 2 });
    expect((chained["onFocus"] as (event: unknown) => number)(synthetic())).toBe(2);
  });

  it("runs every handler for an event that is not a React event, and keeps a handler an undefined one follows", () => {
    const calls: string[] = [];
    const merged = mergeTriggerProps({ onOpenChange: () => calls.push("a") }, { onOpenChange: () => calls.push("b") });
    (merged["onOpenChange"] as (value: unknown) => void)(true);
    expect(calls).toEqual(["b", "a"]);
    const kept = mergeTriggerProps({ onClick: () => calls.push("kept") }, { onClick: undefined });
    (kept["onClick"] as (event: unknown) => void)(synthetic());
    expect(calls).toContain("kept");
    expect("onClick" in mergeTriggerProps({ onClick: undefined })).toBe(true);
  });

  it("treats on-prefixed names as handlers only when a capital follows, as a plain value otherwise", () => {
    expect(mergeTriggerProps({ online: "x" }, { online: "y" })).toEqual({ online: "y" });
    expect(mergeTriggerProps({ on: 1 }, { on: 2 })).toEqual({ on: 2 });
    expect(mergeTriggerProps({ on1: 1 }, { on1: 2 })).toEqual({ on1: 2 });
  });

  it("lets the rightmost function win for names that are not events, instead of chaining", () => {
    const first = vi.fn();
    const second = vi.fn();
    for (const key of ["on", "only", "foo"]) {
      const merged = mergeTriggerProps({ [key]: first }, { [key]: second })[key] as () => void;
      expect(merged).toBe(second);
    }
  });

  it("treats a capital at index 2 without an on prefix, or a non-function on-handler value, as a plain value", () => {
    const first = vi.fn();
    const second = vi.fn();
    expect((mergeTriggerProps({ actionClick: first }, { actionClick: second }) as Record<string, unknown>).actionClick).toBe(second);
    expect(first).not.toHaveBeenCalled();
    expect((mergeTriggerProps({ abC: first }, { abC: second }) as Record<string, unknown>).abC).toBe(second);
    expect(mergeTriggerProps({ onClick: first }, { onClick: "text" }).onClick).toBe("text");
  });

  it("passes a lone style through as the same object, and merges only when both sides have one", () => {
    const left = { top: 1 };
    const right = { top: 2 };
    expect(mergeTriggerProps({ style: left }, { style: undefined }).style).toBe(left);
    expect(mergeTriggerProps({}, { style: right }).style).toBe(right);
  });

  it("calls a handler given a null event without marking anything", () => {
    const seen = vi.fn();
    expect(() => mergeTriggerProps({ onClick: seen }, { onClick: seen }).onClick).not.toThrow();
    (mergeTriggerProps({ onClick: seen }) as { onClick: (e: unknown) => void }).onClick(null);
    expect(seen).toHaveBeenCalledWith(null);
  });
});
