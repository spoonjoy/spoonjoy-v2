import type { Page } from "@playwright/test";
import { signUpCode, waitForCapturedMail } from "./captured-mail";
import { requiredLabel } from "./forms";
import { fillSecret, type createDisposableJourneyUser } from "./secret";

/** Fills in the open sign-up page and submits it, which mails a code. */
export async function submitSignUp(page: Page, user: ReturnType<typeof createDisposableJourneyUser>): Promise<void> {
  await page.getByLabel(requiredLabel("Email"), { exact: true }).fill(user.email);
  await page.getByLabel(requiredLabel("Username"), { exact: true }).fill(user.username);
  await fillSecret(page.getByLabel(requiredLabel("Password"), { exact: true }), user.password);
  await fillSecret(page.getByLabel(requiredLabel("Confirm password"), { exact: true }), user.password);
  await page.getByRole("button", { name: "Sign up", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: "Check your email", exact: true }).waitFor();
}

/** Types the code mailed to this address and makes the account. */
export async function enterMailedCode(page: Page, email: string): Promise<void> {
  const mail = await waitForCapturedMail(email, "verify_email");
  await page.getByLabel(requiredLabel("Code"), { exact: true }).fill(signUpCode(mail.text));
  await page.getByRole("button", { name: "Create account", exact: true }).click();
}
