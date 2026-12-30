import { describe, expect, it } from "vitest";
import { remainingSignInMethods } from "~/lib/sign-in-methods";

describe("remainingSignInMethods", () => {
  it("names one linked provider", () => {
    expect(remainingSignInMethods(["google"], false)).toBe("Google");
    expect(remainingSignInMethods(["github"], false)).toBe("GitHub");
    expect(remainingSignInMethods(["apple"], false)).toBe("Apple");
  });

  it("joins several providers in a fixed order, with 'or' before the last", () => {
    expect(remainingSignInMethods(["apple", "google"], false)).toBe("Google or Apple");
    expect(remainingSignInMethods(["apple", "github", "google"], false)).toBe("Google, GitHub or Apple");
  });

  it("adds a passkey as a way to sign in", () => {
    expect(remainingSignInMethods([], true)).toBe("a passkey");
    expect(remainingSignInMethods(["google"], true)).toBe("Google or a passkey");
    expect(remainingSignInMethods(["google", "github", "apple"], true)).toBe("Google, GitHub, Apple or a passkey");
  });

  it("names a self-hosted server's own provider as single sign-on, never by its address", () => {
    const own = "oidc:https://auth.example.test/realms/kitchen";
    expect(remainingSignInMethods([own], false)).toBe("single sign-on");
    expect(remainingSignInMethods([own, "google"], true)).toBe("Google, single sign-on or a passkey");
  });
});
