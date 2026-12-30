import type { Route } from "./+types/root";
import {
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  useLoaderData,
  useRouteError,
  useNavigation,
  useLocation,
  type ShouldRevalidateFunctionArgs,
} from "react-router";
import { createContext, useContext, useEffect, useRef, type RefObject } from "react";
import { usePostHog } from "~/lib/use-posthog";
import { noteRootAsked, useAccountInTab } from "~/lib/one-time-value";
import { D1_NO_ANSWER_MESSAGE, d1UnavailablePageError } from "~/lib/d1-write-retry.server";
import { getUserId } from "~/lib/session.server";
import { EARLY_PRESSES_BOOTSTRAP, flagsFor } from "~/domains/platform";
import { touchLastSeen } from "~/lib/account-activity.server";
import { NonceContext } from "~/lib/nonce";
import { FOLD_BOOTSTRAP } from "~/lib/fold";
import { revalidateUnlessHashOnly } from "~/lib/hash-only-revalidation";
import { revalidateUnlessNetworkFailure } from "~/lib/network-failure";
import { isQuietReload } from "~/lib/quiet-reload";
import { getConfiguredOAuthProviders, getOidcButtonLabel } from "~/lib/env.server";
import { getOAuthEnv } from "~/lib/oauth-route.server";
import { toAnalyticsPageUrl } from "~/lib/analytics";
import { applyStorageSchemaMigration, THEME_STORAGE_KEY } from "~/lib/client-storage-schema";
import { useCookProgressCacheOwner } from "~/hooks/use-cook-session-sync";
import { registerServiceWorkerOnPageLoad } from "~/lib/push-client";
import { useHydratedMark } from "~/hooks/use-hydrated-mark";
import { ColorSchemeProvider } from "~/lib/ouro/color-scheme";
import { colorSchemeScript } from "~/lib/ouro/color-scheme-script";
import { fragmentFocusScript } from "~/lib/ouro/fragment-focus-script";
import { OuroProvider } from "~/lib/ouro/ouro-provider";
import { RouteProgress } from "~/components/ouro/route-progress/route-progress";
import { SkipLink } from "~/components/ouro/skip-link/skip-link";
import { OuroRouterLink } from "~/components/navigation/ouro-router-link";
import { MobileNav, MobileNavToaster, DockContextProvider } from "~/components/navigation";
// Catches the browser's install offer on whichever page it arrives, for Account settings to show.
import "~/lib/ouro/use-install-prompt";
import { RouteErrorContent } from "~/components/errors/route-error";
import { PhoneBrandBar } from "~/components/navigation/phone-brand-bar";
import { useHistoryTrail } from "~/hooks/use-back-navigation";
import { usePageChangeFocus } from "~/hooks/use-page-change-focus";
import { KeepTyping } from "~/components/keep-typing";
import { useCookingNow } from "~/hooks/use-cooking-now";
import { SiteFooter } from "~/components/navigation/site-footer";
import { AppNavbar } from "~/components/navigation/app-navbar";
import { smartAppBannerContent } from "~/lib/app-store";
import { XrayProvider } from "~/components/xray/xray-provider";
import { UNKNOWN_SOURCE_SHA, buildSourceSha } from "~/lib/build-info.server";
// The web fonts come from the app's own assets (app/styles/fonts.css), never from Google Fonts.
import frauncesLatin from "./fonts/fraunces-400-900-latin.woff2?url";
import plexRegular from "./fonts/ibm-plex-sans-condensed-400-latin.woff2?url";
import plexSemibold from "./fonts/ibm-plex-sans-condensed-600-latin.woff2?url";
import plexBold from "./fonts/ibm-plex-sans-condensed-700-latin.woff2?url";
import sourceSerifLatin from "./fonts/source-serif-4-400-800-latin.woff2?url";
import "./styles/fonts.css";
import "./styles/tailwind.css";
import "./styles/fold.css";

/**
 * Default document title for every route. React Router only calls a route's
 * own `meta` when that route module exports one; a route with no `meta`
 * inherits this root export instead, so no page ever renders without a
 * `<title>` (axe: document-title). Any route that exports its own `meta`
 * fully replaces this — none of the existing route `meta` functions merge
 * with the parent's via `matches`, so this addition doesn't change their
 * output.
 */
export function meta() {
  return [{ title: "Spoonjoy" }];
}

/** The fonts pages draw first, preloaded so text doesn't move when they arrive. */
const FIRST_FONTS = [frauncesLatin, sourceSerifLatin, plexRegular, plexSemibold, plexBold];

export function links() {
  return [
    ...FIRST_FONTS.map((href) => ({ rel: "preload", as: "font", type: "font/woff2", crossOrigin: "anonymous" as const, href })),
    // Square, so Google's favicon service (which Claude's connector rows use) doesn't squash the 5:3 mark.
    { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
    { rel: "icon", href: "/icons/sj-192.png", type: "image/png", sizes: "192x192" },
    // iOS ignores an SVG touch icon; this is the native app's own 180 px icon, so a saved page matches it.
    { rel: "apple-touch-icon", href: "/apple-touch-icon.png", sizes: "180x180" },
    { rel: "manifest", href: "/manifest.webmanifest" },
  ];
}

// Hash-only navigations (entering or leaving cook mode) and a page's quiet reload keep the loaded data.
export function shouldRevalidate(args: ShouldRevalidateFunctionArgs) {
  const again = !isQuietReload(args) && revalidateUnlessNetworkFailure(args, revalidateUnlessHashOnly(args));
  if (again) noteRootAsked();
  return again;
}

export async function loader({ request, context }: Route.LoaderArgs) {
  // Signing in opens a page that asks this first, so a silent database is said here instead of leaving them waiting.
  const userId = await getUserId(request, context.cloudflare?.env).catch((error: unknown) => {
    throw d1UnavailablePageError(error, D1_NO_ANSWER_MESSAGE) ?? error;
  });
  const ctx = context.cloudflare?.ctx;
  const lastSeen = userId && ctx?.waitUntil ? touchLastSeen(context.cloudflare?.env, userId) : null;
  if (lastSeen) ctx?.waitUntil(lastSeen);
  const oauthProviders = getConfiguredOAuthProviders(getOAuthEnv(context));
  // X-ray's Source links point at the commit that is running (main in a local build without git).
  const built = buildSourceSha();
  const sourceSha = built === UNKNOWN_SOURCE_SHA ? "main" : built;
  // The feature flags on for this visitor, so components can read them with useFlag.
  const flags = flagsFor(context.cloudflare?.env, userId);
  const oidcLabel = getOidcButtonLabel(getOAuthEnv(context));
  return { userId, oauthProviders, oidcLabel, sourceSha, flags };
}

/**
 * Where Ouro UI's floating popups (menus, select and combobox lists, popovers, tooltips) render:
 * the last thing in <main>, so screen reader users who move by landmark reach them. Layout owns the
 * ref, because OuroProvider wraps App and the error boundary alike; each one's <main> renders it.
 */
const PopupLayerContext = createContext<RefObject<HTMLDivElement | null>>({ current: null });

function PopupLayer() {
  return <div ref={useContext(PopupLayerContext)} />;
}

export default function App() {
  const { userId, oauthProviders, oidcLabel, sourceSha } = useLoaderData<typeof loader>();
  const location = useLocation();
  const navigation = useNavigation();
  const posthog = usePostHog();
  useAccountInTab();
  // The cook's recipes in progress, read again on every page, for the nav's "Cooking" pill.
  const cookingNowCount = useCookingNow(userId ?? null, location.pathname).entries.length;

  // Apply storage schema migration after hydration (client-side only)
  useEffect(() => {
    applyStorageSchemaMigration();
    void registerServiceWorkerOnPageLoad();
  }, []);

  // Record which page each history entry shows, for recipe "Back" (after the migration above,
  // which may clear app session storage on a schema change).
  useHistoryTrail();

  // Say the page a link opened to a screen reader, and keep keyboard focus on it.
  usePageChangeFocus();

  // Track page views on route changes
  useEffect(() => {
    if (posthog) {
      posthog.capture("$pageview", {
        $current_url: toAnalyticsPageUrl(window.location),
      });
    }
  }, [location.pathname, posthog]);

  // Cached cook progress never outlives its account in this browser (the logout forms clear it
  // all; this catches sessions that end any other way).
  useCookProgressCacheOwner(userId);

  // Identify user when logged in
  useEffect(() => {
    if (posthog && userId) {
      posthog.identify(userId);
    }
  }, [userId, posthog]);

  return (
    <XrayProvider sourceSha={sourceSha}>
      <DockContextProvider>
        <RouteProgress active={navigation.state !== "idle"} />
        <KeepTyping userId={userId} />
        {/* No isolation here or on <main>: popups render inside <main> and must stack over the top
            bar and the phone tab bar, which a stacking context around them would stop. */}
        <div className="sj-app-shell relative flex min-h-svh w-full flex-col">
          {userId ? null : <PhoneBrandBar />}
          <div className="sj-desktop-topbar sticky top-0 z-30 hidden bg-[var(--sj-page)] lg:block">
            <AppNavbar userId={userId} oauthProviders={oauthProviders} oidcLabel={oidcLabel} cookingNowCount={cookingNowCount} />
          </div>
          {/* The bottom padding clears the phone tab bar (MobileNav): its bottom margin,
              max(1rem, safe-area inset), plus its 4rem height and a gap, so the last thing on a
              page never sits under it. */}
          <main
            id="main"
            tabIndex={-1}
            className="sj-desktop-surface sj-mobile-surface grow"
          >
            <Outlet />
            <PopupLayer />
          </main>
          <SiteFooter />
        </div>
        <MobileNav isAuthenticated={!!userId} cookingNowCount={cookingNowCount} />
        <MobileNavToaster isAuthenticated={!!userId} />
      </DockContextProvider>
    </XrayProvider>
  );
}

/**
 * Layout wraps every render — App, ErrorBoundary, and HydrateFallback alike.
 * It owns the html/body chrome + theme so the site renders correctly even when
 * the root loader throws (in which case App is replaced by ErrorBoundary but
 * Layout still mounts). Anything depending on root loader data must live in
 * App, not here.
 */
export function Layout({ children }: { children: React.ReactNode }) {
  // Per-request CSP nonce (server-provided via NonceContext in entry.server).
  // Applied to every inline <script> below so script-src can drop 'unsafe-inline'.
  const nonce = useContext(NonceContext);
  const popups = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const appBanner = smartAppBannerContent(location.pathname, location.search);
  useHydratedMark();
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        {/* viewport-fit=cover lets iOS report its safe-area insets (the home indicator, the
            notch in landscape) to env(safe-area-inset-*), which the phone tab bar and the page
            padding use; without it they are all 0. */}
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="theme-color" content="#fbfaf6" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />
        {/* Safari's Smart App Banner: "Open" or "Get" for Spoonjoy on iPhone and iPad, landing on this page. */}
        {appBanner ? <meta name="apple-itunes-app" content={appBanner} /> : null}
        <Meta />
        <Links />
        {/* Applies the kept colour scheme before the page paints, so a reload never flashes the wrong one. */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: colorSchemeScript({ storageKey: THEME_STORAGE_KEY }) }} />
        {/* Mark where a foldable screen (the iPhone Duo's inner screen) bends, before first paint, so
            app/styles/fold.css can lay pages out as a two-page spread instead of across the fold. */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: `(${FOLD_BOOTSTRAP})(window);` }} />
      </head>
      <body className="m-0 bg-[var(--sj-page)] p-0 text-[var(--sj-ink)] antialiased">
        {/* First in body, after every stylesheet: Safari keeps a person's focus on a page opened at a place on it
            (/recipes/x#steps) as later stylesheets load (Ouro UI's fragmentFocusScript). */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: fragmentFocusScript() }} />
        {/* Before anything that can be pressed: holds a press made before React is ready, and useHydratedMark gives it back. */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: `(${EARLY_PRESSES_BOOTSTRAP})(window);` }} />
        <ColorSchemeProvider storageKey={THEME_STORAGE_KEY}>
          {/* Ouro UI's links and link buttons navigate through React Router. */}
          <OuroProvider linkComponent={OuroRouterLink} portalContainer={popups}>
            <PopupLayerContext.Provider value={popups}>
              <SkipLink />
              {children}
            </PopupLayerContext.Provider>
          </OuroProvider>
        </ColorSchemeProvider>
        <ScrollRestoration nonce={nonce} />
        <Scripts nonce={nonce} />
      </body>
    </html>
  );
}

/**
 * Root ErrorBoundary — renders for any thrown Response or unhandled error from
 * any route's loader/action/render. Without this, React Router falls back to a
 * bare, unstyled error message; with it, every error becomes a Spoonjoy page.
 * Catch-all 404 routing for unmatched URLs still goes through `routes/$.tsx`;
 * this boundary handles thrown 404s (e.g. `throw new Response("...", {status:404})`).
 */
export function ErrorBoundary() {
  const error = useRouteError();
  return (
    <main id="main" tabIndex={-1} className="sj-mobile-surface grow">
      <RouteErrorContent error={error} />
      <PopupLayer />
    </main>
  );
}
