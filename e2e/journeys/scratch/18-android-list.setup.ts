// Scratch index 18: the Android list (per-device twins). Used by android-list.journey.ts, which puts this account's
// own email address on the list. One file per index, so pull requests that add journey areas never edit the same
// file; see support/scratch-setup.ts.
import { test as setup } from "../support/journey";
import { signInScratchAndSave, signInScratchDesktopAndSave } from "../support/scratch-setup";

setup("scratch 18", async ({ page }) => {
  await signInScratchAndSave(page, 18);
});

setup("scratch 18 desktop", async ({ page }) => {
  await signInScratchDesktopAndSave(page, 18);
});
