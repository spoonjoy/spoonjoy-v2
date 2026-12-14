// Scratch index 17: the parity capture's cook journey (per-device twins). Used by parity.desktop.journey.ts, which
// changes cook progress on the chef's Lemon Herb Rice as this cook, never as the chef. One file per index, so pull
// requests that add journey areas never edit the same file; see support/scratch-setup.ts.
import { test as setup } from "../support/journey";
import { signInScratchAndSave, signInScratchDesktopAndSave } from "../support/scratch-setup";

setup("scratch 17", async ({ page }) => {
  await signInScratchAndSave(page, 17);
});

setup("scratch 17 desktop", async ({ page }) => {
  await signInScratchDesktopAndSave(page, 17);
});
