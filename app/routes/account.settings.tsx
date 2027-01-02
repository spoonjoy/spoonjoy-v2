import { Card } from "~/components/ouro/card/card";
import type { Route } from "./+types/account.settings";
import { data, useLoaderData, useActionData, useRevalidator, useFetcher, Form as RouterForm } from "react-router";
import { useState, useEffect, useMemo } from "react";
import {
  handleAccountSettingsAction,
  loadAccountSettings,
  type AccountSettingsActionResponse,
  type AccountSettingsActionResult,
  type AccountSettingsLoaderData,
} from "~/lib/account-settings.server";
import { House, LogOut } from "lucide-react";
import { Text } from "~/components/ouro/text/text";
import { Button } from "~/components/ouro/button/button";
import { Link } from "~/components/ouro/link/link";
import { Alert } from "~/components/ouro/alert/alert";
import { InstallPrompt } from "~/components/ouro/install-prompt/install-prompt";
import { CodeBlock } from "~/components/ouro/code-block/code-block";
import { RadioGroup } from "~/components/ouro/radio-group/radio-group";
import { controls } from "../../actions/generated/web";
import { isSelfHosted, isServerAdmin } from "~/lib/server-access.server";
import { d1ReadBatch, requestD1, type D1ReadDatabase } from "~/lib/d1-read.server";
import { Checkbox } from "~/components/ouro/checkbox/checkbox";
import { Form } from "~/components/ouro/form/form";
import { TextField } from "~/components/ouro/text-field/text-field";
import { useKeptAnswer } from "~/hooks/use-kept-answer";
import { useAnswerWriteToken } from "~/hooks/use-write-token";
import { useFormErrors, useIntentAnswer } from "~/hooks/use-form-errors";
import { OAuthError } from "~/components/oauth";
import { NotificationsSection } from "~/components/notifications-section";
import { AddPasskeyButton } from "~/components/auth/AddPasskeyButton";
import { ProfilePhotoField } from "~/components/account/ProfilePhotoField";
import { AccountDataSection } from "~/components/account/AccountDataSection";
import { UsageCountsSwitch } from "~/components/account/UsageCountsSwitch";
import { CookbookPage } from "~/components/cookbook/page";
import { PageHeader } from "~/components/ouro/page-header/page-header";
import { LogOutButton } from "~/components/navigation/log-out-button";
import { BlockedChefsSection, type BlockedChefRow } from "~/components/moderation/BlockedChefsSection";
import { useSectionFocus } from "~/hooks/use-section-focus";
import { listBlockedChefs } from "~/lib/moderation.server";
import { getRequestDb } from "~/lib/route-platform.server";
import { usageCountsOnIn } from "~/domains/platform";
import { tellSenderOutcome } from "~/domains/community-and-federation";
import { RecipeVisibilityDefaultSection } from "~/components/account/RecipeVisibilityDefaultSection";
import { newRecipeVisibility, type RecipeVisibility } from "~/domains/kitchen";
import { claim } from "~/lib/ouro/claims";
import { remainingSignInMethods } from "~/lib/sign-in-methods";
import { pageAfterSave } from "~/lib/page-after-save.server";
import { keepPageWhenReloadFails, usePageForOneTimeResult } from "~/lib/quiet-reload";
import { saveOnOneTimePage } from "~/lib/one-time-save";
import { useCurrentAnswer } from "~/hooks/use-current-answer";
import { useLatestAnswer, useOneTimeAnswer, type OneTimeValue } from "~/lib/one-time-value";

// The sections a `?section=` link can open at (the apps link to delete-account).
const SETTINGS_SECTIONS = ["delete-account", "blocked-chefs", "user-info", "your-data"] as const;

export function meta({}: Route.MetaArgs) {
  return [
    { title: "Account settings - Spoonjoy" },
    { name: "description", content: "Manage your Spoonjoy account settings." },
  ];
}

type BlockedChefsAndDefault = { blockedChefs: BlockedChefRow[]; storedVisibilityDefault: string | null | undefined };

async function blockedChefsAndDefaultFromD1(d1: D1ReadDatabase, userId: string): Promise<BlockedChefsAndDefault> {
  const [blocked, users] = await d1ReadBatch(d1, [
    [`SELECT u."id", u."username" FROM "ChefBlock" b JOIN "User" u ON u."id" = b."blockedId"
      WHERE b."blockerId" = ? ORDER BY b."createdAt" DESC`, userId],
    [`SELECT "defaultRecipeVisibility" FROM "User" WHERE "id" = ?`, userId],
  ]);
  return {
    blockedChefs: blocked!.map((row) => ({ id: String(row.id), username: String(row.username) })),
    storedVisibilityDefault: users![0]?.defaultRecipeVisibility as string | null | undefined,
  };
}

async function blockedChefsAndDefaultOnPrisma(db: Awaited<ReturnType<typeof getRequestDb>>, userId: string): Promise<BlockedChefsAndDefault> {
  const [blocked, user] = await Promise.all([
    listBlockedChefs(db, userId),
    db.user.findUnique({ where: { id: userId }, select: { defaultRecipeVisibility: true } }),
  ]);
  return {
    blockedChefs: blocked.map(({ chef }) => ({ id: chef.id, username: chef.username })),
    storedVisibilityDefault: user?.defaultRecipeVisibility,
  };
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const settings = await loadAccountSettings({ request, context });
  const env = context.cloudflare?.env;
  // On the Worker the blocked chefs and the recipe default come from D1 too, so the page builds no Prisma client
  // unless it is a self-hosted server asking who its admin is. On merge-group run 45528383350 a wedged Prisma engine
  // failed /account/settings with every other Prisma page in its isolate.
  const d1 = requestD1(context);
  const { blockedChefs, storedVisibilityDefault } = d1
    ? await blockedChefsAndDefaultFromD1(d1, settings.user.id)
    : await blockedChefsAndDefaultOnPrisma(await getRequestDb(context), settings.user.id);
  return {
    ...settings,
    blockedChefs,
    // The cook's default for new recipes.
    recipeVisibilityDefault: newRecipeVisibility(null, storedVisibilityDefault),
    // A self-hosted server's admin gets a way to its settings (app/routes/account.server-settings.tsx).
    viewerId: settings.user.id,
    serverAdmin: isSelfHosted(env) && (await isServerAdmin(await getRequestDb(context), env, settings.user.id)),
    // Null on a self-hosted server, whose pages are built without usage counts.
    usageCountsOn: isSelfHosted(env) ? null : usageCountsOnIn(request.headers.get("Cookie")),
  };
}

type PageData = Awaited<ReturnType<typeof loader>>;

const newTokenIn = ({ token, viewerId }: AccountSettingsActionResult): OneTimeValue => ({ id: token!.id, label: "Token", value: token!.secret, account: viewerId });

export function clientAction(args: Route.ClientActionArgs) {
  return tellSenderOutcome(args, () => saveOnOneTimePage<AccountSettingsActionResult, PageData>(args, {
    valueIn: (answer) => (answer.token ? newTokenIn(answer) : undefined),
    // Newest first, as the page lists them. One press sent twice makes one token.
    saved: ({ credential }, shown) => ({
      ...shown,
      user: { ...shown.user, apiCredentials: [credential!, ...shown.user.apiCredentials!.filter(({ id }) => id !== credential!.id)] },
    }),
    ends(form) {
      const intent = form.get("intent");
      if (intent === "revokeApiCredential") return String(form.get("credentialId"));
      return intent === "signOutEverywhere" || (intent === "changePassword" && form.has("revokeConnections")) ? "all" : undefined;
    },
    // A busy database may have saved it, and a token that isn't there was revoked before.
    changedNothing: ({ error }) => Boolean(error) && error !== "temporarily_unavailable" && error !== "credential_not_found",
    ended: ({ success, error, alreadyChanged }) => (success && !alreadyChanged) || error === "credential_not_found",
  }));
}

export function clientLoader(args: Route.ClientLoaderArgs) {
  return keepPageWhenReloadFails<PageData>(args, ({ user }) => user.apiCredentials!.map(({ id }) => id));
}

export async function action(args: Route.ActionArgs): Promise<AccountSettingsActionResponse> {
  const { request, context } = args;
  const answer = await handleAccountSettingsAction({ request, context });
  // A new token's answer holds its secret, which shows once.
  if (!("data" in answer) || !answer.data.token) return answer;
  return data({ ...answer.data, page: await pageAfterSave(() => loader(args), args) }, answer.init!);
}

const OAUTH_PROVIDERS = ["google", "github", "apple"] as const;

function capitalizeProvider(provider: string): string {
  return provider.charAt(0).toUpperCase() + provider.slice(1);
}

// UTC so the rendered date is stable regardless of where the worker (or test
// runner) executes.
function formatPasskeyDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

// The action answers every form on the page with one fieldErrors object. Each form takes the
// errors for its own fields.
const USER_INFO_FIELDS = ["email", "username", "currentPassword"] as const;
const NEW_PASSWORD_FIELDS = ["newPassword"] as const;
const USER_INFO_INTENTS = ["updateUserInfo"] as const;
const DELETE_INTENTS = ["deleteAccount"] as const;
const REMOVE_PASSWORD_FIELDS = ["currentPassword"] as const;

// What a token made here is for, in the cook's words. The action gives each its scopes and expiry.
const TOKEN_PURPOSES = [
  {
    value: "move",
    label: "Moving my kitchen to another Spoonjoy",
    description: `Reads your account and your whole kitchen, and changes nothing. ${claim("Works for 7 days.", { source: { test: "test/routes/account-settings.test.tsx::Account Settings Route > action - API and app access > makes a read-only token for moving the kitchen, for a week, and answers its secret once" }, verify: [{ testExists: "test/routes/account-settings.test.tsx::Account Settings Route > action - API and app access > makes a read-only token for moving the kitchen, for a week, and answers its secret once" }] })}`,
  },
  {
    value: "program",
    label: "A program or agent using my kitchen",
    description: `Reads your recipes, cookbooks and account, and can change your shopping list, but not your recipes, account or tokens. ${claim("Works for 90 days.", { source: { test: "test/routes/account-settings.test.tsx::Account Settings Route > action - API and app access > makes a program token that reads the kitchen and changes only the shopping list, for 90 days, named as the cook asks" }, verify: [{ testExists: "test/routes/account-settings.test.tsx::Account Settings Route > action - API and app access > makes a program token that reads the kitchen and changes only the shopping list, for 90 days, named as the cook asks" }] })}`,
  },
];

export default function AccountSettings() {
  usePageForOneTimeResult();
  const { user, oauthError, notifications, blockedChefs = [], serverAdmin = false, recipeVisibilityDefault, usageCountsOn = null } = useLoaderData<
    AccountSettingsLoaderData & {
      blockedChefs?: BlockedChefRow[];
      serverAdmin?: boolean;
      recipeVisibilityDefault: RecipeVisibility;
      usageCountsOn?: boolean | null;
    }
  >();
  useSectionFocus(SETTINGS_SECTIONS);
  // Each form's answer shows until another save ends, so the page says one outcome at a time.
  const answered = useActionData<AccountSettingsActionResult>();
  const actionData = useLatestAnswer(answered);
  const [openedWith] = useState(answered);
  const initialActionData = useLatestAnswer(openedWith);
  const userInfoAnswer = useLatestAnswer(useIntentAnswer(answered, USER_INFO_INTENTS));
  const passwordFetcher = useFetcher<AccountSettingsActionResult>();
  const tokenFetcher = useFetcher<AccountSettingsActionResult>();
  // Without JavaScript the form posts as a page, so its answer arrives as the page's action data.
  // A new token's secret stays while a later request is lost.
  const tokenAnswer = useKeptAnswer(tokenFetcher.data) ?? (answered?.intent === "createApiToken" ? answered : undefined);
  const tokenFormToken = useAnswerWriteToken(tokenFetcher.data, tokenFetcher.data?.success === true);
  const tokenRefusal = useCurrentAnswer(tokenAnswer, tokenFetcher.state !== "idle");
  const [lastMade, setLastMade] = useState("none");
  const madeId = tokenFetcher.data?.token?.id;
  if (madeId && madeId !== lastMade) setLastMade(madeId);
  const [passwordBaseline, setPasswordBaseline] = useState(openedWith);
  const passwordAnswer = useLatestAnswer(passwordFetcher.data);
  const passwordData = useLatestAnswer(passwordFetcher.data ?? passwordBaseline);
  const deleteAnswer = useLatestAnswer(useIntentAnswer(answered, DELETE_INTENTS));
  // Remove password posts through the password fetcher too, so its success shows in the Password
  // section like Set password's, and its refusals show inside its confirmation.
  const removePasswordRefusal = passwordData?.intent === "removePassword" && passwordData.success === false ? passwordData : undefined;
  const removePasswordErrors = useFormErrors(
    removePasswordRefusal?.error === "invalid_current_password"
      ? { currentPassword: removePasswordRefusal.message }
      : { general: removePasswordRefusal?.message },
    REMOVE_PASSWORD_FIELDS,
    passwordAnswer,
  );
  const removePasswordNeedsFreshSignIn = removePasswordRefusal?.error === "recent_sign_in_required";
  const userInfoErrors = useFormErrors((userInfoAnswer ?? initialActionData)?.fieldErrors, USER_INFO_FIELDS, userInfoAnswer);
  const newPasswordErrors = useFormErrors({
    ...passwordData?.fieldErrors,
    general: passwordData?.success === false && !passwordData.fieldErrors && passwordData.intent !== "removePassword"
      ? passwordData.message
      : undefined,
  }, NEW_PASSWORD_FIELDS, passwordAnswer);
  const revalidator = useRevalidator();
  const [isEditing, setIsEditing] = useState(false);
  const [unlinkingProvider, setUnlinkingProvider] = useState<string | null>(null);
  const [removingPasskeyId, setRemovingPasskeyId] = useState<string | null>(null);
  const [renamingPasskeyId, setRenamingPasskeyId] = useState<string | null>(null);
  const [passwordFormState, setPasswordFormState] = useState<"idle" | "change" | "set" | "removeConfirm">(
    // Initial progressive-post errors are display only, never client acceptance authority.
    initialActionData?.fieldErrors?.newPassword ? (user.hasPassword ? "change" : "set") : "idle",
  );
  const [isConfirmingSignOutEverywhere, setIsConfirmingSignOutEverywhere] = useState(false);
  const apiCredentials = user.apiCredentials ?? [];
  // A new token's secret shows only while the token still works: revoking it, or signing out
  // everywhere, takes it off the list and so off the screen.
  const newToken = useOneTimeAnswer(tokenAnswer?.token ? tokenAnswer : undefined, newTokenIn, apiCredentials.map(({ id }) => id))?.token;
  const oauthConnections = user.oauthConnections ?? [];

  // Restore form state when there are field errors (e.g., after form submission fails), and
  // close a form once its submission succeeds; the banner below confirms it.
  useEffect(() => {
    if (actionData?.fieldErrors?.email || actionData?.fieldErrors?.username || actionData?.fieldErrors?.currentPassword) {
      setIsEditing(true);
    }
    if (actionData?.success && actionData.intent === "updateUserInfo") {
      setIsEditing(false);
    }
  }, [actionData, user.hasPassword]);

  useEffect(() => {
    if (passwordAnswer?.success) setPasswordFormState("idle");
  }, [passwordAnswer]);

  const openPasswordForm = (mode: "change" | "set" | "removeConfirm") => {
    passwordFetcher.reset();
    setPasswordBaseline(undefined);
    setPasswordFormState(mode);
  };
  const cancelPasswordForm = () => {
    // Router owns cancellation and drops the response; no submit counter or guessed receipt.
    passwordFetcher.reset();
    setPasswordBaseline(undefined);
    setPasswordFormState("idle");
  };

  const linkedProviders = useMemo(() => new Set(user.oauthAccounts.map((a) => a.provider)), [user.oauthAccounts]);

  // Determine if user can unlink OAuth (keeps a password, another OAuth
  // provider, or an enrolled passkey as a way back in).
  const canUnlinkOAuth =
    user.hasPassword || user.oauthAccounts.length > 1 || user.passkeys.length > 0;

  // Determine if user can remove password (a linked OAuth account or an
  // enrolled passkey keeps them able to sign in).
  const canRemovePassword = user.oauthAccounts.length > 0 || user.passkeys.length > 0;

  // A passkey can be removed only if the user keeps another way to sign in:
  // a password, a linked OAuth account, or at least one other passkey.
  const canRemovePasskey =
    user.hasPassword || user.oauthAccounts.length > 0 || user.passkeys.length > 1;

  return (
    <CookbookPage>
      <div className="mx-auto max-w-4xl">
      <PageHeader
        eyebrow="Kitchen identity"
        title="Account settings"
        actions={(
          // Desktop reaches households and logs out from its top navigation; a phone does both here.
          // Log out is a plain form post, so it works before the page hydrates and the next page loads fresh.
          <div className="flex flex-wrap items-center gap-2 lg:hidden">
            <Button href="/households" variant="outline" tone="secondary">
              <House data-slot="icon" className="size-4" />
              Households
            </Button>
            <LogOutButton variant="outline" tone="secondary">
              <LogOut data-slot="icon" className="size-4" />
              Log out
            </LogOutButton>
          </div>
        )}
        size="lg"
        divider
        description="Keep your chef profile, sign-in methods, and photo ready for family, guests, and agents."
      />

      <OAuthError error={oauthError} className="mt-4" />

      {/* Success/Error Messages (only show global banner when there are no field-level errors; a
          photo upload's error shows next to the photo instead) */}
      {actionData?.message && !actionData?.fieldErrors && actionData.intent !== "uploadPhoto" && actionData.intent !== "deleteAccount" && actionData.intent !== "createApiToken" && (
        <div
          role={actionData.success ? "status" : "alert"}
          className={`mt-4 border-y py-4 ${
            actionData.success
              ? "border-[var(--sj-border-strong)] bg-[color-mix(in_srgb,var(--sj-action)_10%,var(--sj-panel-solid))] text-[var(--sj-ink)]"
              : "border-[var(--sj-tomato)] bg-[color-mix(in_srgb,var(--sj-tomato)_10%,var(--sj-panel-solid))] text-[var(--sj-tomato)]"
          }`}
        >
          {actionData.message}
        </div>
      )}

      {/* User Info Section (the anchor brings a chef back here after "Sign in again") */}
      <div id="user-info">
      <Card as="section" headingLevel={2} stackBelow="sm" className="my-4"
        data-testid="user-info-section"
        title="User information"
        action={!isEditing ? (
            <Button variant="outline" tone="secondary" onClick={() => setIsEditing(true)}>
              Edit
            </Button>
        ) : null}
      >
        <Text tone="muted">The email and username attached to your kitchen.</Text>
        {isEditing ? (
          <Form method="post" errors={userInfoErrors} render={<RouterForm />} className="mt-4 gap-4">
            <input type="hidden" name="intent" value="updateUserInfo" />
            <TextField label="Email" type="email" name="email" defaultValue={user.email} />
            <TextField label="Username" name="username" defaultValue={user.username} />
            {/* Changing the email needs proof it's the owner: the password, or for an account
                without one, a recent sign-in. A username-only save needs neither. */}
            {user.hasPassword ? (
              <TextField
                label="Current password"
                description="Needed only to change your email."
                type="password"
                name="currentPassword"
                autoComplete="current-password"
              />
            ) : (
              <Text tone="muted" size="sm" className="leading-6">
                {claim("To change your email, you need to have signed in within the last 10 minutes.", { source: { test: "test/routes/account-settings-email-reauth.test.tsx::Account settings - email change needs owner proof > lets a passwordless account change its email only within ten minutes of signing in" }, verify: [{ testExists: "test/routes/account-settings-email-reauth.test.tsx::Account settings - email change needs owner proof > lets a passwordless account change its email only within ten minutes of signing in" }, { fileLine: "app/lib/account-reauthentication.server.ts", pattern: "^export const RECENT_SIGN_IN_WINDOW_MS = 10 \\* 60 \\* 1000;$" }] })} If it has been longer,
                sign in again first.
              </Text>
            )}
            <div className="flex flex-wrap gap-3">
              <Button type="submit">
                Save
              </Button>
              <Button type="button" variant="outline" tone="secondary" onClick={() => setIsEditing(false)}>
                Cancel
              </Button>
            </div>
          </Form>
        ) : null}
        {isEditing && !user.hasPassword ? (
          <RouterForm method="post" className="mt-3">
            <input type="hidden" name="intent" value="reauthenticate" />
            <input type="hidden" name="for" value="email" />
            <Button type="submit" variant="outline" tone="secondary">
              Sign in again
            </Button>
          </RouterForm>
        ) : null}
        {!isEditing && (
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div className="min-w-0 border-y border-[var(--sj-border)] py-4"><Text tone="muted" className="[overflow-wrap:anywhere]">
              <span className="font-sj-ui block text-xs font-semibold uppercase tracking-[0.16em] text-[var(--sj-ink-soft)]">Email</span>
              {user.email}
            </Text></div>
            <div className="min-w-0 border-y border-[var(--sj-border)] py-4"><Text tone="muted" className="[overflow-wrap:anywhere]">
              <span className="font-sj-ui block text-xs font-semibold uppercase tracking-[0.16em] text-[var(--sj-ink-soft)]">Username</span>
              {user.username}
            </Text></div>
          </div>
        )}
      </Card>
      </div>

      {/* Profile Photo Section */}
      <Card as="section" headingLevel={2} stackBelow="sm" className="my-4" data-testid="profile-photo-section" title="Profile photo">
        <Text tone="muted" className="mt-1">Make your kitchen feel human before anyone reads a recipe.</Text>
        <ProfilePhotoField photoUrl={user.photoUrl} />
      </Card>

      {/* OAuth Providers Section */}
      <Card as="section" headingLevel={2} stackBelow="sm" className="my-4" data-testid="oauth-providers-section" title="Connected accounts">
        <Text tone="muted" className="mt-1">Use OAuth when it helps, but never make it the only way in unless you choose to.</Text>

        {/* Warning when can't unlink */}
        {!canUnlinkOAuth && user.oauthAccounts.length > 0 && (
          <p className="text-base/6 text-[var(--sj-ink-soft)] mt-3 border-y border-[var(--sj-brass)] bg-[color-mix(in_srgb,var(--sj-brass)_12%,var(--sj-panel-solid))] py-3 text-sm text-[var(--sj-brass)]">
            You cannot unlink your OAuth provider because it is your only authentication method. Please set a password first.
          </p>
        )}

        <div className="mt-4 space-y-4">
          {/* A self-hosted server's own OpenID Connect provider (provider "oidc:<issuer>"). */}
          {user.oauthAccounts.filter((account) => account.provider.startsWith("oidc:")).map((account) => (
            <div
              key={account.provider}
              data-testid="single-sign-on-account"
              className="flex flex-col gap-1 border-b border-[var(--sj-border)] py-4"
            >
              <Text tone="default"><strong className="font-medium">Single sign-on</strong></Text>
              <Text tone="muted" size="sm">{account.providerUsername}</Text>
            </div>
          ))}
          {OAUTH_PROVIDERS.map((provider) => {
            const account = user.oauthAccounts.find((a) => a.provider === provider);
            const isLinked = linkedProviders.has(provider);
            const isShowingUnlinkConfirm = unlinkingProvider === provider;

            return (
              <div
                key={provider}
                className="flex flex-col gap-3 border-b border-[var(--sj-border)] py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  {isLinked ? (
                    <>
                      {/* Only show provider name label if username doesn't contain it */}
                      {/* This avoids duplicate regex matches in tests */}
                      {!account!.providerUsername.toLowerCase().includes(provider) && (
                        <Text tone="default"><strong className="font-medium">
                          {capitalizeProvider(provider)}
                        </strong></Text>
                      )}
                      <Text tone="muted" size="sm">{account!.providerUsername}</Text>
                    </>
                  ) : (
                    <Text tone="default"><strong className="font-medium">
                      {capitalizeProvider(provider)}
                    </strong></Text>
                  )}
                </div>
                {isLinked ? (
                  isShowingUnlinkConfirm ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Text tone="muted" size="sm">Are you sure?</Text>
                      <RouterForm method="post" className="inline">
                        <input type="hidden" name="intent" value="unlinkOAuth" />
                        <input type="hidden" name="provider" value={provider} />
                        <Button
                          type="submit"
                          variant="soft" tone="destructive"
                          aria-label={`Confirm unlink ${capitalizeProvider(provider)}`}
                        >
                          Confirm
                        </Button>
                      </RouterForm>
                      <Button
                        type="button"
                        variant="outline" tone="secondary"
                        onClick={() => setUnlinkingProvider(null)}
                      >
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      variant="outline" tone="secondary"
                      aria-label={`Unlink ${capitalizeProvider(provider)}`}
                      disabled={!canUnlinkOAuth}
                      onClick={() => setUnlinkingProvider(provider)}
                    >
                      Unlink
                    </Button>
                  )
                ) : (
                  <RouterForm method="post">
                    <input type="hidden" name="intent" value="linkOAuth" />
                    <input type="hidden" name="provider" value={provider} />
                    <Button
                      type="submit"
                      variant="outline" tone="secondary"
                      aria-label={`Link ${capitalizeProvider(provider)}`}
                    >
                      Link
                    </Button>
                  </RouterForm>
                )}
              </div>
            );
          })}
        </div>
      </Card>

      <Card as="section" headingLevel={2} stackBelow="sm" className="my-4" data-testid="api-access-section" title="API and app access">
        <Text tone="muted" className="mt-1">
          Make a token for a program or another Spoonjoy, and revoke personal, delegated, and OAuth app access
          without exposing token secrets.
        </Text>

        {/* Keyed on the last token it made, so the form starts empty again after each one, and only then. */}
        <tokenFetcher.Form key={lastMade} method="post" className="mt-5 grid gap-4" data-testid="make-api-token">
          <input type="hidden" name="intent" value="createApiToken" />
          <input type="hidden" name="token" value={tokenFormToken} />
          <RadioGroup legend="What it's for" name="purpose" options={TOKEN_PURPOSES} defaultValue="move" />
          <TextField label="Name" name="name" description="So you can tell your tokens apart. Optional." autoComplete="off" />
          {/* Its own row, so the grid doesn't stretch the button across the form. */}
          <div>
            <Button
              type="submit"
              {...controls["create-api-token"].props}
              disabled={tokenFetcher.state !== "idle"}
            >
              Make token
            </Button>
          </div>
        </tokenFetcher.Form>
        {newToken ? (
          <div className="mt-4 space-y-3">
            <Alert tone="success" title={`${newToken.name} is ready`} description="Copy it now: Spoonjoy won't show it again." />
            <CodeBlock code={newToken.secret} title="Your new token" copyLabel="Copy token" wrap />
          </div>
        ) : null}
        {tokenRefusal?.success === false ? (
          <Alert
            tone="destructive"
            className="mt-4"
            title="No token made"
            description={tokenRefusal.message}
            action={tokenRefusal.error === "signed_out" ? <Link href="/login?redirectTo=%2Faccount%2Fsettings">Sign in again</Link> : undefined}
          />
        ) : null}

        <div className="mt-5 space-y-6">
          <div>
            <p className="text-base/6 text-[var(--sj-ink-soft)] font-sj-ui text-xs font-semibold uppercase tracking-[0.16em] text-[var(--sj-ink-soft)]">
              Bearer credentials
            </p>
            {apiCredentials.length > 0 ? (
              <div className="mt-2 space-y-3">
                {apiCredentials.map((credential) => (
                  <div
                    key={credential.id}
                    className="flex flex-col gap-3 border-b border-[var(--sj-border)] py-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <Text tone="default"><strong className="font-medium">{credential.name}</strong></Text>
                      <Text tone="muted" size="sm" className="break-words">
                        {credential.tokenPrefix}... · {credential.scopes.join(", ") || "No scopes"}
                      </Text>
                      <p className="text-base/6 text-[var(--sj-ink-soft)] text-xs">
                        Created {formatPasskeyDate(credential.createdAt)}
                        {credential.lastUsedAt ? ` · Last used ${formatPasskeyDate(credential.lastUsedAt)}` : ""}
                        {credential.expiresAt ? ` · Expires ${formatPasskeyDate(credential.expiresAt)}` : ""}
                      </p>
                    </div>
                    <RouterForm method="post">
                      <input type="hidden" name="intent" value="revokeApiCredential" />
                      <input type="hidden" name="credentialId" value={credential.id} />
                      <Button type="submit" variant="soft" tone="destructive" aria-label={`Revoke ${credential.name}`}>
                        Revoke
                      </Button>
                    </RouterForm>
                  </div>
                ))}
              </div>
            ) : (
              <Text tone="muted" size="sm" className="mt-2">No active bearer credentials.</Text>
            )}
          </div>

          <div>
            <p className="text-base/6 text-[var(--sj-ink-soft)] font-sj-ui text-xs font-semibold uppercase tracking-[0.16em] text-[var(--sj-ink-soft)]">
              OAuth app connections
            </p>
            {oauthConnections.length > 0 ? (
              <div className="mt-2 space-y-3">
                {oauthConnections.map((connection) => {
                  const appName = connection.clientName || connection.clientId;
                  return (
                    <div
                      key={`${connection.clientId}:${connection.issuer}:${connection.resource ?? ""}:${connection.connectionKeys.join(",")}`}
                      className="flex flex-col gap-3 border-b border-[var(--sj-border)] py-4 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <Text tone="default"><strong className="font-medium">{appName}</strong></Text>
                        <Text tone="muted" size="sm" className="break-words">
                          {connection.resource || "REST API"} · {connection.scopes.join(", ") || "No scopes"}
                        </Text>
                        <p className="text-base/6 text-[var(--sj-ink-soft)] break-words text-xs">Issued by {connection.issuer}</p>
                        <p className="text-base/6 text-[var(--sj-ink-soft)] text-xs">
                          Connected {formatPasskeyDate(connection.createdAt)} · {connection.refreshTokenCount} refresh token{connection.refreshTokenCount === 1 ? "" : "s"} · {connection.accessTokenCount} live access token{connection.accessTokenCount === 1 ? "" : "s"}
                        </p>
                      </div>
                      <RouterForm method="post">
                        <input type="hidden" name="intent" value="disconnectOAuthClient" />
                        <input type="hidden" name="clientId" value={connection.clientId} />
                        <input type="hidden" name="issuer" value={connection.issuer} />
                        <input type="hidden" name="resource" value={connection.resource ?? ""} />
                        {connection.connectionKeys.map((connectionKey) => (
                          <input key={connectionKey} type="hidden" name="connectionKey" value={connectionKey} />
                        ))}
                        <Button type="submit" variant="soft" tone="destructive" aria-label={`Disconnect ${appName} from ${connection.issuer}`}>
                          Disconnect
                        </Button>
                      </RouterForm>
                    </div>
                  );
                })}
              </div>
            ) : (
              <Text tone="muted" size="sm" className="mt-2">No active OAuth app connections.</Text>
            )}
          </div>
        </div>
      </Card>

      {/* Passkeys Section */}
      <Card as="section" headingLevel={2} stackBelow="sm" className="my-4" data-testid="passkeys-section" title="Passkeys">
        <Text tone="muted" className="mt-1">
          Sign in without a password using your device's biometrics or a security key.
        </Text>

        {!canRemovePasskey && user.passkeys.length > 0 && (
          <p className="text-base/6 text-[var(--sj-ink-soft)] mt-3 border-y border-[var(--sj-brass)] bg-[color-mix(in_srgb,var(--sj-brass)_12%,var(--sj-panel-solid))] py-3 text-sm text-[var(--sj-brass)]">
            This passkey is your only way to sign in. Add a password or another passkey before removing it.
          </p>
        )}

        {user.passkeys.length > 0 && (
          <div className="mt-4 space-y-4">
            {user.passkeys.map((passkey) => {
              const label = passkey.name || "Passkey";
              const isConfirming = removingPasskeyId === passkey.id;
              const isRenaming = renamingPasskeyId === passkey.id;

              return (
                <div
                  key={passkey.id}
                  className="flex flex-col gap-3 border-b border-[var(--sj-border)] py-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  {isRenaming ? (
                    <RouterForm method="post" className="flex w-full flex-col gap-3 sm:flex-row sm:items-end">
                      <input type="hidden" name="intent" value="renamePasskey" />
                      <input type="hidden" name="credentialId" value={passkey.id} />
                      <TextField
                        label="Passkey name"
                        name="name"
                        defaultValue={passkey.name ?? ""}
                        placeholder="e.g. MacBook Touch ID"
                        className="flex-1"
                      />
                      <div className="flex flex-wrap gap-2">
                        <Button type="submit">Save</Button>
                        <Button type="button" variant="outline" tone="secondary" onClick={() => setRenamingPasskeyId(null)}>
                          Cancel
                        </Button>
                      </div>
                    </RouterForm>
                  ) : (
                    <>
                      <div>
                        <Text tone="default"><strong className="font-medium">{label}</strong></Text>
                        {passkey.createdAt && (
                          <Text tone="muted" size="sm">Added {formatPasskeyDate(passkey.createdAt)}</Text>
                        )}
                      </div>
                      {isConfirming ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <Text tone="muted" size="sm">Are you sure?</Text>
                          <RouterForm method="post" className="inline">
                            <input type="hidden" name="intent" value="removePasskey" />
                            <input type="hidden" name="credentialId" value={passkey.id} />
                            <Button
                              type="submit"
                              variant="soft" tone="destructive"
                              aria-label={`Confirm remove ${label}`}
                            >
                              Confirm
                            </Button>
                          </RouterForm>
                          <Button type="button" variant="outline" tone="secondary" onClick={() => setRemovingPasskeyId(null)}>
                            Cancel
                          </Button>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            type="button"
                            variant="outline" tone="secondary"
                            aria-label={`Rename ${label}`}
                            onClick={() => setRenamingPasskeyId(passkey.id)}
                          >
                            Rename
                          </Button>
                          <Button
                            type="button"
                            variant="outline" tone="secondary"
                            aria-label={`Remove ${label}`}
                            disabled={!canRemovePasskey}
                            onClick={() => setRemovingPasskeyId(passkey.id)}
                          >
                            Remove
                          </Button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className="mt-4">
          <AddPasskeyButton onAdded={revalidator.revalidate} />
        </div>
      </Card>

      {/* Password Section (the anchor brings a chef back here after "Sign in again") */}
      <div id="password">
      <Card as="section" headingLevel={2} stackBelow="sm" className="my-4" data-testid="password-section" title="Password">
        <Text tone="muted" className="mt-1">A first-class fallback for any client, browser, or future importer.</Text>
        {passwordAnswer?.success && passwordAnswer.message ? (
          <div role="status" className="mt-4 text-sm text-[var(--sj-herb)]">{passwordAnswer.message}</div>
        ) : null}
        <div className="mt-4">
          {user.hasPassword ? (
            passwordFormState === "change" ? (
              <Form method="post" errors={newPasswordErrors} render={<passwordFetcher.Form />} className="gap-4">
                <input type="hidden" name="intent" value="changePassword" />
                <TextField label="Current password" type="password" name="currentPassword" autoComplete="current-password" />
                <TextField
                  label="New password"
                  description={claim("Must be at least 8 characters", { source: { test: "test/routes/account-settings-sessions.test.tsx::Account settings - revocable sessions > action - change password > refuses a new password under 8 characters and saves one of exactly 8, when changing or setting it" }, verify: [{ testExists: "test/routes/account-settings-sessions.test.tsx::Account settings - revocable sessions > action - change password > refuses a new password under 8 characters and saves one of exactly 8, when changing or setting it" }] })}
                  type="password"
                  name="newPassword"
                  autoComplete="new-password"
                />
                <TextField label="Confirm password" type="password" showPasswordLabel="Show confirmation" name="confirmPassword" autoComplete="new-password" />
                <input type="hidden" name="connectionsChoice" value="1" />
                <Checkbox
                  label="Also sign out other devices and disconnect apps, agents and API tokens"
                  description="Recommended if someone else may know your old password. You stay signed in here."
                  name="revokeConnections"
                  value="1"
                  defaultChecked
                />
                <div className="flex flex-wrap gap-3">
                  <Button type="submit" disabled={passwordFetcher.state !== "idle"} aria-busy={passwordFetcher.state !== "idle"}>
                    Change password
                  </Button>
                  <Button type="button" variant="outline" tone="secondary" onClick={cancelPasswordForm}>
                    Cancel
                  </Button>
                </div>
              </Form>
            ) : passwordFormState === "removeConfirm" ? (
              <div className="space-y-4">
                <Text tone="muted">
                  Are you sure you want to remove your password? You will only be able to sign in with{" "}
                  {remainingSignInMethods(user.oauthAccounts.map((account) => account.provider), user.passkeys.length > 0)}.
                </Text>
                <Form method="post" errors={removePasswordErrors} render={<passwordFetcher.Form />} className="gap-4">
                  <input type="hidden" name="intent" value="removePassword" />
                  <TextField
                    label="Current password"
                    description="Forgotten it? Leave this blank if you signed in within the last 10 minutes."
                    type="password"
                    name="currentPassword"
                    autoComplete="current-password"
                  />
                  <div className="flex flex-wrap gap-3">
                    <Button
                      type="submit"
                      variant="soft"
                      tone="destructive"
                      disabled={passwordFetcher.state !== "idle"}
                      aria-busy={passwordFetcher.state !== "idle"}
                    >
                      Confirm
                    </Button>
                    <Button type="button" variant="outline" tone="secondary" onClick={cancelPasswordForm}>
                      Cancel
                    </Button>
                  </div>
                </Form>
                {removePasswordNeedsFreshSignIn ? (
                  <RouterForm method="post">
                    <input type="hidden" name="intent" value="reauthenticate" />
                    <input type="hidden" name="for" value="password" />
                    <Button type="submit" variant="outline" tone="secondary">
                      Sign in again
                    </Button>
                  </RouterForm>
                ) : null}
              </div>
            ) : (
              <div className="flex flex-wrap gap-3">
                <Button type="button" variant="outline" tone="secondary" onClick={() => openPasswordForm("change")}>
                  Change password
                </Button>
                {canRemovePassword && (
                  <Button type="button" variant="soft" tone="destructive" onClick={() => openPasswordForm("removeConfirm")}>
                    Remove password
                  </Button>
                )}
              </div>
            )
          ) : (
            passwordFormState === "set" ? (
              <Form method="post" errors={newPasswordErrors} render={<passwordFetcher.Form />} className="gap-4">
                <input type="hidden" name="intent" value="setPassword" />
                <TextField
                  label="New password"
                  description={claim("Must be at least 8 characters", { source: { test: "test/routes/account-settings-sessions.test.tsx::Account settings - revocable sessions > action - change password > refuses a new password under 8 characters and saves one of exactly 8, when changing or setting it" }, verify: [{ testExists: "test/routes/account-settings-sessions.test.tsx::Account settings - revocable sessions > action - change password > refuses a new password under 8 characters and saves one of exactly 8, when changing or setting it" }] })}
                  type="password"
                  name="newPassword"
                  autoComplete="new-password"
                />
                <TextField label="Confirm password" type="password" showPasswordLabel="Show confirmation" name="confirmPassword" autoComplete="new-password" />
                <div className="flex flex-wrap gap-3">
                  <Button type="submit" disabled={passwordFetcher.state !== "idle"} aria-busy={passwordFetcher.state !== "idle"}>
                    Set password
                  </Button>
                  <Button type="button" variant="outline" tone="secondary" onClick={cancelPasswordForm}>
                    Cancel
                  </Button>
                </div>
              </Form>
            ) : (
              <div>
                <Text tone="muted" className="mb-4">
                  You don't have a password set. Set one to enable email/password login.
                </Text>
                <Button type="button" variant="outline" tone="secondary" onClick={() => openPasswordForm("set")}>
                  Set password
                </Button>
              </div>
            )
          )}
        </div>

        <div className="mt-6 border-t border-[var(--sj-border)] pt-4" data-testid="sign-out-everywhere">
          <Text tone="default"><strong className="font-medium">Sign out everywhere</strong></Text>
          <Text tone="muted" size="sm" className="mt-1">
            {claim("Signs you out of every other browser and device, including the Spoonjoy iPhone app, and disconnects every app, agent and API token, including Claude.", { source: { test: "test/routes/account-settings-sessions.test.tsx::Account settings - revocable sessions > bearer credentials > sign out everywhere revokes API tokens, agent tokens, OAuth and MCP connections, unused codes and approved agent requests" }, verify: [{ testExists: "test/routes/account-settings-sessions.test.tsx::Account settings - revocable sessions > bearer credentials > sign out everywhere revokes API tokens, agent tokens, OAuth and MCP connections, unused codes and approved agent requests" }, { testExists: "test/routes/account-settings-sessions.test.tsx::Account settings - revocable sessions > action - sign out everywhere > revokes every existing session and re-issues this browser's session at the new version" }] })} You stay signed in here; reconnect what you still use afterwards.
          </Text>
          {isConfirmingSignOutEverywhere ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Text tone="muted" size="sm">Are you sure?</Text>
              <RouterForm method="post" className="inline" onSubmit={() => setIsConfirmingSignOutEverywhere(false)}>
                <input type="hidden" name="intent" value="signOutEverywhere" />
                <Button type="submit" variant="soft" tone="destructive" aria-label="Confirm sign out everywhere">
                  Confirm
                </Button>
              </RouterForm>
              <Button type="button" variant="outline" tone="secondary" onClick={() => setIsConfirmingSignOutEverywhere(false)}>
                Cancel
              </Button>
            </div>
          ) : (
            <div className="mt-3">
              <Button type="button" variant="outline" tone="secondary" onClick={() => setIsConfirmingSignOutEverywhere(true)}>
                Sign out everywhere
              </Button>
            </div>
          )}
        </div>
      </Card>
      </div>

      <NotificationsSection
        initiallySubscribed={notifications.pushSubscribed}
        initialPreferences={notifications.preferences}
      />

      <InstallPrompt
        title="Install Spoonjoy"
        description="Add Spoonjoy to your home screen for faster access and a more native feel."
        storageKey="spoonjoy.pwa-install.dismissed-at"
        size="md"
        className="my-4"
      />

      <RecipeVisibilityDefaultSection value={recipeVisibilityDefault} />

      <BlockedChefsSection chefs={blockedChefs} />

      {serverAdmin ? (
        <Card as="section" headingLevel={2} stackBelow="sm" className="my-4" data-testid="server-settings-section" title="This server">
          <Text tone="muted" className="mt-1">You made this server's first account, so you decide who else can join it.</Text>
          <Link href="/account/server" className="mt-3 inline-block">Server settings</Link>
        </Card>
      ) : null}

      <AccountDataSection
        username={user.username}
        hasPassword={user.hasPassword}
        deleteError={deleteAnswer}
      />

      {usageCountsOn === null ? null : <UsageCountsSwitch initiallyOn={usageCountsOn} />}
      </div>
    </CookbookPage>
  );
}
