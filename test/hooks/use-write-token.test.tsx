import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAnswerWriteToken, useCreateFormToken, useWriteToken } from "~/hooks/use-write-token";

const taken = vi.hoisted(() => vi.fn());
vi.mock("~/lib/kept-typing", () => ({ typingTaken: taken }));

describe("useWriteToken", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("makes a new UUID each time over plain HTTP, where browsers have no crypto.randomUUID", () => {
    vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
    const { result } = renderHook(() => useWriteToken());
    const [first, renew] = result.current;
    act(renew);
    const [second] = result.current;

    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(first).toMatch(uuid);
    expect(second).toMatch(uuid);
    expect(second).not.toBe(first);
  });
});

describe("a renewed token", () => {
  beforeEach(() => taken.mockClear());

  it("says the text sent with the old one was taken", () => {
    const { result, rerender } = renderHook(({ landed }) => useAnswerWriteToken(null, landed), { initialProps: { landed: false } });
    const old = result.current;
    expect(taken).not.toHaveBeenCalled();
    rerender({ landed: true });
    expect(taken.mock.calls).toEqual([[old]]);
    expect(result.current).not.toBe(old);
  });

  it("doesn't say so when only an earlier send was saved", () => {
    const { result, rerender } = renderHook(({ answer }) => useCreateFormToken(answer), { initialProps: { answer: null as unknown } });
    const old = result.current;
    rerender({ answer: { savedEarlier: { message: "Saved" } } });
    expect(result.current).not.toBe(old);
    expect(taken).not.toHaveBeenCalled();
  });
});
