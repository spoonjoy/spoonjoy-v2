import type { Route } from "./+types/privacy";
import { CookbookPage } from "~/components/cookbook/page";
import { ReadingSection } from "~/components/cookbook/reading-section";
import { PageHeader } from "~/components/ouro/page-header/page-header";
import { Link } from "~/components/ouro/link/link";
import { Text } from "~/components/ouro/text/text";
import { claim } from "~/lib/ouro/claims";

// A change to what Spoonjoy keeps or sends changes this page in the same pull request.
const LAST_UPDATED = "January 1, 2027";
const CONTACT_EMAIL = "ari@spoonjoy.app";

export function meta({}: Route.MetaArgs) {
  return [
    { title: "Privacy Policy | Spoonjoy" },
    { name: "description", content: "How Spoonjoy collects, uses, and protects your data." },
  ];
}

export default function Privacy() {
  return (
    <CookbookPage>
      <PageHeader
        eyebrow="Spoonjoy"
        title="Privacy Policy"
        size="lg"
        divider
        description={`Last updated ${LAST_UPDATED}.`}
      />

      <ReadingSection>
        <Text tone="muted">
          Spoonjoy is a personal recipe kitchen. This policy explains what we collect, why,
          and the choices you have. We collect the minimum needed to run the product and we
          do not sell your personal information.
        </Text>
      </ReadingSection>

      <ReadingSection title="Information we collect">
        <Text tone="muted">When you create an account and use Spoonjoy, we store:</Text>
        <ul className="list-disc space-y-2 pl-6">
          <li>Account details: your email address and username. {claim("Passwords are stored only as a salted hash, never in plain text.", { source: { test: "test/lib/auth.server.test.ts::auth.server > createUser > stores the password only as a salted bcrypt hash, different for the same password" }, verify: [{ testExists: "test/lib/auth.server.test.ts::auth.server > createUser > stores the password only as a salted bcrypt hash, different for the same password" }] })}</li>
          <li>Sign-in methods you choose to connect: passkeys (WebAuthn credentials) and OAuth provider account identifiers from Apple, GitHub, or Google. {claim("We ask those providers for your basic profile and email address, and never receive your provider password.", { source: { test: "test/lib/google-oauth.server.test.ts::google-oauth.server > createGoogleAuthorizationURL > asks Google for openid, email and basic profile and nothing more, on Google's own sign-in page" }, verify: [{ testExists: "test/lib/google-oauth.server.test.ts::google-oauth.server > createGoogleAuthorizationURL > asks Google for openid, email and basic profile and nothing more, on Google's own sign-in page" }, { testExists: "test/lib/github-oauth.server.test.ts::github-oauth.server > asks GitHub for its basic profile and email scopes and nothing more, on GitHub's own sign-in page" }, { testExists: "test/lib/apple-oauth.server.test.ts::apple-oauth.server > createAppleAuthorizationURL > asks Apple for name and email and nothing more, on Apple's own sign-in page" }] })}</li>
          <li>Your content: recipes, cookbooks, shopping lists, cook logs, notes, and any photos you upload.</li>
          <li>If you ask to hear when the Android app is out: the phone number or email address you give. We send it one message when the app is out, then delete it.</li>
          <li>API tokens and connector authorizations you create for programmatic or AI-assistant access. {claim("Token secrets are stored hashed and shown only once.", { source: { test: "test/routes/privacy-statements.test.ts::what the privacy page says > stores a token's secret only as a hash, and never shows it again after making it" }, verify: [{ testExists: "test/routes/privacy-statements.test.ts::what the privacy page says > stores a token's secret only as a hash, and never shows it again after making it" }] })}</li>
          <li>Optional push-notification subscriptions, if you turn them on.</li>
          <li>On iPhone and iPad, a key the app makes to show Spoonjoy it is the real app when you sign in, checked with Apple. {claim("We keep it without your account, with only the day it was last used, and delete it once it has gone unused for 90 days.", { source: { test: "test/routes/api-v1-app-attest.test.ts::App Attest on the app's sign-ins > keeping a device's key > deletes a key once it has gone unused for 90 days, and no sooner" }, verify: [{ testExists: "test/routes/api-v1-app-attest.test.ts::App Attest on the app's sign-ins > keeping a device's key > keeps one Apple signed for the app, with no account and only the day" }, { testExists: "test/routes/api-v1-app-attest.test.ts::App Attest on the app's sign-ins > keeping a device's key > deletes a key once it has gone unused for 90 days, and no sooner" }] })}</li>
          <li>Usage and error reports, such as which pages you open and whether saving a recipe worked, to run Spoonjoy and fix it. “Your choices” below says how to turn these off, and what our servers still record.</li>
        </ul>
      </ReadingSection>

      <ReadingSection title="How we use your information">
        <ul className="list-disc space-y-2 pl-6">
          <li>To operate your kitchen: store and display your recipes, cookbooks, shopping lists, and cooks.</li>
          <li>To authenticate you and keep your account secure.</li>
          <li>To deliver notifications you have opted into.</li>
          <li>To diagnose errors and improve reliability and features.</li>
        </ul>
      </ReadingSection>

      <ReadingSection title="What others can see">
        <Text tone="muted">
          Spoonjoy is a public cookbook. Your public recipes with their covers and photos, your
          cookbooks, the cooks you log (with their notes and photos), your username, and your
          profile photo can be seen by anyone, signed in or not, and can show up in search.
          Other cooks can fork a recipe they can see into their own kitchens and save it to
          their cookbooks.
        </Text>
        <Text tone="muted">
          A new recipe is public unless you choose otherwise. {claim("You choose who can see it when you make or edit it: anyone, only the people in your households, or only you.", { source: { test: "test/domains/kitchen/recipe-visibility.test.ts::a new recipe's visibility > offers every cook public, household and only me, most open first" }, verify: [{ testExists: "test/domains/kitchen/recipe-visibility.test.ts::a new recipe's visibility > offers every cook public, household and only me, most open first" }, { testExists: "test/domains/kitchen/recipe-visibility.test.ts::canRead > lets anyone, signed in or not, read a public recipe" }, { testExists: "test/domains/kitchen/recipe-visibility.test.ts::canRead > lets only its cook read a private recipe" }, { testExists: "test/domains/kitchen/recipe-visibility.test.ts::canRead > lets the cook and their household read a household recipe" }] })} You can also
          change what new recipes start as in account settings.
        </Text>
        <Text tone="muted">
          {claim("Your email address, shopping list, sign-in methods, and API tokens are private to you.", { source: { test: "test/routes/privacy-statements.test.ts::what the privacy page says > shows nobody else a person's email address, shopping list, sign-in methods or API tokens" }, verify: [{ testExists: "test/routes/privacy-statements.test.ts::what the privacy page says > shows nobody else a person's email address, shopping list, sign-in methods or API tokens" }] })}
        </Text>
      </ReadingSection>

      <ReadingSection title="Service providers we rely on">
        <Text tone="muted">
          We share data only with infrastructure providers that process it on our behalf to
          run Spoonjoy:
        </Text>
        <ul className="list-disc space-y-2 pl-6">
          <li>Cloudflare: application hosting, database, and photo storage.</li>
          <li>{claim("Microsoft Azure: delivering the emails Spoonjoy sends, such as password resets, household invites, and reports to our moderators, with the address each goes to.", { source: { file: "app/lib/transactional-email.server.ts" }, verify: [{ fileLine: "app/lib/transactional-email.server.ts", pattern: "SPOONJOY_AZURE_EMAIL_CONNECTION\\?: string;" }] })}</li>
          <li>PostHog: product analytics and error monitoring. Spoonjoy doesn’t record your screen, takes out what you typed into search, and tells PostHog not to keep your IP address.</li>
          <li>OpenAI: the text of a recipe page you import, the ingredient lines it reads into amounts and units, and the recipe details or photo used to make a recipe cover.</li>
          <li>Google Gemini: the same ingredient lines and cover requests when OpenAI is unavailable, and the photos of your cooks that Spoonjoy restyles into recipe covers.</li>
          <li>Apple, GitHub, and Google: only if you choose to sign in with them.</li>
          <li>Apple, Google, Mozilla, and Microsoft push services: only if you turn on notifications, to deliver them to your browser or device.</li>
        </ul>
        <Text tone="muted">
          OpenAI and Google receive only what a request needs, not your email address or
          password. We do not sell your personal information or share it for advertising.
        </Text>
      </ReadingSection>

      <ReadingSection title="Connectors and AI assistants">
        <Text tone="muted">
          You can connect Spoonjoy to AI assistants (for example, through the Model Context
          Protocol connector). Connectors act on your behalf using a scoped authorization
          you approve, and you can revoke that access at any time from your account settings.
          We never ask an assistant for your Spoonjoy password.
        </Text>
      </ReadingSection>

      <ReadingSection id="export" title="Download your data">
        <Text tone="muted">
          In account settings, choose
          Download my data to get one JSON file with your account details, your recipes with
          their steps and ingredients, your cookbooks, smart cookbooks, saved recipes, meal plan, shopping list, and cooks, and links to
          your photos. The iPhone app offers the same download in its account screen.
        </Text>
        <Link href="/account/settings#delete-account">Open account settings</Link>
      </ReadingSection>

      <ReadingSection id="deletion" title="Deleting your account">
        <Text tone="muted">
          You can delete your account yourself in account settings or in the iPhone app. {claim("We ask you to type your username and confirm it is you: with your password, or, if you have no password, by signing in again.", { source: { test: "test/routes/account-settings-deletion.test.tsx::Account settings - delete account > deletes a password account after the username and password, signs out, and shows the goodbye page" }, verify: [{ testExists: "test/routes/account-settings-deletion.test.tsx::Account settings - delete account > deletes a password account after the username and password, signs out, and shows the goodbye page" }, { testExists: "test/routes/account-settings-deletion.test.tsx::Account settings - delete account > refuses the wrong username or password and keeps the account" }, { testExists: "test/routes/account-settings-deletion.test.tsx::Account settings - delete account > lets a passwordless account delete only within ten minutes of signing in" }] })}
        </Text>
        <Text tone="muted">Deleting your account permanently removes:</Text>
        <ul className="list-disc space-y-2 pl-6">
          <li>your account, email address, and profile photo;</li>
          <li>your recipes, cookbooks, shopping list, and the cooks you logged, with their photos;</li>
          <li>{claim("your passkeys, linked sign-in accounts, API tokens, and every app and assistant you connected;", { source: { test: "test/lib/account-deletion.server.test.ts::deleteAccount > removes the account and everything only it used, and keeps what other cooks built on" }, verify: [{ testExists: "test/lib/account-deletion.server.test.ts::deleteAccount > removes the account and everything only it used, and keeps what other cooks built on" }] })}</li>
          <li>your notifications, and notifications to other cooks that mention you.</li>
        </ul>
        <Text tone="muted">
          A recipe of yours that another cook has forked, saved to a cookbook, or cooked stays
          up so their kitchen keeps working, but it is credited to a &ldquo;Deleted chef&rdquo;
          placeholder instead of you. Their forks remain theirs. Photos are erased from storage
          after a short grace period once nothing uses them.
        </Text>
      </ReadingSection>

      <ReadingSection title="Data retention">
        <Text tone="muted">
          We keep your account and content for as long as your account is active. Deleting a
          recipe or shopping-list item removes it from your kitchen. Analytics and error data
          already sent to PostHog stay there until PostHog&rsquo;s retention period ends.
        </Text>
      </ReadingSection>

      <ReadingSection title="Your choices">
        <ul className="list-disc space-y-2 pl-6">
          <li>Update your profile and content at any time.</li>
          <li>Revoke API tokens and connector access from account settings.</li>
          <li>Turn notifications off at any time.</li>
          <li>In the Spoonjoy app, look for “Send usage counts and crash reports” at the bottom of Settings. Turn it off and the app on that device stops sending them. If you don’t see it, your version can’t turn this off yet; the switch comes with an app update. On the web, turn off “Send usage and error reports from this browser” at the bottom of account settings, and that browser stops. {claim("Our servers still record the requests they handle, including sign-ins and AI features, and their own errors. Those records are linked to your account when we know it’s you.", { source: { file: "app/lib/api-v1.server.ts" }, verify: [{ fileLine: "app/lib/sign-in-outcome.server.ts", pattern: "spoonjoy\\.auth\\.sign_in_succeeded" }, { fileLine: "app/lib/api-v1.server.ts", pattern: "event: \"spoonjoy\\.api_v1\\.request\"" }] })}</li>
          <li>Download your data or delete your account from account settings, or email us and we will help.</li>
        </ul>
      </ReadingSection>

      <ReadingSection title="Children">
        <Text tone="muted">
          Spoonjoy is not directed to children under 13, and we do not knowingly collect
          personal information from them.
        </Text>
      </ReadingSection>

      <ReadingSection title="Changes to this policy">
        <Text tone="muted">
          We may update this policy as Spoonjoy evolves. Material changes will be reflected
          in the “last updated” date above.
        </Text>
      </ReadingSection>

      <ReadingSection title="Contact">
        <Text tone="muted">
          Questions or requests? Email{" "}
          <Link href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</Link>.
        </Text>
      </ReadingSection>
    </CookbookPage>
  );
}
