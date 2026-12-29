import { afterAll, beforeAll, test, vi } from "vitest";
import { expectConsoleError } from "./warning-policy";
test("sentinel", () => { expectConsoleError("once"); console.error("once"); console.error("once"); });
