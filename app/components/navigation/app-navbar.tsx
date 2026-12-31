// The desktop bar: Ouro HX's Navbar with Spoonjoy's links and account actions. Its own module, so
// a browser test can hold it to the real fonts (test/ouro/app-navbar-room.test.tsx).
import { useLocation, useSearchParams } from "react-router";
import { House, LogOut, UserRound } from "lucide-react";
import type { OAuthProvider } from "~/lib/env.server";
import { useAccountHref } from "~/hooks/use-redirect-hash";
import { LogOutButton } from "~/components/navigation/log-out-button";
import { Button } from "~/components/ouro/button/button";
import { ColorSchemeToggle } from "~/components/ouro/color-scheme-toggle/color-scheme-toggle";
import { Link } from "~/components/ouro/link/link";
import { Navbar } from "~/components/ouro/navbar/navbar";
import { Popover } from "~/components/ouro/popover/popover";
import { Text } from "~/components/ouro/text/text";
import { Tooltip } from "~/components/ouro/tooltip/tooltip";
import { OAuthButtonGroup } from "~/components/oauth";
import { SpoonjoyLogo } from "~/components/spoonjoy-logo";
import { CookingNowPill } from "~/components/cooking-now/CookingNow";

/**
 * Determine which nav item is active based on current path
 */
function getActiveNav(pathname: string): string | null {
  if (pathname === "/" || pathname === "") return "kitchen";
  if (pathname.startsWith("/search")) return "search";
  if (pathname.startsWith("/my-recipes")) return "my-recipes";
  if (pathname.startsWith("/saved-recipes")) return "saved-recipes";
  if (pathname.startsWith("/cookbooks")) return "cookbooks";
  if (pathname.startsWith("/plan")) return "plan";
  if (pathname.startsWith("/shopping-list")) return "shopping";
  if (pathname.startsWith("/households")) return "households";
  if (pathname.startsWith("/chefs")) return "chefs";
  if (pathname.startsWith("/recipes")) return "recipes";
  if (pathname.startsWith("/account")) return "account";
  return null;
}

// At 1280px, a common laptop width, these links fit the bar with room to spare under the app's own
// fonts, so Navbar never folds them behind Menu there, even while recipes are cooking and the bar
// carries "Cooking · N" (test/ouro/app-navbar-room.test.tsx). "Search" and "Shopping" are the labels
// the phone's tab bar gives the same pages.
const signedInLinks = [
  { label: "Kitchen", href: "/", nav: "kitchen" },
  { label: "Recipes", href: "/recipes", nav: "recipes" },
  { label: "My Recipes", href: "/my-recipes", nav: "my-recipes" },
  { label: "Saved", href: "/saved-recipes", nav: "saved-recipes" },
  { label: "Cookbooks", href: "/cookbooks", nav: "cookbooks" },
  { label: "Plan", href: "/plan", nav: "plan" },
  { label: "Shopping", href: "/shopping-list", nav: "shopping" },
  { label: "Chefs", href: "/chefs", nav: "chefs" },
  { label: "Search", href: "/search", nav: "search" },
];

const signedOutLinks = [
  { label: "Search", href: "/search", nav: "search" },
  { label: "Recipes", href: "/recipes", nav: "recipes" },
  { label: "Cookbooks", href: "/cookbooks", nav: "cookbooks" },
];

/** Signing in from the desktop bar: an HX Popover with the providers, the password form and signup. */
function LoginPopover({ oauthProviders, oidcLabel }: { oauthProviders: OAuthProvider[]; oidcLabel?: string }) {
  const accountHref = useAccountHref();
  const redirectTo = useSearchParams()[0].get("redirectTo") ?? undefined;
  return (
    <Popover title="Sign in to SPOONJOY" align="end" trigger={<Button variant="outline" tone="secondary">Log in</Button>}>
      {oauthProviders.length > 0 ? (
        <OAuthButtonGroup providers={oauthProviders} oidcLabel={oidcLabel} redirectTo={redirectTo} />
      ) : (
        <Text tone="muted" size="sm">OAuth is not configured here, but email and password sign-in is available.</Text>
      )}
      <div className="mt-4 grid gap-2">
        <Button href={accountHref("/login")} variant="outline" tone="secondary">Use Password</Button>
        <Button href={accountHref("/signup")}>Create Account</Button>
      </div>
    </Popover>
  );
}

/** The desktop bar: HX Navbar with Spoonjoy's links, the current one marked, and the account actions. */
export function AppNavbar({
  userId,
  oauthProviders = [],
  oidcLabel,
  cookingNowCount = 0,
}: {
  userId: string | null;
  oauthProviders?: OAuthProvider[];
  /** The server owner's label for its OpenID Connect button, when one is set up. */
  oidcLabel?: string;
  /** How many recipes the cook has in progress; the "Cooking" pill shows when there is one. */
  cookingNowCount?: number;
}) {
  const location = useLocation();
  const accountHref = useAccountHref();
  const currentNav = getActiveNav(location.pathname);
  const links = userId ? signedInLinks : signedOutLinks;

  return (
    <Navbar
      label="Main navigation"
      brand={
        <Link href="/" tone="secondary" inline={false} aria-label="Spoonjoy kitchen" className="inline-flex items-center gap-4">
          <SpoonjoyLogo width={42} height={26} aria-hidden="true" />
          <span className="font-sj-display text-lg font-extrabold">SPOONJOY</span>
        </Link>
      }
      items={links.map(({ label, href, nav }) => ({ label, href, current: currentNav === nav }))}
      actions={userId ? (
        <>
          <CookingNowPill count={cookingNowCount} />
          <ColorSchemeToggle />
          {/* Icon actions that keep their names: as words, they, a ninth page link and "Cooking · N" overflow the bar
              at 1280px, and Navbar folds every link behind Menu. */}
          <Tooltip content="Households" side="bottom">
            <Button href="/households" variant="outline" tone="secondary" aria-label="Households" aria-current={currentNav === "households" ? "page" : undefined}>
              <House />
            </Button>
          </Tooltip>
          <Tooltip content="Account" side="bottom">
            <Button href="/account/settings" variant="outline" tone="secondary" aria-label="Account" aria-current={currentNav === "account" ? "page" : undefined}>
              <UserRound />
            </Button>
          </Tooltip>
          <Tooltip content="Log out" side="bottom">
            <LogOutButton variant="outline" tone="secondary" aria-label="Log out">
              <LogOut />
            </LogOutButton>
          </Tooltip>
        </>
      ) : (
        <>
          <CookingNowPill count={cookingNowCount} />
          <ColorSchemeToggle />
          <LoginPopover oauthProviders={oauthProviders} oidcLabel={oidcLabel} />
          <Button href={accountHref("/signup")}>Sign up</Button>
        </>
      )}
    />
  );
}
