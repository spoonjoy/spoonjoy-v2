import type { Route } from "./+types/households.$id";
import { useEffect, useState, type FormEvent } from "react";
import { contactFragment, readContact } from "get-the-app";
import { CalendarDays, Ellipsis, ListChecks } from "lucide-react";
import { Form as RouterForm, data, redirect, useActionData, useFetcher, useLoaderData, useNavigation, useSubmit, type ShouldRevalidateFunctionArgs } from "react-router";
import { Alert } from "~/components/ouro/alert/alert";
import { Avatar } from "~/components/ouro/avatar/avatar";
import { Badge } from "~/components/ouro/badge/badge";
import { Button } from "~/components/ouro/button/button";
import { CopyButton } from "~/components/ouro/copy-button/copy-button";
import { ConfirmDialog } from "~/components/ouro/dialog/confirm-dialog";
import { Form } from "~/components/ouro/form/form";
import { Item } from "~/components/ouro/item/item";
import { ItemGroup } from "~/components/ouro/item/item-group";
import { Link } from "~/components/ouro/link/link";
import { Menu, MenuItem, MenuRadioGroup, MenuRadioItem } from "~/components/ouro/menu/menu";
import { PageHeader } from "~/components/ouro/page-header/page-header";
import { SectionHeader } from "~/components/ouro/section-header/section-header";
import { Spinner } from "~/components/ouro/spinner/spinner";
import { NativeSelect } from "~/components/ouro/select/native-select";
import { Text } from "~/components/ouro/text/text";
import { TextField } from "~/components/ouro/text-field/text-field";
import { CookbookPage } from "~/components/cookbook/page";
import { ASK_FIRST, LeaveHousehold } from "~/components/households/leave-household";
// Only the loader and action use the households context: its index also exports server code, which the browser
// bundle must not reach, so the page reads labels from the loader.
import {
  DEFAULT_INVITE_DAYS,
  HOUSEHOLD_ROLES,
  HOUSEHOLD_ROLE_LABELS,
  inviteStatus,
  MAX_HOUSEHOLD_NAME_LENGTH,
  can,
  changeMemberRole,
  createInvite,
  emailInvite,
  getHousehold,
  householdDeparture,
  householdsRequest,
  leave,
  removeFromHousehold,
  renameHousehold,
  revokeInvite,
} from "~/domains/households-and-identity";
import { cookTimeZone } from "~/domains/planning";
import { useCurrentAnswer } from "~/hooks/use-current-answer";
import { useAnswerWriteToken } from "~/hooks/use-write-token";
import { formWriteToken, idForWriteToken } from "~/lib/d1-write-retry.server";
import { OBJECTIONABLE_CONTENT_MESSAGE, containsObjectionableContent } from "~/lib/objectionable-terms";
import { cloudflarePlatform, type CloudflarePlatformEnv } from "~/domains/platform/index.server";
import { canSendAccountEmail } from "~/lib/transactional-email.server";
import { claim } from "~/lib/ouro/claims";
import { pageAfterSave } from "~/lib/page-after-save.server";
import { keepPageWhenReloadFails, usePageForOneTimeResult } from "~/lib/quiet-reload";
import { saveOnOneTimePage } from "~/lib/one-time-save";
import { isNewToThem, useOneTimeAnswer, type OneTimeValue } from "~/lib/one-time-value";

const INVITE_ROLE_OPTIONS = [
  { value: "member", label: "Member: adds to the shared lists" },
  { value: "viewer", label: "View-only: sees what the household shares" },
];

export function meta({ data: loaded }: Route.MetaArgs) {
  return [{ title: `${loaded?.household.name ?? "Household"} - Spoonjoy` }];
}

function leavingDeletes(request: Request, context: Route.LoaderArgs["context"], householdId: string, userId: string) {
  const cook = cookTimeZone(request.headers.get("Cookie"), context.cloudflare?.timeZone);
  return householdDeparture(context, { householdId, userId, cook, now: new Date() });
}

export async function loader({ request, context, params }: Route.LoaderArgs) {
  const { userId, store } = await householdsRequest(request, context);
  const household = await getHousehold(store, params.id, userId);
  if (!household) throw new Response("Household not found", { status: 404 });
  const now = new Date();
  const usable = household.invites.filter((invite) => inviteStatus(invite, now) === "usable");
  return {
    viewerId: userId,
    // The invite links that still work, so the page takes down a new one once somebody used it or turned it off.
    linkInviteIds: usable.filter((invite) => !invite.email).map(({ id }) => id),
    departure: (await leavingDeletes(request, context, params.id, userId))?.departure ?? null,
    household: {
      id: household.id,
      name: household.name,
      myRole: household.me.role,
      canInvite: can(household.me, "invite"),
      canManage: can(household.me, "manage-members"),
      canRename: can(household.me, "edit-settings"),
      maxNameLength: MAX_HOUSEHOLD_NAME_LENGTH,
      // Inviting by email shows only where this server can send mail.
      canEmailInvites: can(household.me, "invite") && canSendAccountEmail(context.cloudflare?.env),
      // For an invite to a phone number: a number typed without a country code is read as American only for someone
      // who is there, and a self-hosted server keeps no Android list to offer.
      country: (request as Request & { cf?: { country?: string } }).cf?.country ?? null,
      hasAndroidList: (context.cloudflare?.env as CloudflarePlatformEnv | undefined)?.SPOONJOY_SELF_HOSTED !== "true",
      // Email invites still waiting to be used; owners only, as getHousehold gives invites to owners alone.
      emailInvites: usable
        .filter((invite) => invite.email)
        .map((invite) => ({ id: invite.id, email: invite.email!, roleLabel: HOUSEHOLD_ROLE_LABELS[invite.role] })),
      roleChoices: HOUSEHOLD_ROLES.map((role) => ({ value: role, label: HOUSEHOLD_ROLE_LABELS[role] })),
      members: household.members.map((member) => ({
        userId: member.userId,
        username: member.username,
        photoUrl: member.photoUrl,
        role: member.role,
        roleLabel: HOUSEHOLD_ROLE_LABELS[member.role],
        me: member.userId === userId,
      })),
    },
  };
}

type InviteMade = { inviteUrl: string; inviteId: string; invitedAs: string; inviteDays: number; viewerId: string };
const inviteLinkIn = ({ inviteId, inviteUrl, viewerId }: InviteMade): OneTimeValue => ({ id: inviteId, label: "Invite link", value: inviteUrl, account: viewerId });

/**
 * Opens the inviter's own messages app with the invite written, so the text comes from someone the person knows. The
 * number rides after the Android link's #, which no server sees: this text goes to that one number.
 */
function inviteText(to: string, household: { name: string; hasAndroidList: boolean }, inviteUrl: string): string {
  const android = `\n\nOn Android? Hear when the app is out: ${new URL(`/android#${contactFragment(to)}`, inviteUrl).href}`;
  const words = `Join ${household.name} on Spoonjoy: ${inviteUrl}${household.hasAndroidList ? android : ""}`;
  // iPhones read the words after "&" and Android phones after "?"; both read "?&".
  return `sms:${to}?&body=${encodeURIComponent(words)}`;
}

type PageData = Awaited<ReturnType<typeof loader>>;

export function clientAction(args: Route.ClientActionArgs) {
  return saveOnOneTimePage<InviteMade, PageData>(args, {
    valueIn: (answer) => (answer.inviteUrl ? inviteLinkIn(answer) : undefined),
    saved: ({ inviteId }, shown) => ({ ...shown, linkInviteIds: [...shown.linkInviteIds, inviteId] }),
  });
}

export function clientLoader(args: Route.ClientLoaderArgs) {
  return keepPageWhenReloadFails<PageData>(args, ({ linkInviteIds }) => linkInviteIds);
}

/** A refused save leaves the page as it was, except when leaving was held back because the household had changed. */
export function shouldRevalidate({ actionResult, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs) {
  return defaultShouldRevalidate || Boolean(actionResult && "departure" in actionResult);
}

export async function action(args: Route.ActionArgs) {
  const { request, context, params } = args;
  const { userId, store } = await householdsRequest(request, context);
  const form = await request.formData();
  const intent = form.get("intent");
  // One form sent twice makes one invite: a link's, or one for each address.
  const inviteId = async (to: string) => {
    const token = formWriteToken(form.get("token"));
    return token ? idForWriteToken(`household-invite:${params.id}:${to}`, userId, token) : undefined;
  };
  if (intent === "invite") {
    const role = form.get("role");
    const made = await createInvite(store, { id: await inviteId("link"), householdId: params.id, userId, input: { role }, now: new Date() });
    if (!made.ok) return data({ error: made.error }, { status: made.forbidden ? 403 : 400 });
    return {
      inviteUrl: new URL(`/join/${made.value.token}`, request.url).href,
      inviteId: made.value.invite.id,
      viewerId: userId,
      invitedAs: made.value.invite.role === "viewer" ? "view-only" : "as a member",
      inviteDays: DEFAULT_INVITE_DAYS,
      page: await pageAfterSave(() => loader(args), args),
    };
  }
  if (intent === "email-invite") {
    const env = context.cloudflare?.env as CloudflarePlatformEnv | undefined;
    if (!env || !canSendAccountEmail(env)) {
      return data({ error: "Email isn't set up on this Spoonjoy server. Make an invite link and send it to them yourself." }, { status: 503 });
    }
    const to = String(form.get("email") ?? "").trim();
    if (to && !to.includes("@")) {
      return data({ error: "That doesn't look right. Check it, and start a phone number with its country code, like +44." }, { status: 400 });
    }
    const sending = emailInvite(store, cloudflarePlatform(env).email, {
      id: await inviteId(String(form.get("email")).trim().toLowerCase()),
      householdId: params.id,
      userId,
      input: { email: form.get("email"), role: form.get("role") },
      now: new Date(),
      joinUrl: (token) => new URL(`/join/${token}`, request.url).href,
      // The invited address rides after the #, which no server sees, and /android takes it out of the address bar.
      // A self-hosted server keeps no Android list, so its mail leaves this out.
      androidUrl: env.SPOONJOY_SELF_HOSTED === "true" ? undefined : (email) => new URL(`/android#${contactFragment(email)}`, request.url).href,
    });
    // A browser that hangs up must not stop the mail between the invite and its delivery: sent again, the form mails
    // nothing, because the invite is there.
    context.cloudflare?.ctx?.waitUntil(sending);
    const sent = await sending;
    if (!sent.ok) return data({ error: sent.error }, { status: sent.forbidden ? 403 : sent.unavailable ? 503 : 400 });
    return { invitedEmail: sent.value.to, sentBefore: sent.value.sentBefore };
  }
  if (intent === "rename") {
    const name = String(form.get("name") ?? "");
    if (containsObjectionableContent(name)) return data({ error: OBJECTIONABLE_CONTENT_MESSAGE }, { status: 400 });
    const renamed = await renameHousehold(store, { householdId: params.id, userId, name, now: new Date() });
    if (!renamed.ok) return data({ error: renamed.error }, { status: renamed.forbidden ? 403 : 400 });
    return { done: "renamed" as const };
  }
  if (intent === "revoke-invite") {
    const revoked = await revokeInvite(store, {
      householdId: params.id,
      userId,
      inviteId: String(form.get("inviteId") ?? ""),
      now: new Date(),
    });
    if (!revoked.ok) return data({ error: revoked.error }, { status: revoked.forbidden ? 403 : 400 });
    return { done: "revoked" as const };
  }
  if (intent === "role") {
    const changed = await changeMemberRole(store, {
      householdId: params.id,
      userId,
      targetId: String(form.get("targetId") ?? ""),
      role: form.get("role"),
    });
    if (!changed.ok) return data({ error: changed.error }, { status: changed.forbidden ? 403 : changed.unavailable ? 503 : 400 });
    return { done: "role" as const };
  }
  if (intent === "remove") {
    const removed = await removeFromHousehold(store, { householdId: params.id, userId, targetId: String(form.get("targetId") ?? "") });
    if (!removed.ok) return data({ error: removed.error }, { status: removed.forbidden ? 403 : removed.unavailable ? 503 : 400 });
    return { done: "removed" as const };
  }
  if (intent === "leave") {
    // Whoever would delete the household by leaving must have been told what goes, as it is now.
    const told = () => leavingDeletes(request, context, params.id, userId);
    const alone = await told();
    const toldOf = form.get("departureVersion");
    if (alone && toldOf !== alone.departure.version) return data({ departure: alone.departure, changed: toldOf !== ASK_FIRST }, { status: 409 });
    const left = await leave(store, { householdId: params.id, userId, deletes: alone?.snapshot ?? null });
    // A refusal to leave is about who is asking (not in it, or the last owner), or the household changing under it.
    if (!left.ok) {
      const changed = left.forbidden ? null : await told();
      if (changed) return data({ departure: changed.departure, changed: true }, { status: 409 });
      return data({ error: left.error }, { status: left.forbidden ? 403 : 503 });
    }
    return redirect("/households");
  }
  return data({ error: "Unknown action." }, { status: 400 });
}

export default function HouseholdPage() {
  usePageForOneTimeResult();
  const { household, departure, linkInviteIds } = useLoaderData<typeof loader>();
  const navigation = useNavigation();
  const answered = useActionData<typeof action>();
  // A link is made apart from the page's other forms, so none of them can drop the answer that brings it.
  const linkFetcher = useFetcher<typeof action>({ key: `invite-link-${household.id}` });
  // An answer goes once another save has ended, so the page never says two saves' outcomes at once.
  const actionData = useCurrentAnswer(answered, navigation.state !== "idle");
  const linkRefusal = useCurrentAnswer(linkFetcher.data, linkFetcher.state !== "idle");
  const linkAnswer = linkFetcher.data ?? answered;
  const invite = useOneTimeAnswer((linkAnswer && "inviteUrl" in linkAnswer ? linkAnswer : undefined) as InviteMade | undefined, inviteLinkIn, linkInviteIds);
  // The server held back a Leave until the person has seen what goes, so the page shows that.
  const [closedAsk, setClosedAsk] = useState<typeof answered>();
  const asked = actionData && "departure" in actionData && actionData !== closedAsk ? actionData : null;
  const error = actionData && "error" in actionData ? actionData.error : null;
  const linkError = linkRefusal && "error" in linkRefusal ? linkRefusal.error : null;
  const linkToken = useAnswerWriteToken(linkFetcher.data, Boolean(linkFetcher.data && "inviteUrl" in linkFetcher.data));
  // An invite to a phone number is an invite link that the inviter texts from their own phone. The button that opens
  // the text holds their number and the link, so analytics skips it (ph-no-capture).
  const [textTo, setTextTo] = useState<string | null>(null);
  function sendInvite(event: FormEvent<HTMLFormElement>) {
    const copying = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === "invite";
    if (!copying && !typedNumber) return;
    setTextTo(copying ? null : typedNumber);
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    // The link is for anyone, so who it's meant for stays on this device.
    fields.delete("email");
    fields.set("intent", "invite");
    fields.set("token", linkToken);
    void linkFetcher.submit(fields, { method: "post" });
  }
  const invitedEmail = actionData && "invitedEmail" in actionData ? actionData.invitedEmail : null;
  const sentTo = answered && "invitedEmail" in answered ? answered.invitedEmail : null;
  const sentBefore = Boolean(actionData && "sentBefore" in actionData && actionData.sentBefore);
  const inviteToken = useAnswerWriteToken(answered, Boolean(sentTo));
  // The email address or phone number typed: Send invite needs one, and a sent invite or a written text clears it.
  const [inviteEmail, setInviteEmail] = useState("");
  const typedContact = readContact(inviteEmail, household.country);
  const typedNumber = typedContact?.includes("@") ? null : typedContact;
  const [clearedFor, setClearedFor] = useState(answered);
  if (answered !== clearedFor) {
    setClearedFor(answered);
    if (sentTo) setInviteEmail("");
  }
  const [clearedForLink, setClearedForLink] = useState(linkFetcher.data);
  if (linkFetcher.data !== clearedForLink) {
    setClearedForLink(linkFetcher.data);
    // Unless they typed someone else while the link was being made.
    if (linkFetcher.data && "inviteUrl" in linkFetcher.data && textTo && textTo === typedNumber) setInviteEmail("");
  }
  // A new invite link goes straight to the clipboard where the browser allows it; the field below shows it either way.
  const [copiedLink, setCopiedLink] = useState<string | null>(null);
  useEffect(() => {
    // Only while it is new to them: after the error page showed it, they may have copied something else.
    if (!invite || !isNewToThem(invite)) return;
    navigator.clipboard?.writeText(invite.inviteUrl).then(
      () => setCopiedLink(invite.inviteUrl),
      () => setCopiedLink(null),
    );
  }, [invite]);
  const submit = useSubmit();
  // The person whose role change or removal the server is still deciding. Their row keeps the role it has, with a
  // spinner, until the answer comes back: the new role, or the reason in the alert above and the old role kept.
  const savingFor = navigation.state !== "idle" ? navigation.formData?.get("targetId") : null;
  const [removing, setRemoving] = useState<{ userId: string; username: string } | null>(null);
  // Choosing a role keeps a menu open by default; this one closes once the role is sent.
  const [menuFor, setMenuFor] = useState<string | null>(null);

  return (
    <CookbookPage>
      <div className="mx-auto max-w-3xl">
        <PageHeader eyebrow="Household" title={household.name} size="lg" divider>
          <Link href="/households" className="mt-4 inline-flex min-h-11 items-center">
            ← All households
          </Link>
        </PageHeader>

        {error ? <Alert tone="destructive" className="mt-6" title={error} /> : null}

        <section className="mt-8" aria-labelledby="household-people">
          <SectionHeader
            id="household-people"
            title="People"
            meta={household.members.length === 1 ? "1 person" : `${household.members.length} people`}
          />
          <ItemGroup aria-label="People" variant="divided" className="mt-2">
            {household.members.map((member) => (
              <Item
                key={member.userId}
                title={member.me ? `${member.username} (you)` : member.username}
                media={<Avatar name={member.username} src={member.photoUrl ?? undefined} alt="" />}
                actions={
                  <div className="flex items-center gap-2">
                    <Badge tone={member.role === "owner" ? "primary" : "secondary"} variant="soft">
                      {member.roleLabel}
                    </Badge>
                    {savingFor === member.userId ? (
                      <Spinner size="sm" label="Saving" />
                    ) : household.canManage && !member.me ? (
                      <Menu
                        open={menuFor === member.userId}
                        onOpenChange={(open) => setMenuFor(open ? member.userId : null)}
                        trigger={
                          <Button variant="outline" tone="secondary" aria-label={`Actions for ${member.username}`}>
                            <Ellipsis />
                          </Button>
                        }
                      >
                        <MenuRadioGroup
                          label="Role"
                          value={member.role}
                          onValueChange={(role) => {
                            setMenuFor(null);
                            submit({ intent: "role", targetId: member.userId, role }, { method: "post" });
                          }}
                        >
                          {household.roleChoices.map((choice) => (
                            <MenuRadioItem key={choice.value} value={choice.value}>
                              {choice.label}
                            </MenuRadioItem>
                          ))}
                        </MenuRadioGroup>
                        <MenuItem
                          tone="destructive"
                          onClick={() => setRemoving({ userId: member.userId, username: member.username })}
                        >
                          Remove from household
                        </MenuItem>
                      </Menu>
                    ) : null}
                  </div>
                }
              />
            ))}
          </ItemGroup>
        </section>

        {removing ? (
          <ConfirmDialog
            open
            onOpenChange={() => setRemoving(null)}
            onConfirm={() => submit({ intent: "remove", targetId: removing.userId }, { method: "post" })}
            title={`Remove ${removing.username}?`}
            description="They lose what the household shares. You can invite them again later."
            confirmLabel="Remove"
            tone="destructive"
          />
        ) : null}

        <section className="mt-10" aria-labelledby="household-shared">
          <SectionHeader id="household-shared" title="Shared" />
          <ItemGroup aria-label="Shared" variant="divided" className="mt-2">
            <Item
              href={`/households/${household.id}/lists`}
              title="Shopping lists"
              description={claim("Lists everyone in the household shops from", { source: { test: "test/domains/pantry-and-shopping/household-lists.server.test.ts::household shopping lists > gives a household several lists that its members and owners make and everyone in it reads" }, verify: [{ testExists: "test/domains/pantry-and-shopping/household-lists.server.test.ts::household shopping lists > gives a household several lists that its members and owners make and everyone in it reads" }, { testExists: "test/domains/pantry-and-shopping/household-lists.server.test.ts::household shopping lists > shares items: a member adds and checks them off, and everyone sees the same list" }] })}
              media={<ListChecks aria-hidden="true" />}
              mediaSize="icon"
            />
            <Item
              href={`/households/${household.id}/plan`}
              title="Meal plan"
              description={claim("The week's meals everyone in the household cooks from", { source: { test: "test/domains/planning/plan.server.test.ts::planning a week, stored > keeps a household's plan apart from its cooks' own: one plan per household, and its entries only there" }, verify: [{ testExists: "test/domains/planning/plan.server.test.ts::planning a week, stored > keeps a household's plan apart from its cooks' own: one plan per household, and its entries only there" }] })}
              media={<CalendarDays aria-hidden="true" />}
              mediaSize="icon"
            />
          </ItemGroup>
        </section>

        {household.canInvite ? (
          <section className="mt-10" aria-labelledby="household-invite">
            <SectionHeader id="household-invite" title="Invite someone" />
            <Form method="post" render={<RouterForm onSubmit={sendInvite} />} className="mt-4 gap-4" aria-labelledby="household-invite">
              <input type="hidden" name="token" value={inviteToken} />
              <NativeSelect label="They join as" name="role" defaultValue="member" options={INVITE_ROLE_OPTIONS} />
              {household.canEmailInvites ? (
                <TextField
                  label="Phone or email"
                  name="email"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={inviteEmail}
                  onChange={(event) => setInviteEmail(event.currentTarget.value)}
                  description="We email them a link that works only for their account. To a phone number, you send the text yourself."
                />
              ) : null}
              <div className="flex flex-wrap gap-2 sm:justify-end">
                <Button
                  type="submit"
                  name="intent"
                  value="invite"
                  formNoValidate
                  loading={linkFetcher.state !== "idle"}
                  loadingLabel="Making an invite link"
                  variant={household.canEmailInvites ? "outline" : undefined}
                  tone={household.canEmailInvites ? "secondary" : undefined}
                >
                  Copy invite link
                </Button>
                {household.canEmailInvites ? (
                  <Button
                    type="submit"
                    name="intent"
                    value="email-invite"
                    disabledReason={inviteEmail.trim() ? undefined : "Enter their phone number or email first."}
                  >
                    {typedNumber ? "Write the text" : "Send invite"}
                  </Button>
                ) : null}
              </div>
            </Form>
            {linkError ? <Alert tone="destructive" className="mt-4" title={linkError} /> : null}
            {invite ? (
              <div className="mt-6 flex flex-col gap-3">
                <div className="flex items-end gap-2">
                  <TextField label="Invite link" value={invite.inviteUrl} readOnly className="grow" />
                  <CopyButton value={invite.inviteUrl} label="Copy link" />
                </div>
                {textTo && !linkError && linkFetcher.state === "idle" ? (
                  <Button href={inviteText(textTo, household, invite.inviteUrl)} className="ph-no-capture sm:self-start">
                    Text it to {textTo}
                  </Button>
                ) : null}
                <Text tone="muted" role="status">
                  {copiedLink === invite.inviteUrl
                    ? `Link copied. Anyone with it joins ${invite.invitedAs}. It works once, for ${invite.inviteDays} days.`
                    : `Anyone with this link joins ${invite.invitedAs}. It works once, for ${invite.inviteDays} days.`}
                </Text>
              </div>
            ) : null}
            {invitedEmail ? (
              <Text role="status" className="mt-4">
                {sentBefore
                  ? `Your invite to ${invitedEmail} was already made, so this didn't send another.`
                  : `Invite sent to ${invitedEmail}.`}
              </Text>
            ) : null}
            {household.emailInvites.length > 0 ? (
              <div className="mt-8">
                <SectionHeader
                  id="household-waiting"
                  title="Waiting to join"
                  level={3}
                  meta={household.emailInvites.length === 1 ? "1 invite" : `${household.emailInvites.length} invites`}
                />
                <ItemGroup aria-label="Waiting to join" variant="divided" className="mt-2">
                  {household.emailInvites.map((pending) => (
                    <Item
                      key={pending.id}
                      title={pending.email}
                      actions={
                        <div className="flex items-center gap-2">
                          <Badge tone="secondary" variant="soft">
                            {pending.roleLabel}
                          </Badge>
                          <RouterForm method="post">
                            <input type="hidden" name="intent" value="revoke-invite" />
                            <input type="hidden" name="inviteId" value={pending.id} />
                            <Button type="submit" variant="outline" tone="secondary" aria-label={`Cancel invite to ${pending.email}`}>
                              Cancel
                            </Button>
                          </RouterForm>
                        </div>
                      }
                    />
                  ))}
                </ItemGroup>
              </div>
            ) : null}
          </section>
        ) : null}

        {household.canRename ? (
          <section className="mt-10" aria-labelledby="household-name">
            <SectionHeader id="household-name" title="Name" />
            {/* Keyed by the name, so the field shows the saved name once the page reloads its data. */}
            <Form key={household.name} method="post" render={<RouterForm />} className="mt-4 gap-4">
              <input type="hidden" name="intent" value="rename" />
              <TextField
                label="Household name"
                name="name"
                required
                maxLength={household.maxNameLength}
                defaultValue={household.name}
              />
              <div className="flex sm:justify-end">
                <Button type="submit" variant="outline" tone="secondary">
                  Save name
                </Button>
              </div>
            </Form>
          </section>
        ) : null}

        <LeaveHousehold departure={departure} asked={asked} onAskedClose={() => setClosedAsk(answered)} />
      </div>
    </CookbookPage>
  );
}
