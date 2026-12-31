import { beforeEach } from "vitest";
import { commands } from "vitest/browser";

// Vitest setup for the mouse projects (`ouro-chromium`, `ouro-webkit`): the mouse is moved off the
// test frame before every test, so no test inherits a hover from an earlier one. `ouro-touch` does the
// same in its own setup (touch-setup.ts). First, a button or a drag an earlier test left held is ended.
beforeEach(async () => {
  await commands.resetPointer();
  await commands.parkPointer();
});
