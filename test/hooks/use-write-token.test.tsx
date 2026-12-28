import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useWriteToken } from "~/hooks/use-write-token";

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
