// @vitest-environment node
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

// The Miniflare that Wrangler runs the local database on (`getPlatformProxy`), with patches/miniflare@4.20260507.1.patch.
const requireFromWrangler = createRequire(createRequire(import.meta.url).resolve("wrangler"));
const { Miniflare } = requireFromWrangler("miniflare") as {
  Miniflare: new (options: Record<string, unknown>) => {
    getD1Database(binding: string): Promise<D1Database>;
    dispose(): Promise<void>;
  };
};

describe("Miniflare's synchronous calls", () => {
  afterEach(() => vi.restoreAllMocks());

  // The last reply's wake-up can arrive once the next call is already waiting. Unpatched, that ended the wait before
  // the reply was in, and the process died on `assert(message?.id === id)` (#944).
  it("keep waiting for their own reply when another wake-up ends the wait early", async () => {
    const miniflare = new Miniflare({ modules: true, script: "export default {}", d1Databases: ["DB"] });
    try {
      const database = await miniflare.getD1Database("DB");
      const wait = vi.spyOn(Atomics, "wait").mockReturnValueOnce("ok");

      const { results } = await database.prepare("SELECT 1 AS n").all();

      expect(results).toEqual([{ n: 1 }]);
      expect(wait).toHaveBeenCalled();
    } finally {
      await miniflare.dispose();
    }
  });
});
