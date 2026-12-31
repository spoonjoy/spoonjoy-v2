// What a person has after opening the "Download my data" address signed out and getting in.
import { readFile } from "node:fs/promises";
import type { Download, Page } from "@playwright/test";
import { expect } from "./journey";

export async function expectAccountFile(download: Download, username: string) {
  expect(download.suggestedFilename()).toMatch(/^spoonjoy-.+-\d{4}-\d{2}-\d{2}\.json$/);
  const exported = JSON.parse(await readFile(await download.path(), "utf8"));
  expect(exported.account.username).toBe(username);
}

export async function expectSettled(page: Page) {
  await expect(page).toHaveURL(/\/account\/settings\?section=your-data&download=[0-9a-f-]+#your-data$/);
  await expect(page.getByRole("heading", { level: 1, name: "Account settings", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Download my data", exact: true })).toBeVisible();
}
