import type { Route } from "./+types/android";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Form as RouterForm, data, useActionData, useLoaderData } from "react-router";
import { join, listed, readContact, type ListDatabase } from "get-the-app";
import { takeLinkContact } from "~/domains/platform";
import { getCloudflareEnv } from "~/lib/route-platform.server";
import { d1Binding } from "~/lib/d1-read.server";
import { enforceAuthRateLimit } from "~/lib/rate-limit.server";
import { getUserId } from "~/lib/session.server";
import { CookbookPage } from "~/components/cookbook/page";
import { PageHeader } from "~/components/ouro/page-header/page-header";
import { Alert } from "~/components/ouro/alert/alert";
import { Form } from "~/components/ouro/form/form";
import { TextField } from "~/components/ouro/text-field/text-field";
import { Button } from "~/components/ouro/button/button";
import { Link } from "~/components/ouro/link/link";
import { Text } from "~/components/ouro/text/text";
import { useFormErrors } from "~/hooks/use-form-errors";
import { claim } from "~/lib/ouro/claims";

// The page an Android phone lands on while there is no Android app. Spoonjoy works in the phone's
// browser, so that comes first; the list is for people who want the app when it exists. The list
// and its rules are get-the-app's (https://github.com/ourostack/get-the-app).
//
// A link sent to one picked person can end in their email address or phone number after the #. A browser never
// sends that part to a server, so it stays on their phone until they press the button.
// It leaves the address bar as the page loads, before analytics starts (entry.client.tsx).

/** Where the list is kept. A self-hosted server keeps none: the app would come from spoonjoy.app. */
const SPOONJOY_LIST = "https://spoonjoy.app/android";

interface LoaderData {
  /** False on a self-hosted server and where there is no database. */
  listHere: boolean;
  /** The signed-in chef's email address, to fill the field in. */
  email: string | null;
  /** True when the signed-in chef's address is already on the list. */
  listed: boolean;
}

const BAD_CONTACT = "That doesn't look right. Check it, and start a phone number with its country code, like +44.";

type ActionData =
  | { joined: true; contact: string }
  | { joined?: undefined; errors: { contact?: string; general?: string } };

export function meta(_args: Route.MetaArgs) {
  return [
    { title: "No Android app yet | Spoonjoy" },
    { name: "description", content: "Spoonjoy works in your phone's browser today. Leave your phone number or email to hear once when the Android app is out." },
  ];
}

type ListEnv = { DB?: unknown; SPOONJOY_SELF_HOSTED?: string } | undefined;

function listDatabase(env: ListEnv): ListDatabase | null {
  if (env?.SPOONJOY_SELF_HOSTED === "true") return null;
  return d1Binding(env?.DB) as ListDatabase | null;
}

export async function loader({ request, context }: Route.LoaderArgs): Promise<LoaderData> {
  const env = getCloudflareEnv(context);
  const list = listDatabase(env);
  if (!list) return { listHere: false, email: null, listed: false };
  const userId = await getUserId(request, env);
  const user = userId
    ? await list.prepare(`SELECT "email" FROM "User" WHERE "id" = ?1`).bind(userId).first<{ email: string }>()
    : null;
  // Only a signed-in chef is told whether an address is listed, and only about their own.
  const email = user ? readContact(user.email) : null;
  return { listHere: true, email, listed: email ? await listed(list, email) : false };
}

export { keepPageWhenLost as clientAction } from "~/lib/lost-request";

export async function action({ request, context }: Route.ActionArgs) {
  const env = getCloudflareEnv(context);
  const rateLimit = await enforceAuthRateLimit(request, env?.API_IP_RATE_LIMITER);
  if (!rateLimit.allowed) {
    return data<ActionData>(
      { errors: { general: "Too many attempts. Please wait a moment and try again." } },
      { status: 429 },
    );
  }
  const list = listDatabase(env);
  if (!list) {
    return data<ActionData>({ errors: { general: claim("This server keeps no list. Join it on spoonjoy.app.", { source: { test: "test/routes/android.test.tsx::/android > joining > keeps no list on a self-hosted server, or where there is no database" }, verify: [{ testExists: "test/routes/android.test.tsx::/android > joining > keeps no list on a self-hosted server, or where there is no database" }] }) } }, { status: 503 });
  }
  // A number typed without a country code is read as American only for someone who is there.
  const { country } = (request as Request & { cf?: { country?: string } }).cf ?? {};
  const contact = readContact((await request.formData()).get("contact"), country);
  if (!contact) {
    return data<ActionData>({ errors: { contact: BAD_CONTACT } }, { status: 400 });
  }
  // The answer is the same whether or not they were already listed.
  await join(list, contact);
  return { joined: true, contact } satisfies ActionData;
}

/**
 * The email address or phone number after the link's #. Only the browser has it, so it is read once the page is
 * running there, and the field picks it up from this store.
 */
function linkContact() {
  let contact: string | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => contact,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    take() {
      const taken = takeLinkContact();
      if (!taken) return;
      contact = taken;
      for (const listener of listeners) listener();
    },
  };
}

function OnTheList({ contact }: { contact: string }) {
  const isEmail = contact.includes("@");
  return (
    <Alert
      tone="success"
      className="mt-6"
      title="You're on the list"
      description={`We'll ${isEmail ? "email" : "text"} ${contact} once, when Spoonjoy is on Android. Then we delete your ${isEmail ? "address" : "number"}.`}
    />
  );
}

export default function Android() {
  const loaded = useLoaderData<LoaderData>();
  const actionData = useActionData<ActionData>();
  const errors = actionData && !actionData.joined ? actionData.errors : undefined;
  const formErrors = useFormErrors(errors, undefined, actionData);
  const [link] = useState(linkContact);
  // On the server nothing has been taken, so both snapshots start as null and the page hydrates the same.
  const linked = useSyncExternalStore(link.subscribe, link.get, link.get);
  useEffect(() => link.take(), [link]);
  // Someone who has typed, or is signed in, keeps what is there; the link's contact fills an empty field.
  const [typed, setTyped] = useState<string | null>(null);
  const fromLink = typed === null && !loaded.email && linked !== null;
  const contact = typed ?? loaded.email ?? linked ?? "";

  const joined = actionData?.joined ? actionData.contact : loaded.listed ? loaded.email : null;

  return (
    <CookbookPage>
      <PageHeader
        eyebrow="Spoonjoy"
        title="No Android app yet"
        size="lg"
        divider
        description="Spoonjoy works in your phone's browser today: recipes, cook mode and your shopping list."
      />

      <div className="mt-6 max-w-md">
        <Button href="/">Open Spoonjoy</Button>

        {joined ? (
          <OnTheList contact={joined} />
        ) : loaded.listHere ? (
          <>
            <Text tone="muted" className="mt-8">
              Want the app? Leave your phone number or email and we'll tell you once, when it's out.
            </Text>
            <Form method="post" errors={formErrors} render={<RouterForm />} className="mt-4 gap-6">
              <TextField
                label="Phone or email"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                name="contact"
                value={contact}
                onChange={(event) => setTyped(event.target.value)}
                description={fromLink ? "This came with your invite. Not yours? Change it. We only get it when you press the button." : undefined}
                required
              />
              <Button type="submit" tone="secondary" className="w-full">
                Tell me when it's out
              </Button>
            </Form>
            <Text tone="muted" size="sm" className="mt-4">
              One message, then we delete your number or address. <Link href="/privacy">Privacy Policy</Link>
            </Text>
          </>
        ) : (
          <Text tone="muted" className="mt-8">
            Want the app? <Link href={SPOONJOY_LIST}>Ask on spoonjoy.app</Link> and you'll get one message when it's out.
          </Text>
        )}
      </div>
    </CookbookPage>
  );
}
