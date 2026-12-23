// Scratch index 19: Print and layout (per-device twins). Used by recipe-print-layout.journey.ts, which saves each
// device's account's recipe view, so the two devices never share one.
// One file per index, so pull requests that add journey areas never edit the same file; see
// support/scratch-setup.ts.
import { test as setup } from "../support/journey";
import { signInScratchAndSave, signInScratchDesktopAndSave } from "../support/scratch-setup";

setup("scratch 19", async ({ page }) => {
  await signInScratchAndSave(page, 19);
});

setup("scratch 19 desktop", async ({ page }) => {
  await signInScratchDesktopAndSave(page, 19);
});