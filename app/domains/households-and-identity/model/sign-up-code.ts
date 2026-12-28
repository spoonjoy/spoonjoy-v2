// Signing up with a password on a hosted Spoonjoy: no account exists until the person types the code mailed to their
// address. The rules and the words; where a waiting sign-up is kept is in adapters/sign-up-code.server.ts.
import type { AccountEmailContent } from "~/domains/platform";

export const SIGN_UP_CODE_TTL_MS = 15 * 60 * 1000;
/** Tries one code gets, right or wrong. */
export const SIGN_UP_CODE_TRIES = 5;

const HOUR_MS = 60 * 60 * 1000;
export const SIGN_UP_SEND_WINDOW_MS = 24 * HOUR_MS;
/** Codes one address can be sent in a day, so the form can't fill anyone's inbox. */
export const SIGN_UP_SENDS_PER_ADDRESS = 5;
export const SIGN_UP_NETWORK_WINDOW_MS = HOUR_MS;
/** Codes one network can ask for in an hour. */
export const SIGN_UP_SENDS_PER_NETWORK = 20;
/** Codes mailed to everyone in a day; past it, sign-ups by email stop until the window moves on. */
export const SIGN_UP_SENDS_PER_DAY = 300;

export const SIGN_UP_MESSAGES = {
  unavailable: "Spoonjoy can't email sign-up codes right now. Try again later, or sign up with Google, Apple or GitHub.",
  sendFailed: "The email with your code didn't go out. Try again in a moment, or sign up with Google, Apple or GitHub.",
  address: "That address has been sent several codes today. Use the newest one, try again tomorrow, or sign up with Google, Apple or GitHub.",
  network: "Too many sign-ups from your network. Try again in an hour, or sign up with Google, Apple or GitHub.",
  everyone: "Spoonjoy can't take more sign-ups by email today. Try again tomorrow, or sign up with Google, Apple or GitHub.",
  expired: "That code has expired. Sign up again to get a new one.",
  wrong: "That code isn't right. Check the newest email from Spoonjoy.",
  tries: "That code has been tried too many times. Send a new one.",
  emailTaken: "An account with this email already exists. Log in instead.",
  usernameTaken: "Someone just took that username. Change your details to choose another.",
} as const;

export type SignUpProblem = keyof typeof SIGN_UP_MESSAGES;

export function newSignUpCode(): string {
  return String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
}

/** The digits someone typed or pasted: "123 456" is 123456. */
export function typedSignUpCode(value: unknown): string {
  return typeof value === "string" ? value.replace(/\D/g, "") : "";
}

/** The network an address belongs to: an IPv4 address, or an IPv6 one's first 64 bits, which one home or phone holds. */
export function signUpNetwork(ip: string | null): string {
  if (!ip) return "unknown";
  if (!ip.includes(":")) return ip;
  const [head, tail] = ip.toLowerCase().split("::");
  const groups = head.split(":").filter(Boolean);
  if (tail !== undefined) {
    const rest = tail.split(":").filter(Boolean);
    while (groups.length + rest.length < 8) groups.push("0");
    groups.push(...rest);
  }
  return groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":");
}

export function signUpCodeEmail(code: string): AccountEmailContent {
  return {
    preview: `${code} is your code. It works for 15 minutes.`,
    heading: "Your Spoonjoy code",
    body: [`Type ${code} where you're signing up to make your account.`],
    footer: ["The code works for 15 minutes.", "Didn't ask for this? Ignore this email and no account is made."],
  };
}
