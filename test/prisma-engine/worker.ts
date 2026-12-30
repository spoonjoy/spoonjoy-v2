import { PrismaD1 } from "@prisma/adapter-d1";
import { PrismaClient } from "@prisma/client";

type EngineWasm = {
  getRuntime(): Promise<unknown>;
  getQueryEngineWasmModule(): Promise<unknown>;
};

type EngineConfig = { engineWasm: EngineWasm };

let slowLoadStarted = false;
let slowLoadFinished = false;
let abandonedLoadFinished = false;
let isolationChecks = 0;

export default {
  async fetch(request: Request, env: { DB: D1Database }) {
    const path = new URL(request.url).pathname;
    if (path === "/isolation-check") return new Response(String(++isolationChecks));
    if (path === "/status") return new Response(String(slowLoadStarted));
    if (path === "/slow-finished") return new Response(String(slowLoadFinished));
    if (path === "/abandon-finished") return new Response(String(abandonedLoadFinished));
    const adapter = new PrismaD1(env.DB as never);
    let entered!: () => void;
    const loading = new Promise<void>((resolve) => { entered = resolve; });
    let restoreConfig = () => {};
    const prisma = new PrismaClient({
      adapter,
      __internal: {
        configOverride(config: EngineConfig) {
          if (path !== "/abandon" && path !== "/slow" && path !== "/fail") return config;
          const engineWasm = config.engineWasm;
          restoreConfig = () => { config.engineWasm = engineWasm; };
          config.engineWasm = {
            ...engineWasm,
            async getRuntime() {
              if (path === "/fail") throw new Error("injected load failure");
              if (path === "/abandon" || path === "/slow") {
                if (path === "/slow") slowLoadStarted = true;
                entered();
                await new Promise((resolve) => setTimeout(resolve, path === "/slow" ? 3_000 : 250));
                if (path === "/slow") slowLoadFinished = true;
                if (path === "/abandon") abandonedLoadFinished = true;
              }
              return engineWasm.getRuntime();
            },
          };
          return config;
        },
      },
    } as never);
    restoreConfig();
    if (path === "/abandon") {
      void prisma.$queryRawUnsafe("SELECT 1").catch(() => {});
      await loading;
      return new Response("load started");
    }

    try {
      const result = await prisma.$queryRawUnsafe("SELECT 42 AS answer");
      return Response.json(result);
    } catch (error) {
      return new Response(String(error), { status: 500 });
    }
  },
};
