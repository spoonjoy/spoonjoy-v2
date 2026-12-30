/**
 * "Sign in with a passkey" control for the login page.
 *
 * Username-first flow: the identifier (a username or an email) comes from
 * the login form's single shared identifier field, passed in as a ref and
 * read when the button is clicked. Reading the live DOM value (rather than a
 * mirrored React state) picks up text typed before hydration and values that
 * iOS Keychain or a password manager fills without firing an input event.
 * Clicking prompts the authenticator; on success the server sets a session
 * cookie and we navigate to the post-login destination.
 *
 * WebAuthn support is detected after mount (not during render) so the
 * server render and the first client render agree. The support check is
 * false on the server (no `window.PublicKeyCredential`) and true in a
 * capable browser — checking it during render would cause a hydration
 * mismatch. Until then the button is drawn invisibly, and it stays so where
 * passkeys aren't supported: if it took up room only once it showed, the
 * sign-in form, centred on a wide window, would move under a press that had
 * already begun, and the browser would drop the click.
 */

import { useEffect, useState, type RefObject } from "react";
import { Button } from "~/components/ouro/button/button";
import { Text } from "~/components/ouro/text/text";
import {
  authenticatePasskey,
  browserSupportsPasskeys,
} from "~/lib/webauthn-client";
import { WRAPPING_BUTTON } from "~/lib/wrapping-button";

export interface PasskeySignInButtonProps {
  /** The login form's shared username-or-email field, read at click time. */
  identifierRef: RefObject<HTMLInputElement | null>;
  redirectTo?: string;
  /** Test seam: override the support check. */
  supportsPasskeys?: boolean;
  /** Test seam: override the navigate function. */
  onNavigate?: (to: string) => void;
}

export function PasskeySignInButton({
  identifierRef,
  redirectTo,
  supportsPasskeys,
  onNavigate,
}: PasskeySignInButtonProps) {
  const [supported, setSupported] = useState(false);
  const [status, setStatus] = useState<"idle" | "pending">("idle");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSupported(supportsPasskeys ?? browserSupportsPasskeys());
  }, [supportsPasskeys]);

  const go = (to: string) => (
    onNavigate ? onNavigate(to) : window.location.assign(to)
  );

  async function handleClick() {
    setError(null);
    const trimmed = (identifierRef.current?.value ?? "").trim();
    if (!trimmed) {
      setError("Enter your username or email above to use a passkey.");
      return;
    }

    setStatus("pending");
    const result = await authenticatePasskey(trimmed, redirectTo);
    setStatus("idle");

    if (result.ok) {
      go(result.redirectTo || "/");
    } else {
      setError(result.error);
    }
  }

  return (
    <div className={supported ? "space-y-2" : "invisible space-y-2"} aria-hidden={supported ? undefined : true}>
      <Button
        type="button"
        variant="outline" tone="secondary"
        className={`w-full ${WRAPPING_BUTTON}`}
        disabled={status === "pending"}
        onClick={handleClick}
      >
        {status === "pending" ? "Waiting for passkey…" : "Sign in with a passkey"}
      </Button>
      {error && (
        <Text size="sm" tone="destructive" role="alert">
          {error}
        </Text>
      )}
    </div>
  );
}
