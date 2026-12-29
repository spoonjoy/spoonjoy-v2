// Scratch index 20: Report and block (per-device twins). Used by block-chef.journey.ts, which blocks a
// chef from each device's account, so the two devices never share one.
// One file per index, so pull requests that add journey areas never edit the same file; see
// support/scratch-setup.ts.
import { test as setup } from "../support/journey";
import { signInScratchAndSave, signInScratchDesktopAndSave } from "../support/scratch-setup";

setup("scratch 20", async ({ page }) => {
  await signInScratchAndSave(page, 20);
});

setup("scratch 20 desktop", async ({ page }) => {
  await signInScratchDesktopAndSave(page, 20);
});
