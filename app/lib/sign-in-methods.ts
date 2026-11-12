const PROVIDER_NAMES = { google: "Google", github: "GitHub", apple: "Apple" } as const;
const PROVIDER_ORDER = ["google", "github", "apple"] as const;

/**
 * The ways a chef can still sign in once the password is gone, joined for a sentence: "Google",
 * "Google or GitHub", "Google, GitHub, Apple or a passkey". Unknown providers are left out.
 */
export function remainingSignInMethods(providers: readonly string[], hasPasskey: boolean): string {
  const methods: string[] = PROVIDER_ORDER.filter((provider) => providers.includes(provider)).map((provider) => PROVIDER_NAMES[provider]);
  if (hasPasskey) methods.push("a passkey");
  return methods.length <= 1 ? methods.join("") : `${methods.slice(0, -1).join(", ")} or ${methods[methods.length - 1]}`;
}
