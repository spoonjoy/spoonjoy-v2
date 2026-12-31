import { tellEveryone, twilioText, Unreachable, type App, type ListDatabase } from "get-the-app";
import { renderAccountEmail } from "~/domains/platform";
import type { getDb } from "~/lib/db.server";
import { canSendAccountEmail, type EmailDeliveryError, sendTransactionalEmail, type TransactionalEmailEnv } from "~/lib/transactional-email.server";

// The one message each person on the Android list gets when the app is out (the list: app/routes/android.tsx).
// workers/app.ts runs this on its cron, and it does nothing until SPOONJOY_APP has its Google Play package. Each run
// tells the next 40 people and then forgets them; get-the-app makes sure nobody is told twice.
//
// Whoever left a phone number gets a text, through Twilio. Until its four settings are there, they stay on the list.

const SITE = "https://spoonjoy.app";
const TITLE = "Spoonjoy is on Android";

/** Azure takes 30 mails a minute from us, and password resets need some of those too. */
export const MAIL_PAUSE_MS = 3_000;

/** Cloudflare's codes for an address nobody can be reached at. */
const NOBODY_THERE = ["E_DELIVERY_FAILED", "E_RECIPIENT_SUPPRESSED"];

export type AndroidLaunchEnv = TransactionalEmailEnv & {
  TWILIO_ACCOUNT?: string;
  TWILIO_KEY?: string;
  TWILIO_SECRET?: string;
  TWILIO_FROM?: string;
};

export async function tellAndroidList(
  list: ListDatabase,
  db: Awaited<ReturnType<typeof getDb>>,
  env: AndroidLaunchEnv,
  app: App,
  pauseMs = MAIL_PAUSE_MS,
): Promise<void> {
  if (!app.play || env.SPOONJOY_SELF_HOSTED === "true") return;
  const { TWILIO_ACCOUNT: account, TWILIO_KEY: key, TWILIO_SECRET: secret, TWILIO_FROM: from } = env;
  // The store's own page, because /get sends a computer to the App Store.
  const link = `https://play.google.com/store/apps/details?id=${app.play}`;
  let sentOne = false;
  await tellEveryone(list, {
    email: canSendAccountEmail(env)
      ? async (to) => {
        await new Promise((resolve) => setTimeout(resolve, pauseMs));
        try {
          await sendTransactionalEmail(db, env, {
            to,
            purpose: "android_app_out",
            subject: TITLE,
            ...renderAccountEmail({
              preview: "You asked us to tell you when it was out.",
              heading: TITLE,
              body: ["You asked us to tell you when it was out. It's on Google Play now."],
              action: { label: "Get the app", url: link },
              footer: ["This is the only message we'll send you about it."],
            }, SITE),
          });
          sentOne = true;
        } catch (error) {
          const { code } = error as EmailDeliveryError;
          // Azure answers 400 to a bad address and to a bad message. The mails differ only in the address, so once one
          // has gone out, it's the address. Kept on the list, it would stop every run that reached it.
          if (code && (NOBODY_THERE.includes(code) || (code === "Azure400" && sentOne))) throw new Unreachable(code);
          throw error;
        }
      }
      : undefined,
    text: account && key && secret && from
      ? twilioText({ account, key, secret, from }, () => `${TITLE}. You asked us to tell you when it was out: ${link}`)
      : undefined,
  });
}
