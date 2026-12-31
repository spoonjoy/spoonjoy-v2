import { requestD1 } from "~/lib/d1-read.server";
import { useState } from "react";
import { data, useFetcher, useLoaderData } from "react-router";
import type { Route } from "./+types/account.server-settings";
import { Button } from "~/components/ouro/button/button";
import { CopyButton } from "~/components/ouro/copy-button/copy-button";
import { ConfirmDialog } from "~/components/ouro/dialog/confirm-dialog";
import { Link } from "~/components/ouro/link/link";
import { LocalDate } from "~/components/ouro/local-date/local-date";
import { Text } from "~/components/ouro/text/text";
import { CookbookPage } from "~/components/cookbook/page";
import { PageHeader } from "~/components/ouro/page-header/page-header";
import { RadioGroup } from "~/components/ouro/radio-group/radio-group";
import { SectionHeader } from "~/components/ouro/section-header/section-header";
import { TextField } from "~/components/ouro/text-field/text-field";
import { captureException, resolvePostHogServerConfig } from "~/lib/analytics-server";
import { useAnswerWriteToken } from "~/hooks/use-write-token";
import { formWriteToken, idForWriteToken } from "~/lib/d1-write-retry.server";
import { getRequestDb } from "~/lib/route-platform.server";
import { requireUserId } from "~/lib/session.server";
import {
  createServerInvite,
  isServerAdmin,
  listServerInvites,
  revokeServerInvite,
  setSignupMode,
  signupMode,
} from "~/lib/server-access.server";
import { AI_PROVIDERS, serverAi, setServerAi, type AiProvider } from "~/lib/server-ai.server";
import { ServerBackupError, serverBackups, type BackupMade, type BackupRestored, type ServerBackup, type ServerBackups } from "~/lib/self-host-backups.server";
import { claim } from "~/lib/ouro/claims";
import { pageAfterSave } from "~/lib/page-after-save.server";
import { keepPageWhenReloadFails, usePageForOneTimeResult } from "~/lib/quiet-reload";
import { saveOnOneTimePage } from "~/lib/one-time-save";
import { useLatestAnswer, useOneTimeAnswer, type OneTimeValue } from "~/lib/one-time-value";

// A self-hosted server's own settings, for its admin (its first account) only: whether strangers
// may sign up, invite links that let one person sign up while they may not, which AI the server
// uses, and the server's backups. To anyone else, and on spoonjoy.app, the page does not exist.

export function meta(_args: Route.MetaArgs) {
  return [{ title: "Server settings - Spoonjoy" }, { name: "robots", content: "noindex" }];
}

async function requireAdmin(request: Request, context: Route.LoaderArgs["context"]) {
  const env = context.cloudflare?.env;
  const userId = await requireUserId(request, "/login", env);
  const db = await getRequestDb(context);
  if (!(await isServerAdmin(db, env, userId))) throw new Response("Not Found", { status: 404 });
  return { env, userId, db };
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

type Context = Route.LoaderArgs["context"];

// A backup, restore or listing that failed, to the owner's own PostHog if they set one up (off
// otherwise). Another backup already running is not a failure.
function reportBackupFailure(context: Context, request: Request, userId: string, error: unknown, step: string) {
  if (error instanceof ServerBackupError && error.status === 409) return;
  // Only a server with the SELF_HOST binding gets here, so its env is there.
  const capture = captureException(resolvePostHogServerConfig(context.cloudflare!.env!), {
    error,
    distinctId: userId,
    route: new URL(request.url).pathname,
    method: request.method,
    extras: { action: `server_backups_${step}` },
  });
  context.cloudflare?.ctx?.waitUntil(capture);
}

// The backups section's data: null where the server has no backups to show (spoonjoy.app), or why
// the server couldn't list them.
async function loadBackups(context: Context, request: Request, userId: string): Promise<ServerBackups | { error: string } | null> {
  const host = serverBackups(context.cloudflare?.env);
  if (!host) return null;
  try {
    return await host.list();
  } catch (error) {
    reportBackupFailure(context, request, userId, error, "list");
    return { error: reason(error) };
  }
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const { env, db, userId } = await requireAdmin(request, context);
  const invites = await listServerInvites(db);
  return {
    signups: await signupMode(db, env),
    invites: invites.map(inviteRow),
    ai: await serverAi(db, env),
    backups: await loadBackups(context, request, userId),
    viewerId: userId,
  };
}

const inviteRow = ({ id, createdAt, expiresAt }: { id: string; createdAt: Date; expiresAt: Date }) => ({
  id,
  createdAt: createdAt.toISOString(),
  expiresAt: expiresAt.toISOString(),
});

type PageData = Awaited<ReturnType<typeof loader>>;

export type ServerSettingsActionData =
  | { intent: string; success: true; link?: string; invite?: ReturnType<typeof inviteRow>; viewerId?: string; page?: PageData; made?: BackupMade; restored?: BackupRestored }
  | { intent: string; success: false; error: string; unchanged?: boolean };

type InviteMade = { intent?: string; success?: boolean; unchanged?: boolean; link?: string; invite?: ReturnType<typeof inviteRow>; viewerId?: string };
const inviteLinkIn = ({ link, invite, viewerId }: InviteMade): OneTimeValue => ({ id: invite!.id, label: "Invite link", value: link!, account: viewerId });

export function clientAction(args: Route.ClientActionArgs) {
  return saveOnOneTimePage<InviteMade, PageData>(args, {
    valueIn: (answer) => (answer.invite ? inviteLinkIn(answer) : undefined),
    // The new link is in the list too, so it can be revoked there. One press sent twice makes one invite.
    saved: ({ invite }, shown) => ({ ...shown, invites: [invite!, ...shown.invites.filter(({ id }) => id !== invite!.id)] }),
    ends(form) {
      const intent = form.get("intent");
      // A restore brings back the backup's invites, and a new one may not be among them.
      if (intent === "restore") return "all";
      return intent === "revoke" ? String(form.get("inviteId")) : undefined;
    },
    changedNothing: ({ unchanged }) => Boolean(unchanged),
    // A restore may have brought the invite back.
    ended: ({ intent, success }) => intent === "revoke" && Boolean(success),
  });
}

export function clientLoader(args: Route.ClientLoaderArgs) {
  return keepPageWhenReloadFails<PageData>(args, ({ invites }) => invites.map(({ id }) => id));
}

export async function action(args: Route.ActionArgs) {
  const { request, context } = args;
  const { env, userId, db } = await requireAdmin(request, context);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");
  const fail = (error: string, status: number) => data<ServerSettingsActionData>({ intent, success: false, error }, { status });
  switch (intent) {
    case "signups": {
      const mode = form.get("mode");
      if (mode !== "open" && mode !== "invite") return fail("Choose open or invite-only.", 400);
      const current = await signupMode(db, env);
      if (current.setBy === "env") {
        return fail(`SPOONJOY_SIGNUPS sets this server's sign-ups to ${current.mode}. Change it where the server is started.`, 409);
      }
      await setSignupMode(db, env, mode);
      return data<ServerSettingsActionData>({ intent, success: true });
    }
    case "invite": {
      const sent = formWriteToken(form.get("token"));
      const { token, invite } = await createServerInvite(db, userId, new Date(), sent ? await idForWriteToken("server-invite", userId, sent) : undefined);
      const origin = env?.SPOONJOY_BASE_URL && URL.canParse(env.SPOONJOY_BASE_URL) ? new URL(env.SPOONJOY_BASE_URL).origin : new URL(request.url).origin;
      return data<ServerSettingsActionData>({ intent, success: true, link: `${origin}/signup?invite=${token}`, invite: inviteRow(invite), viewerId: userId, page: await pageAfterSave(() => loader(args), args) });
    }
    case "ai": {
      const provider = String(form.get("provider")) as AiProvider;
      if (!AI_PROVIDERS.includes(provider)) return fail("Choose OpenAI, Gemini or no AI.", 400);
      const refused = await setServerAi(db, env, { provider, key: String(form.get("key") ?? "") }, requestD1(context));
      if (refused) return fail(refused, 400);
      return data<ServerSettingsActionData>({ intent, success: true });
    }
    case "backup":
    case "restore": {
      const host = serverBackups(env);
      if (!host) return fail("This server has no backups.", 404);
      try {
        if (intent === "backup") return data<ServerSettingsActionData>({ intent, success: true, made: await host.backUpNow(formWriteToken(form.get("token"))) });
        return data<ServerSettingsActionData>({ intent, success: true, restored: await host.restore(String(form.get("name") ?? "")) });
      } catch (error) {
        reportBackupFailure(context, request, userId, error, intent);
        const status = error instanceof ServerBackupError ? error.status : 500;
        // The server answers under 500 before it touches anything; a restore that failed later may have come halfway.
        return data<ServerSettingsActionData>({ intent, success: false, error: reason(error), unchanged: status < 500 }, { status });
      }
    }
    case "revoke": {
      await revokeServerInvite(db, String(form.get("inviteId") ?? ""));
      return data<ServerSettingsActionData>({ intent, success: true });
    }
    default:
      return fail("Unknown action.", 400);
  }
}

function SignupsSwitch({ signups }: { signups: Awaited<ReturnType<typeof loader>>["signups"] }) {
  const fetcher = useFetcher<ServerSettingsActionData>();
  const busy = fetcher.state !== "idle";
  const answer = useLatestAnswer(fetcher.data);
  const failure = answer && !answer.success ? answer.error : null;
  const open = signups.mode === "open";
  return (
    <section className="mt-8" aria-labelledby="server-signups" data-testid="server-signups">
      <SectionHeader id="server-signups" title="Sign-ups" level={2} />
      <Text className="mt-2" data-testid="server-signups-mode">{open ? "Open" : "Invite only"}</Text>
      <Text tone="muted" size="sm" className="mt-1">
        {open
          ? "Anyone who can reach this server can make an account."
          : claim("Only people with an invite link can make an account. Everyone who has one still signs in.", { source: { test: "test/lib/server-access.server.test.ts::server access > on a self-hosted server > is invite-only once it has its first account" }, verify: [{ testExists: "test/lib/server-access.server.test.ts::server access > on a self-hosted server > is invite-only once it has its first account" }, { testExists: "test/lib/apple-native-auth.server.test.ts::native Sign in with Apple API > refuses a new Apple ID on an invite-only self-hosted server, and still signs in one it knows" }] })}
        {signups.setBy === "env" ? " SPOONJOY_SIGNUPS sets this where the server is started." : null}
      </Text>
      {failure ? <Text role="alert" tone="destructive" size="sm" className="mt-2">{failure}</Text> : null}
      {signups.setBy === "env" ? null : (
        <Button
          type="button"
          variant="outline"
          className="mt-3"
          disabled={busy}
          onClick={() => fetcher.submit({ intent: "signups", mode: open ? "invite" : "open" }, { method: "post" })}
        >
          {open ? "Make invite-only" : "Open sign-ups"}
        </Button>
      )}
    </section>
  );
}

const AI_NAMES: Record<AiProvider, string> = { off: "No AI", openai: "OpenAI", gemini: "Gemini" };

const AI_OPTIONS = [
  { value: "openai", label: "OpenAI" },
  { value: "gemini", label: "Gemini" },
  { value: "off", label: "No AI", description: claim("Ingredients are read by the built-in parser, and recipes get no drawn covers.", { source: { test: "test/lib/server-ai.server.test.ts::withServerAi > hands the AI features only the picked provider's key, or none and no drawn covers" }, verify: [{ testExists: "test/lib/server-ai.server.test.ts::withServerAi > hands the AI features only the picked provider's key, or none and no drawn covers" }] }) },
];

function AiChoice({ ai }: { ai: Awaited<ReturnType<typeof loader>>["ai"] }) {
  const fetcher = useFetcher<ServerSettingsActionData>();
  const [provider, setProvider] = useState<string>(ai.provider);
  const answer = useLatestAnswer(fetcher.data);
  const reply = fetcher.state === "idle" ? answer : undefined;
  const failure = reply && !reply.success ? reply.error : null;
  const keepsKey = ai.setBy === "admin" && provider === ai.provider;
  return (
    <section className="mt-10" aria-labelledby="server-ai" data-testid="server-ai">
      <SectionHeader id="server-ai" title="AI" level={2} />
      <Text className="mt-2" data-testid="server-ai-provider">{AI_NAMES[ai.provider]}</Text>
      <Text tone="muted" size="sm" className="mt-1">
        {ai.setBy === "env"
          ? "The key this server was started with picks this. Choose here to use your own instead."
          : ai.setBy === "default"
            ? claim("No AI key is set, so this server doesn't use AI.", { source: { test: "test/lib/server-ai.server.test.ts::withServerAi > hands the AI features only the picked provider's key, or none and no drawn covers" }, verify: [{ testExists: "test/lib/server-ai.server.test.ts::withServerAi > hands the AI features only the picked provider's key, or none and no drawn covers" }] })
            : ai.provider === "off"
              ? "You turned AI off."
              : "With the key you saved here."}
      </Text>
      <fetcher.Form method="post" className="mt-4 flex flex-col gap-4" data-keep-typing="off">
        <input type="hidden" name="intent" value="ai" />
        <RadioGroup legend="Use" description="AI reads ingredients and imported recipes, and draws recipe covers." name="provider" options={AI_OPTIONS} value={provider} onValueChange={setProvider} />
        {provider === "off" ? null : (
          <TextField
            key={provider}
            label={`${AI_NAMES[provider as AiProvider]} API key`}
            name="key"
            type="password"
            autoComplete="off"
            required={!keepsKey}
            description={keepsKey ? "Leave it empty to keep the saved key." : "It's kept on this server, and in its backups."}
          />
        )}
        {failure ? <Text role="alert" tone="destructive" size="sm">{failure}</Text> : null}
        {reply?.success && reply.intent === "ai" ? <Text role="status" size="sm">Saved.</Text> : null}
        <div>
          <Button type="submit" variant="outline" disabled={fetcher.state !== "idle"}>
            {fetcher.state === "idle" ? "Save" : "Saving..."}
          </Button>
        </div>
      </fetcher.Form>
    </section>
  );
}

function InviteRow({ invite }: { invite: Awaited<ReturnType<typeof loader>>["invites"][number] }) {
  const fetcher = useFetcher<ServerSettingsActionData>();
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3">
      <Text size="sm">
        Made <LocalDate value={invite.createdAt} />, works until <LocalDate value={invite.expiresAt} />
      </Text>
      <Button
        type="button"
        variant="outline"
        tone="destructive"
        size="sm"
        disabled={fetcher.state !== "idle"}
        onClick={() => void fetcher.submit({ intent: "revoke", inviteId: invite.id }, { method: "post" })}
      >
        Revoke
      </Button>
    </li>
  );
}

function Invites({ invites }: { invites: Awaited<ReturnType<typeof loader>>["invites"] }) {
  const fetcher = useFetcher<ServerSettingsActionData>();
  const made = fetcher.data?.success ? fetcher.data : null;
  const token = useAnswerWriteToken(fetcher.data, Boolean(made));
  // A new link shows at once, and then only while it works: revoked or used, it leaves the list and goes from here too.
  const link = useOneTimeAnswer(made?.invite ? made : undefined, inviteLinkIn, invites.map(({ id }) => id))?.link;
  return (
    <section className="mt-10" aria-labelledby="server-invites" data-testid="server-invites">
      <SectionHeader id="server-invites" title="Invite links" level={2} />
      <Text tone="muted" size="sm" className="mt-2">
        {claim("Each link signs up one account and stops working after seven days.", { source: { test: "test/lib/server-access.server.test.ts::server access > invite links > let one person sign up while the server is invite-only, once" }, verify: [{ testExists: "test/lib/server-access.server.test.ts::server access > invite links > let one person sign up while the server is invite-only, once" }, { testExists: "test/lib/server-access.server.test.ts::server access > invite links > stop working when they expire after seven days" }] })} Spoonjoy shows it once, so copy it now.
      </Text>
      <Button
        type="button"
        className="mt-3"
        disabled={fetcher.state !== "idle"}
        onClick={() => fetcher.submit({ intent: "invite", token }, { method: "post" })}
      >
        Make an invite link
      </Button>
      {link ? (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <code className="break-all font-sj-ui text-sm" data-testid="server-invite-link">{link}</code>
          <CopyButton value={link} label="Copy link" size="sm" />
        </div>
      ) : null}
      {invites.length > 0 ? (
        <ul className="mt-6 divide-y divide-[var(--sj-border)]" aria-label="Invite links that still work">
          {invites.map((invite) => <InviteRow key={invite.id} invite={invite} />)}
        </ul>
      ) : null}
    </section>
  );
}

const BACKUP_KINDS: Record<ServerBackup["kind"], string> = {
  auto: "Scheduled",
  manual: "Made here",
  "before-restore": "Saved before a restore",
};

function size(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function scheduleText({ schedule, keep }: ServerBackups) {
  if (!schedule) return "Scheduled backups are off: SPOONJOY_BACKUP_SCHEDULE is set to off where the server is started.";
  const when = schedule === "17 3 * * *" ? claim("every day at 03:17 UTC", { source: { test: "test/self-host/config.test.ts::backupSettings > backs up every day at 03:17 UTC into the data folder, keeping seven, unless told otherwise" }, verify: [{ testExists: "test/self-host/config.test.ts::backupSettings > backs up every day at 03:17 UTC into the data folder, keeping seven, unless told otherwise" }] }) : `on the schedule ${schedule} (UTC)`;
  return `The server backs itself up ${when} and keeps the last ${keep === 1 ? "scheduled backup" : `${keep} scheduled backups`}. Backups made here, and those saved before a restore, stay until you remove them from the backups folder.`;
}

const photoCount = (photos: number) => `${photos} ${photos === 1 ? "photo" : "photos"}`;

function BackupRow({ backup }: { backup: ServerBackup }) {
  const fetcher = useFetcher<ServerSettingsActionData>();
  const answer = useLatestAnswer(fetcher.data);
  const failure = answer && !answer.success ? answer.error : null;
  const restored = answer?.success ? answer.restored : undefined;
  return (
    <li className="py-3" data-testid="server-backup">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Text size="sm">
          {BACKUP_KINDS[backup.kind]}, <LocalDate value={backup.createdAt} />, {size(backup.size)}
        </Text>
        <div className="flex flex-wrap gap-2">
          <Button href={`/account/server/backups/${encodeURIComponent(backup.name)}`} variant="outline" size="sm" download={backup.name}>
            Download
          </Button>
          <ConfirmDialog
            trigger={<Button type="button" variant="outline" tone="destructive" size="sm" disabled={fetcher.state !== "idle"}>Restore</Button>}
            title="Restore this backup?"
            description={claim("Everything on this server, its accounts, recipes, cookbooks and photos, goes back to how it was when this backup was made. The server backs up what's here first, so you can undo it.", { source: { test: "test/self-host/backup.test.ts::createBackup and restoreBackup > bring a kitchen back into another server, replacing what was there" }, verify: [{ testExists: "test/self-host/backup.test.ts::createBackup and restoreBackup > bring a kitchen back into another server, replacing what was there" }, { testExists: "test/self-host/host-api.test.ts::hostApi > backs up now and restores a backup in the backups folder" }] })}
            confirmLabel="Restore"
            tone="destructive"
            onConfirm={() => fetcher.submit({ intent: "restore", name: backup.name }, { method: "post" })}
          />
        </div>
      </div>
      {failure ? <Text role="alert" tone="destructive" size="sm" className="mt-2">{failure}</Text> : null}
      {restored ? (
        <Text role="status" size="sm" className="mt-2" data-testid="server-backup-restored">
          Restored this backup.{restored.savedFirst ? claim(" What was here before is saved as the newest backup above.", { source: { test: "test/self-host/host-api.test.ts::hostApi > backs up now and restores a backup in the backups folder" }, verify: [{ testExists: "test/self-host/host-api.test.ts::hostApi > backs up now and restores a backup in the backups folder" }, { testExists: "test/self-host/backup.test.ts::the backups folder > lists the backups newest first and ignores anything else" }] }) : null}
        </Text>
      ) : null}
    </li>
  );
}

function Backups({ backups }: { backups: Awaited<ReturnType<typeof loader>>["backups"] }) {
  const fetcher = useFetcher<ServerSettingsActionData>();
  const answer = useLatestAnswer(fetcher.data);
  const made = answer?.success ? answer.made : undefined;
  const token = useAnswerWriteToken(fetcher.data, Boolean(made));
  if (!backups) return null;
  const failure = answer && !answer.success ? answer.error : null;
  return (
    <section className="mt-10" aria-labelledby="server-backups" data-testid="server-backups">
      <SectionHeader id="server-backups" title="Backups" level={2} />
      {"error" in backups ? (
        <Text role="alert" tone="destructive" size="sm" className="mt-2">The server couldn't list its backups: {backups.error}</Text>
      ) : (
        <>
          <Text tone="muted" size="sm" className="mt-2">{scheduleText(backups)}</Text>
          <Button type="button" className="mt-3" disabled={fetcher.state !== "idle"} onClick={() => fetcher.submit({ intent: "backup", token }, { method: "post" })}>
            {fetcher.state === "idle" ? "Back up now" : "Backing up..."}
          </Button>
          {made ? (
            <Text role="status" size="sm" className="mt-2">
              {made.madeAt
                ? <>This press already backed up {made.rows} rows and {photoCount(made.photos)}, on <LocalDate value={made.madeAt} format="datetime" />. Press again for a newer backup.</>
                : <>Backed up {made.rows} rows and {photoCount(made.photos)}.</>}
            </Text>
          ) : null}
          {failure ? <Text role="alert" tone="destructive" size="sm" className="mt-2">{failure}</Text> : null}
          {backups.backups.length > 0 ? (
            <ul className="mt-6 divide-y divide-[var(--sj-border)]" aria-label="Backups">
              {backups.backups.map((backup) => <BackupRow key={backup.name} backup={backup} />)}
            </ul>
          ) : (
            <Text size="sm" className="mt-4">No backups yet.</Text>
          )}
        </>
      )}
    </section>
  );
}

export default function ServerSettings() {
  usePageForOneTimeResult();
  const { signups, invites, ai, backups } = useLoaderData<typeof loader>();
  return (
    <CookbookPage>
      <PageHeader
        eyebrow="Server settings"
        title="This server"
        size="lg"
        divider
        description={
          <>
            You made this server's first account, so you decide who else can join it, which AI it uses, and look after its backups. You can also{" "}
            <Link href="/moderation">review open reports</Link>.
          </>
        }
      />
      <SignupsSwitch signups={signups} />
      <Invites invites={invites} />
      <AiChoice ai={ai} />
      <Backups backups={backups} />
    </CookbookPage>
  );
}
