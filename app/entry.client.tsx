import { startTransition, StrictMode } from "react";
import { hydrateRoot } from "react-dom/client";
import { HydratedRouter } from "react-router/dom";
import posthog from "posthog-js";
import { PostHogProvider } from "@posthog/react";
import { captureSafeClientEvent, resolvePostHogConfig, stripAddressQueries } from "~/lib/analytics";
import { onActionReport } from "~/lib/ouro/action-reports";
import { holdLinkContact } from "~/domains/platform";
import { noteEarlyTyping } from "~/lib/kept-typing";

// An invite's link can end in the invited person's email address after the #. Take it out of the address before
// analytics starts, so nothing recorded about this visit holds it.
holdLinkContact();

// Initialize PostHog on the client
const posthogConfig = resolvePostHogConfig(import.meta.env);

if (posthogConfig.enabled) {
  posthog.init(posthogConfig.key, {
    api_host: posthogConfig.host,
    before_send: stripAddressQueries,
    capture_pageview: false, // We'll capture manually via React Router
    capture_pageleave: true,
    capture_exceptions: true, // PostHog auto-captures unhandled errors + promise rejections
    session_recording: {
      maskTextSelector: "*", // Mask all text for privacy
      maskAllInputs: true, // Mask form inputs
    },
  });
  onActionReport((report) => captureSafeClientEvent(posthog, "spoonjoy.action", { ...report }));
}

noteEarlyTyping();
startTransition(() => {
  hydrateRoot(
    document,
    <StrictMode>
      <PostHogProvider client={posthog}>
        <HydratedRouter />
      </PostHogProvider>
    </StrictMode>
  );
});
