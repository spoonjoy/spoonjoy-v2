const PROVIDERS = [["google", "Google"], ["github", "GitHub"], ["apple", "Apple"]] as const;

/**
 * The ways a chef can still sign in once the password is gone, joined for a sentence: "Google", "Google or GitHub",
 * "Google, GitHub, Apple or a passkey". Any other linked account is a self-hosted server's own (`oidc:<issuer>`), which
 * the settings page calls single sign-on.
 */
export function remainingSignInMethods(providers: readonly string[], hasPasskey: boolean): string {
  const methods: string[] = PROVIDERS.filter(([id]) => providers.includes(id)).map(([, name]) => name);
  if (providers.some((provider) => !PROVIDERS.some(([id]) => id === provider))) methods.push("single sign-on");
  if (hasPasskey) methods.push("a passkey");
  return methods.length <= 1 ? methods.join("") : `${methods.slice(0, -1).join(", ")} or ${methods[methods.length - 1]}`;
}
