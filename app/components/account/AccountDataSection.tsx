import { Card } from "~/components/ouro/card/card";
import { useEffect, useMemo, useRef, useState } from "react";
import { Form as RouterForm, useLocation } from "react-router";
import { Download } from "lucide-react";
import { Button } from "~/components/ouro/button/button";
import { Form } from "~/components/ouro/form/form";
import { formErrors as bindFormErrors } from "~/lib/ouro/form-answer";
import { TextField } from "~/components/ouro/text-field/text-field";
import { Link } from "~/components/ouro/link/link";
import { Text } from "~/components/ouro/text/text";

import { asksForDownload, takeDownloadRequest } from "~/lib/account-download";
import { clearCookProgressCache } from "~/lib/cook-session-sync";
import { AFTER_ACTION_MS, announce } from "~/lib/ouro/announce";
import { claim } from "~/lib/ouro/claims";

export interface AccountDataSectionProps {
  username: string;
  hasPassword: boolean;
  /** The result of the last deleteAccount submission, if it failed. */
  deleteError?: { error?: string; message?: string } | null;
  /** Open the deletion form on first render (Storybook). */
  defaultOpen?: boolean;
}

// Which field a failed deletion's message belongs on; any other failure is about the whole form.
const DELETE_ERROR_FIELDS: Record<string, string> = {
  confirmation_mismatch: "confirmUsername",
  password_incorrect: "password",
  password_required: "password",
};

// The page can't see whether the browser got the file, so it says what to do when it didn't.
const DOWNLOAD_ASKED = "If your download didn't start by itself, press Download my data.";

// "Your data": download everything as JSON, or delete the account. Deleting asks for the username
// typed back and, for an account with a password, that password; an account without one needs a
// recent sign-in, so its form offers "Sign in again".
export function AccountDataSection({ username, hasPassword, deleteError, defaultOpen = false }: AccountDataSectionProps) {
  const [isDeleting, setIsDeleting] = useState(defaultOpen || Boolean(deleteError));
  const [typedUsername, setTypedUsername] = useState("");
  const downloadLink = useRef<HTMLAnchorElement>(null);
  const { search } = useLocation();

  useEffect(() => {
    if (!takeDownloadRequest(search)) return;
    downloadLink.current?.click();
    // Arriving makes a screen reader say the page's title and this section first.
    announce(DOWNLOAD_ASKED, { delayMs: AFTER_ACTION_MS });
  }, [search]);

  const needsFreshSignIn = deleteError?.error === "recent_sign_in_required";
  const formErrors = useMemo(() => {
    if (!deleteError?.message) return bindFormErrors(deleteError);
    // An account without a password has no password field to put the message on.
    const field = DELETE_ERROR_FIELDS[deleteError.error ?? ""];
    return bindFormErrors(deleteError, { [field && (field !== "password" || hasPassword) ? field : "form"]: deleteError.message });
  }, [deleteError, hasPassword]);

  return (
    <div id="delete-account">
      <Card as="section" id="your-data" headingLevel={2} stackBelow="sm" className="my-4" data-testid="account-data-section" title="Your data">
        <Text tone="muted">
          Download everything you've put into Spoonjoy: your recipes with their steps and ingredients, cookbooks,
          saved recipes, meal plan, shopping list, cooks and photo links, as one JSON file.
        </Text>
        <div className="mt-3">
          <Button ref={downloadLink} href="/account/export" variant="outline" tone="secondary" reloadDocument download>
            <Download data-slot="icon" className="size-4" />
            Download my data
          </Button>
          {asksForDownload(search) ? <Text tone="muted" size="sm" className="mt-2">{DOWNLOAD_ASKED}</Text> : null}
        </div>

        <div className="mt-6 border-t border-[var(--sj-border)] pt-4" data-testid="delete-account">
          <Text tone="default">Delete account</Text>
          <Text tone="muted" size="sm" className="mt-1">
            {claim("Permanently deletes your account, recipes, cookbooks, shopping list, cooks and photos, and signs out every app and agent you connected.", { source: { test: "test/lib/account-deletion.server.test.ts::deleteAccount > removes the account and everything only it used, and keeps what other cooks built on" }, verify: [{ testExists: "test/lib/account-deletion.server.test.ts::deleteAccount > removes the account and everything only it used, and keeps what other cooks built on" }] })} Recipes other cooks forked, saved or cooked stay up,
            credited to a “Deleted chef” placeholder; their forks stay theirs. This can't be undone, so download your data first if you want a copy.
          </Text>
          <p className="m-0 text-sm/6">
            <Link href="/privacy#deletion">What gets deleted</Link>
          </p>
          {isDeleting ? (
            <Form
              method="post"
              errors={formErrors}
              render={<RouterForm />}
              className="mt-4 gap-4"
              data-keep-typing="off"
              onSubmit={clearCookProgressCache}
            >
              <input type="hidden" name="intent" value="deleteAccount" />
              <TextField
                label={`Type your username, ${username}, to confirm`}
                name="confirmUsername"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                value={typedUsername}
                onChange={(event) => setTypedUsername(event.target.value)}
              />
              {hasPassword ? (
                <TextField label="Current password" type="password" name="password" autoComplete="current-password" />
              ) : needsFreshSignIn ? null : (
                // Neutral guidance before any attempt; a failed attempt's message replaces it.
                <Text tone="muted" size="sm">
                  {claim("Your account has no password, so you need to have signed in within the last 10 minutes.", { source: { test: "test/routes/account-settings-deletion.test.tsx::Account settings - delete account > lets a passwordless account delete only within ten minutes of signing in" }, verify: [{ testExists: "test/routes/account-settings-deletion.test.tsx::Account settings - delete account > lets a passwordless account delete only within ten minutes of signing in" }, { fileLine: "app/lib/account-reauthentication.server.ts", pattern: "^export const RECENT_SIGN_IN_WINDOW_MS = 10 \\* 60 \\* 1000;$" }] })} If it has
                  been longer, sign in again first.
                </Text>
              )}
              <div className="flex flex-wrap gap-3">
                <Button type="submit" variant="soft" tone="destructive" disabled={typedUsername.trim() !== username}>
                  Delete my account
                </Button>
                <Button type="button" variant="outline" tone="secondary" onClick={() => setIsDeleting(false)}>
                  Cancel
                </Button>
              </div>
            </Form>
          ) : (
            <div className="mt-3">
              <Button type="button" variant="soft" tone="destructive" onClick={() => setIsDeleting(true)}>
                Delete account…
              </Button>
            </div>
          )}
          {isDeleting && !hasPassword ? (
            <RouterForm method="post" className="mt-3">
              <input type="hidden" name="intent" value="reauthenticate" />
              <Button type="submit" variant="outline" tone="secondary">
                Sign in again
              </Button>
            </RouterForm>
          ) : null}
        </div>
      </Card>
    </div>
  );
}
