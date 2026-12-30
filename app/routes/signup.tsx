import type { Route } from "./+types/signup";
import { Form as RouterForm, redirect, redirectDocument, data, useActionData, useLoaderData } from "react-router";
import { getRequestDb } from "~/lib/route-platform.server";
import { authenticateUser, createUser, emailExists } from "~/lib/auth.server";
import { recordAccountSignIn } from "~/lib/account-activity.server";
import { D1_WRITE_UNAVAILABLE_MESSAGE, d1UnavailableHeaders, isD1Unavailable } from "~/lib/d1-write-retry.server";
import { findUsernameConflict } from "~/lib/account-identity.server";
import { isValidEmail, normalizeEmail } from "~/lib/email";
import { createUserSession, getUserId, sanitizeSessionRedirect } from "~/lib/session.server";
import { enforceAuthRateLimit } from "~/lib/rate-limit.server";
import { normalizeUsername, USERNAME_HINT, usernameFormatError } from "~/lib/username";
import { OAuthButtonGroup, OAuthError } from "~/components/oauth";
import { Separator } from "~/components/ouro/separator/separator";
import { getConfiguredOAuthProviders, getOidcButtonLabel, type OAuthProvider } from "~/lib/env.server";
import { getOAuthEnv } from "~/lib/oauth-route.server";
import { AuthPage } from "~/components/auth/auth-page";
import { Form } from "~/components/ouro/form/form";
import { TextField } from "~/components/ouro/text-field/text-field";
import { Button } from "~/components/ouro/button/button";
import { Link } from "~/components/ouro/link/link";
import { Text } from "~/components/ouro/text/text";
import { Alert } from "~/components/ouro/alert/alert";
import { useFormErrors } from "~/hooks/use-form-errors";
import { useRedirectToWithHash } from "~/hooks/use-redirect-hash";
import { gateAccountCreation, isSelfHosted, signupDoor } from "~/lib/server-access.server";
import { claim } from "~/lib/ouro/claims";
import {
  cancelSignUp,
  finishSignUp,
  resendSignUpCode,
  SIGN_UP_MESSAGES,
  signUpCookie,
  signUpProof,
  signUpSecret,
  startSignUp,
  waitingSignUp,
  type SignUpProblem,
} from "~/domains/households-and-identity";

interface ActionData {
  errors?: {
    email?: string;
    username?: string;
    password?: string;
    confirmPassword?: string;
    code?: string;
    general?: string;
  };
  /** A new code is on its way. */
  codeSent?: true;
  // What was typed, so a full-page submit (before hydration) comes back with the fields filled
  // in. Never the password.
  values?: {
    email: string;
    username: string;
  };
}

interface LoaderData {
  oauthError?: string;
  oauthProviders: OAuthProvider[];
  /** The server owner's label for its OpenID Connect button, when one is set up. */
  oidcLabel?: string;
  // A self-hosted server that is invite-only: the message shown instead of the form.
  signupsClosed?: string;
  // The invite link this page was opened with, when it lets this person sign up.
  invite?: string;
  // The address a code was mailed to, while this browser's sign-up waits for it.
  codeSentTo?: string;
}

export function meta({}: Route.MetaArgs) {
  return [
    { title: "Sign up - Spoonjoy" },
    { name: "description", content: "Start a free Spoonjoy kitchen and save your first recipe from a link." },
  ];
}

// Loader - redirect if already logged in, handle OAuth errors
export async function loader({ request, context }: Route.LoaderArgs) {
  const userId = await getUserId(request, context.cloudflare?.env);
  const url = new URL(request.url);
  if (userId) {
    // Somebody who signed in elsewhere meanwhile gets the page they came for. An app's authorization page needs a
    // document load.
    throw redirectDocument(sanitizeSessionRedirect(url.searchParams.get("redirectTo"), "/"));
  }

  // Check for OAuth error in URL search params
  const oauthError = url.searchParams.get("oauthError");
  const inviteToken = url.searchParams.get("invite");
  const secret = await signUpSecret(context.cloudflare?.env, request);
  const waiting = secret ? await waitingSignUp(await getRequestDb(context), secret) : null;
  // On a self-hosted server that is invite-only, a stranger reads why they can't sign up, and an
  // invite link signs one person up, with a password or one of the server's sign-in providers.
  const env = context.cloudflare?.env;
  const door = isSelfHosted(env) ? await signupDoor(await getRequestDb(context), env, inviteToken) : { door: "open" as const };
  // A stranger on an invite-only server gets no provider buttons; an invite link offers them too.
  const providersOffered = door.door !== "closed";
  const oauthProviders = providersOffered ? getConfiguredOAuthProviders(getOAuthEnv(context)) : [];
  const oidcLabel = providersOffered ? getOidcButtonLabel(getOAuthEnv(context)) : undefined;
  const access = door.door === "closed" ? { signupsClosed: door.message } : door.door === "invite" ? { invite: inviteToken! } : {};

  if (waiting) return { oauthProviders, oidcLabel, codeSentTo: waiting.email, ...(oauthError ? { oauthError } : {}) } as LoaderData;

  if (oauthError) {
    return { oauthError, oauthProviders, oidcLabel, ...access } as LoaderData;
  }

  return { oauthProviders, oidcLabel, ...access } as LoaderData;
}

export { keepPageWhenLost as clientAction } from "~/lib/lost-request";

const PROBLEM_STATUS: Partial<Record<SignUpProblem, number>> = { address: 429, network: 429, everyone: 429, unavailable: 503, sendFailed: 503 };

function refused(problem: SignUpProblem, values?: ActionData["values"]) {
  const message = SIGN_UP_MESSAGES[problem];
  return data<ActionData>(
    { errors: problem === "wrong" ? { code: message } : { general: message }, values },
    { status: PROBLEM_STATUS[problem] ?? 400 },
  );
}

function busy(values?: ActionData["values"]) {
  return data<ActionData>({ errors: { general: D1_WRITE_UNAVAILABLE_MESSAGE }, values }, { status: 503, headers: d1UnavailableHeaders() });
}

/** The code step's three buttons: make the account, send another code, or go back to the form. */
async function codeStep(step: string, formData: FormData, { request, context }: Pick<Route.ActionArgs, "request" | "context">) {
  const env = context.cloudflare?.env;
  const secret = await signUpSecret(env, request);
  const database = await getRequestDb(context);
  try {
    if (step === "change") {
      const values = await cancelSignUp(database, secret);
      return data<ActionData>({ values: values ?? undefined }, { headers: { "Set-Cookie": await signUpCookie(env, request).serialize("", { maxAge: 0 }) } });
    }
    if (step === "resend") {
      const problem = await resendSignUpCode(database, env, secret, request.headers.get("CF-Connecting-IP"));
      if (problem) return refused(problem);
      // The cookie lasts as long as the new code.
      return data<ActionData>({ codeSent: true }, { headers: { "Set-Cookie": await signUpCookie(env, request).serialize(secret) } });
    }
    const finished = await finishSignUp(database, env, secret, formData.get("code"));
    if (!finished.ok) return refused(finished.problem);
    const response = await signIn(finished.userId, request, env);
    response.headers.append("Set-Cookie", await signUpCookie(env, request).serialize("", { maxAge: 0 }));
    return response;
  } catch (error) {
    // The database was briefly unavailable; the code still works.
    if (!isD1Unavailable(error)) throw error;
    return busy();
  }
}

/** Signs an account in and sends it on. A new account starts at session version 0. */
async function signIn(userId: string, request: Request, env: Parameters<typeof createUserSession>[2], sessionVersion = 0): Promise<Response> {
  // A new account lands where it came from (the recipe someone tapped Save on, an app asking for
  // access), sanitised as log-in does, or else in its own Kitchen, which starts with what to do
  // first.
  const redirectTo = sanitizeSessionRedirect(new URL(request.url).searchParams.get("redirectTo"), "/");
  const response = await createUserSession(userId, redirectTo, env, request, { sessionVersion, signInMethod: "password" });
  // The connector consent screen must load as a document, as after log-in.
  if (new URL(redirectTo, "https://spoonjoy.app").pathname === "/oauth/authorize") {
    response.headers.set("X-Remix-Reload-Document", "true");
  }
  return response;
}

// Action - handle signup form submission
export async function action({ request, context }: Route.ActionArgs) {
  // Throttle account-creation attempts per IP to deter automated abuse.
  const rateLimit = await enforceAuthRateLimit(request, context.cloudflare?.env?.AUTH_IP_RATE_LIMITER);
  if (!rateLimit.allowed) {
    return data(
      { errors: { general: "Too many attempts. Please wait a moment and try again." } },
      { status: 429 },
    );
  }

  const formData = await request.formData();
  const step = formData.get("step");
  if (typeof step === "string") return codeStep(step, formData, { request, context });
  const email = normalizeEmail(formData.get("email"));
  const username = normalizeUsername(formData.get("username"));
  const password = formData.get("password")?.toString() || "";
  const confirmPassword = formData.get("confirmPassword")?.toString() || "";

  const errors: ActionData["errors"] = {};

  // Validation
  if (!isValidEmail(email)) {
    errors.email = "Valid email is required";
  }

  const usernameError = usernameFormatError(username);
  if (usernameError) {
    errors.username = usernameError;
  }

  if (!password || password.length < 8) {
    errors.password = claim("Password must be at least 8 characters", { source: { test: "test/routes/signup.test.tsx::Signup Route > action > refuses a 7-character password and creates the account with an 8-character one" }, verify: [{ testExists: "test/routes/signup.test.tsx::Signup Route > action > refuses a 7-character password and creates the account with an 8-character one" }] });
  }

  if (password !== confirmPassword) {
    errors.confirmPassword = "Passwords do not match";
  }

  const database = await getRequestDb(context);

  // Check if email or username already exists
  if (!errors.email) {
    const emailInUse = await emailExists(database, email);
    if (emailInUse) {
      errors.email = "An account with this email already exists";
    }
  }

  if (!errors.username) {
    // Taken regardless of letter case, or another account's ID (account-identity.server.ts).
    const usernameInUse = await findUsernameConflict(database, username);
    if (usernameInUse) {
      errors.username = "This username is already taken";
    }
  }

  // The same form sent again after its answer was lost: the account it asks for is there, under this email and username
  // and with this password, so it signs in, as logging in with them would. Anyone else gets the answers below.
  if (errors.email && errors.username && !errors.password && !errors.confirmPassword) {
    const made = await authenticateUser(database, email, password);
    if (made?.username === username) {
      await recordAccountSignIn(context.cloudflare?.env, made.id, "password");
      return signIn(made.id, request, context.cloudflare?.env, made.sessionVersion);
    }
  }

  if (Object.keys(errors).length > 0) {
    return data({ errors, values: { email, username } }, { status: 400 });
  }

  const inviteToken = formData.get("invite")?.toString() || new URL(request.url).searchParams.get("invite");
  const gate = await gateAccountCreation(database, context.cloudflare?.env, { inviteToken });
  if (!gate.allowed) {
    return data({ errors: { general: gate.message }, values: { email, username } }, { status: 403 });
  }

  const env = context.cloudflare?.env;
  const proof = signUpProof(env, email);
  if (proof === "unavailable") return refused("unavailable", { email, username });
  if (proof === "code") {
    try {
      const started = await startSignUp(database, env, { email, username, password, ip: request.headers.get("CF-Connecting-IP") });
      if (!started.ok) return refused(started.problem, { email, username });
      // The same page, which now asks for the code. A provider sign-in that failed before this no longer matters.
      const here = new URL(request.url);
      here.searchParams.delete("oauthError");
      return redirect(`/signup${here.search}`, { headers: { "Set-Cookie": await signUpCookie(env, request).serialize(started.secret) } });
    } catch (error) {
      if (!isD1Unavailable(error)) throw error;
      return busy({ email, username });
    }
  }

  let user: Awaited<ReturnType<typeof createUser>>;
  try {
    user = await createUser(database, email, username, password);
  } catch (error) {
    await gate.abandoned();
    // The database was briefly unavailable: say so above the form, which keeps what was typed.
    if (!isD1Unavailable(error)) throw error;
    return busy({ email, username });
  }

  await gate.created(user.id);

  return signIn(user.id, request, env);
}

const LEAD = {
  eyebrow: "New kitchen",
  title: "Keep the good recipes close.",
  description: "Create your account to cook, fork, save, and remember the recipes that actually make it to your table.",
};

const CODE_FIELDS = ["code"];

/** The second half of signing up: the code mailed to the address. */
function CodeStep({ email, oauthError, answer }: { email: string; oauthError: string | undefined; answer: ActionData | undefined }) {
  const formErrors = useFormErrors(answer?.errors, CODE_FIELDS, answer);
  return (
    <AuthPage {...LEAD} formTitle="Check your email">
      <div className="w-full max-w-sm">
        {/* Why a provider sign-in failed, until the person does something here. */}
        <OAuthError error={answer ? undefined : oauthError} className="mt-4" />
        <Text tone="muted" className="mt-4">
          We sent a code to {email}. {claim("It works for 15 minutes.", { source: { file: "app/domains/households-and-identity/model/sign-up-code.ts" }, verify: [{ fileLine: "app/domains/households-and-identity/model/sign-up-code.ts", pattern: "^export const SIGN_UP_CODE_TTL_MS = 15 \\* 60 \\* 1000;$" }] })}
        </Text>
        {answer?.codeSent ? <Alert tone="success" title="A new code is on its way." description="The one before it no longer works." className="mt-6" /> : null}
        <Form method="post" errors={formErrors} render={<RouterForm />} className="mt-6 gap-6">
          <input type="hidden" name="step" value="code" />
          <TextField
            label="Code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            required
          />
          <Button type="submit" className="w-full">
            Create account
          </Button>
        </Form>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <RouterForm method="post">
            <input type="hidden" name="step" value="resend" />
            <Button type="submit" variant="plain">
              Send a new code
            </Button>
          </RouterForm>
          <RouterForm method="post">
            <input type="hidden" name="step" value="change" />
            <Button type="submit" variant="plain">
              Change my details
            </Button>
          </RouterForm>
        </div>
      </div>
    </AuthPage>
  );
}

export default function Signup() {
  const actionData = useActionData<ActionData>();
  const loaderData = useLoaderData<LoaderData | null>();
  if (loaderData?.codeSentTo) return <CodeStep email={loaderData.codeSentTo} oauthError={loaderData.oauthError} answer={actionData} />;
  return <SignupForm actionData={actionData} loaderData={loaderData} />;
}

function SignupForm({ actionData, loaderData }: { actionData: ActionData | undefined; loaderData: LoaderData | null }) {
  const oauthProviders = loaderData?.oauthProviders ?? [];
  const redirectTo = useRedirectToWithHash();
  const formErrors = useFormErrors(actionData?.errors, undefined, actionData);

  return (
    <AuthPage {...LEAD} formTitle="Sign up">
      <div className="w-full max-w-sm">

        {/* OAuth error messages */}
        <OAuthError error={loaderData?.oauthError} className="mt-4" />

        {loaderData?.signupsClosed ? (
          <Alert tone="warning" title={loaderData.signupsClosed} className="mt-8" data-testid="signups-closed" />
        ) : null}
        {loaderData?.invite ? (
          <Alert tone="primary" title="You're invited to this Spoonjoy server." description="This link signs up one account." className="mt-8" />
        ) : null}

        {oauthProviders.length > 0 && (
          <>
            <OAuthButtonGroup providers={oauthProviders} oidcLabel={loaderData?.oidcLabel} redirectTo={redirectTo} invite={loaderData?.invite} className="mt-8" />
            <Separator label="or" className="my-6" data-testid="oauth-separator" />
          </>
        )}

        {/* The action answers with its own messages: each lands on the field with that name, and
            focus moves to the first field with one. The fields carry no minLength, so a short
            username or password reaches the action and shows the app's message, not the browser's.
            An empty field or a malformed email is stopped in the browser, with its message under
            the field. */}
        {loaderData?.signupsClosed ? null : (
        <Form
          method="post"
          errors={formErrors}
          render={<RouterForm />}
          className={oauthProviders.length > 0 ? "gap-6" : "mt-8 gap-6"}
        >
          <TextField
            label="Email"
            type="email"
            name="email"
            defaultValue={actionData?.values?.email}
            autoComplete="email"
            required
          />
          <TextField
            label="Username"
            name="username"
            defaultValue={actionData?.values?.username}
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            description={USERNAME_HINT}
          />
          <TextField
            label="Password"
            type="password"
            name="password"
            autoComplete="new-password"
            required
            description={claim("At least 8 characters.", { source: { test: "test/routes/signup.test.tsx::Signup Route > action > refuses a 7-character password and creates the account with an 8-character one" }, verify: [{ testExists: "test/routes/signup.test.tsx::Signup Route > action > refuses a 7-character password and creates the account with an 8-character one" }, { testExists: "test/routes/signup.test.tsx::Signup Route > form hints for people and password managers > shows the username and password rules before the first submit, and names each field for autofill" }] })}
          />
          <TextField
            label="Confirm password"
            showPasswordLabel="Show confirmation"
            type="password"
            name="confirmPassword"
            autoComplete="new-password"
            required
          />

          {loaderData?.invite ? <input type="hidden" name="invite" value={loaderData.invite} /> : null}

          <Button type="submit" className="w-full">
            Sign up
          </Button>
        </Form>
        )}

        <Text tone="muted" align="center" className="mt-6">
          Already have an account?{" "}
          <Link href={redirectTo ? `/login?redirectTo=${encodeURIComponent(redirectTo)}` : "/login"}>Log in</Link>
        </Text>
      </div>
    </AuthPage>
  );
}
