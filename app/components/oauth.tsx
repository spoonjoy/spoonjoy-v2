import clsx from 'clsx'
import { Button } from '~/components/ouro/button/button'
import { WRAPPING_BUTTON } from '~/lib/wrapping-button'

export type OAuthProvider = 'google' | 'github' | 'apple' | 'oidc'

const providerStyles: Record<OAuthProvider, { label: string }> = {
  google: {
    label: 'Continue with Google',
  },
  github: {
    label: 'Continue with GitHub',
  },
  apple: {
    label: 'Continue with Apple',
  },
  // A self-hosted server's own OpenID Connect provider; its owner names the button (SPOONJOY_OIDC_NAME).
  oidc: {
    label: 'Continue with single sign-on',
  },
}

interface OAuthButtonProps {
  provider: OAuthProvider
  className?: string
  /**
   * Where to return after sign-in (e.g. the connector's /oauth/authorize URL).
   * Carried explicitly in the link href so it survives even when the Referer
   * header is stripped (in-app browsers, strict referrer policies) — relying on
   * the Referer dropped users on /recipes instead of back where they started.
   */
  redirectTo?: string
  /** The button's label in place of the provider's own. */
  label?: string
  /**
   * A self-hosted server's invite link this sign-up came from. The provider's sign-in carries it
   * to the account-creation gate, and a refusal comes back to the same invite page.
   */
  invite?: string
  failurePage?: '/login' | '/signup'
}

export function OAuthButton({ provider, className, redirectTo, label = providerStyles[provider].label, invite, failurePage = '/login' }: OAuthButtonProps) {
  const params = new URLSearchParams()
  if (redirectTo) params.set('redirectTo', redirectTo)
  if (invite) {
    params.set('invite', invite)
  }
  if (invite || (redirectTo && failurePage === '/signup')) {
    const failureParams = new URLSearchParams()
    if (invite) failureParams.set('invite', invite)
    if (redirectTo) failureParams.set('redirectTo', redirectTo)
    params.set('failureRedirect', `${invite ? '/signup' : failurePage}?${failureParams}`)
  }
  const query = params.toString()
  const href = query ? `/auth/${provider}?${query}` : `/auth/${provider}`

  // Force a browser document request for the same-origin OAuth start route.
  // Client-side routing treats the provider redirect as a data navigation, while
  // a GET form subjects its redirected response to `form-action 'self'`. A
  // reloadDocument link avoids both paths without weakening the CSP.
  return (
    <Button href={href} reloadDocument className={clsx('w-full', WRAPPING_BUTTON, className)}>
      {label}
    </Button>
  )
}

interface OAuthButtonGroupProps {
  providers?: OAuthProvider[]
  className?: string
  redirectTo?: string
  /** The OpenID Connect button's label, as the server's owner set it. */
  oidcLabel?: string
  /** A self-hosted server's invite link this sign-up came from (OAuthButton). */
  invite?: string
  failurePage?: '/login' | '/signup'
}

export function OAuthButtonGroup({ providers = ['google', 'github', 'apple'], className, redirectTo, oidcLabel, invite, failurePage }: OAuthButtonGroupProps) {
  if (providers.length === 0) return null

  return (
    <div className={clsx('flex flex-col gap-3 text-center', className)}>
      {providers.map((provider) => (
        <OAuthButton
          key={provider}
          provider={provider}
          redirectTo={redirectTo}
          label={provider === 'oidc' ? oidcLabel : undefined}
          invite={invite}
          failurePage={failurePage}
        />
      ))}
    </div>
  )
}

interface OAuthErrorProps {
  error: string | undefined
  className?: string
}

export function OAuthError({ error, className }: OAuthErrorProps) {
  if (!error) return null

  const messages: Record<string, string> = {
    apple_email_unavailable: "No Spoonjoy account uses this Apple ID yet. Sign in with Google or your password and we'll connect Apple for you.",
    account_exists: 'An account with this email already exists. Please log in to link your account.',
    account_exists_unverified: 'An account with this email already exists. Sign in to it the way you usually do, then link this sign-in from Account settings.',
    email_required: 'An email address is required to create an account. Please allow email access and try again.',
    email_unverified: "That provider hasn't confirmed your email address. Confirm it there and try again, or sign up with your email.",
    invalid_state: 'Your sign-in session expired, or its security check didn\'t match. Start sign-in again.',
    invalid_code: 'The OAuth provider did not return a usable authorization code. Please try again.',
    invalid_id_token: "Your sign-in provider's answer didn't pass Spoonjoy's security checks. Start sign-in again, or ask this server's owner to check its sign-in settings.",
    provider_unavailable: "This server's sign-in provider didn't answer. Try again in a moment.",
    invalid_code_verifier: 'Your OAuth security verifier was missing. Please try again.',
    invalid_request: 'That OAuth callback method is not supported. Please start sign-in again.',
    login_required: 'Please log in before linking a new OAuth provider.',
    oauth_unconfigured: 'OAuth is not configured for this environment yet. Email/password login still works.',
    provider_account_taken: 'That OAuth account is already linked to another Spoonjoy account.',
    signups_closed: 'This server is invite-only. Ask its owner for an invite link.',
    provider_already_linked: 'That OAuth provider is already linked to your account.',
    temporarily_unavailable: "Spoonjoy's database is busy and didn't save your sign-in. Try again in a moment.",
  }

  const message = messages[error] ?? 'Sign-in stopped with an answer Spoonjoy doesn\'t recognise. Start sign-in again.'

  return (
    <div
      role="alert"
      className={clsx(
        'rounded-[var(--sj-radius-small)] border border-[var(--sj-tomato)] bg-[color-mix(in_srgb,var(--sj-tomato)_10%,var(--sj-panel-solid))] p-3 text-sm text-[var(--sj-tomato)]',
        className
      )}
    >
      {message}
    </div>
  )
}
