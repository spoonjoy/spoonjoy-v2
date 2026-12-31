import { createHash, createHmac } from "node:crypto";
import type { PrismaClient as PrismaClientType } from "@prisma/client";
import { captureEvent, resolvePostHogServerConfig, type PostHogServerEnv } from "~/lib/analytics-server";

// Account mail (verification links, email-change confirmations and notices, password resets), household invites
// word that a move-in ended, and word that the Android app is out.
//
// Delivery modes, chosen per environment:
// - "send": from SPOONJOY_EMAIL_FROM, through the first of these the environment has: a Cloudflare
//   `send_email` binding named EMAIL; a self-hosted server's SMTP settings, by the server around the
//   Worker (self-host/mail.mjs), over its SELF_HOST binding; Azure Communication Services, whose
//   connection string is the secret SPOONJOY_AZURE_EMAIL_CONNECTION (production's, until Azure
//   retires it: docs/deployment.md).
// - "capture": SPOONJOY_EMAIL_MODE=capture writes each message to the EmailOutbox table instead of
//   sending it. QA uses this so journeys and proofs can follow links without a mailbox.
// - "disabled": neither is configured. Features that need mail say so instead of pretending.

export type EmailPurpose =
  | "verify_email"
  | "change_email_confirm"
  | "change_email_notice"
  | "email_changed_notice"
  | "reset_password"
  | "content_report"
  | "household_invite"
  | "move_in_finished"
  | "android_app_out";

/** A mail provider's send call, in the shape of Cloudflare's `send_email` binding. */
export interface SendEmailBinding {
  send(message: {
    to: string;
    from: string;
    subject: string;
    text: string;
    html?: string;
  }): Promise<unknown>;
}

export type TransactionalEmailEnv = PostHogServerEnv & {
  EMAIL?: SendEmailBinding | unknown;
  SPOONJOY_AZURE_EMAIL_CONNECTION?: string;
  SPOONJOY_EMAIL_FROM?: string;
  SPOONJOY_EMAIL_MODE?: string;
  SPOONJOY_BASE_URL?: string;
  SPOONJOY_SELF_HOSTED?: string;
  /** "smtp" on a self-hosted server whose owner set SPOONJOY_SMTP_HOST (self-host/config.mjs). */
  SPOONJOY_SELF_HOST_MAIL?: string;
  SELF_HOST?: HostFetch | unknown;
};

// Capture mode stores account mail, including its sign-in links, in a table anyone with database
// access can read, so it runs only where the site is a QA stack (shared QA or a per-run Journeys
// stack) or a local host. Anywhere else, including production with the variable set by mistake or
// with no SPOONJOY_BASE_URL at all, mail is disabled instead.
const CAPTURE_HOST = /^(spoonjoy-v2-qa(-run-[a-z0-9-]+)?\.mendelow-studio\.workers\.dev|localhost|127\.0\.0\.1)$/;
// Captured QA mail is only read by tests moments after it is sent.
const CAPTURED_EMAIL_RETENTION_MS = 24 * 60 * 60 * 1000;

function isCaptureSite(baseUrl: string | undefined): boolean {
  return Boolean(baseUrl) && URL.canParse(baseUrl!) && CAPTURE_HOST.test(new URL(baseUrl!).hostname);
}

export type EmailDeliveryMode = "send" | "capture" | "disabled";

export interface TransactionalEmail {
  to: string;
  purpose: EmailPurpose;
  subject: string;
  text: string;
  /** The HTML part, from renderAccountEmail (app/domains/platform/model/account-email.ts). Without it, the text is sent as simple HTML. */
  html?: string;
}

export class EmailDeliveryError extends Error {
  /** `code` is the provider's, and only there when it certainly didn't take the message. Without one it may have gone out. */
  constructor(message: string, readonly code?: string) {
    super(message);
    this.name = "EmailDeliveryError";
  }
}

function hasSendBinding(value: unknown): value is SendEmailBinding {
  return Boolean(value) && typeof (value as { send?: unknown }).send === "function";
}

/** Thrown when a mail provider refuses a message; its name is the provider's code. */
class RefusedError extends Error {
  /** Set, like Cloudflare's own errors, when the provider certainly didn't take the message. */
  readonly code?: string;
  constructor(name: string, certain = true) {
    super(`The mail provider refused the message (${name})`);
    this.name = name;
    if (certain) this.code = name;
  }
}

/** The code of a refusal that is certain. Cloudflare's "internal server error" isn't: that message may have gone out. */
function refusalCode(error: unknown): string | undefined {
  const { code } = (error ?? {}) as { code?: unknown };
  return typeof code === "string" && code !== "E_INTERNAL_SERVER_ERROR" ? code : undefined;
}

/** How long Azure may take to accept a message, so a stalled send fails (and is recorded) instead of holding a form. */
const AZURE_TIMEOUT_MS = 10_000;

// Azure accepts a message with 202 and delivers it afterwards, so a later bounce shows only in Azure.
// Requests are signed: https://learn.microsoft.com/azure/communication-services/tutorials/hmac-header-tutorial
function azureMailBinding(connection: string | undefined): SendEmailBinding | null {
  const [, host, accessKey] = connection?.trim().match(/^endpoint=https:\/\/([^/;]+)\/?;accesskey=(.+)$/i) ?? [];
  if (!host || !accessKey) return null;
  return {
    async send({ to, from, subject, text, html }) {
      const path = "/emails:send?api-version=2023-03-31";
      const body = JSON.stringify({ senderAddress: from, recipients: { to: [{ address: to }] }, content: { subject, plainText: text, html } });
      const date = new Date().toUTCString();
      const contentHash = createHash("sha256").update(body).digest("base64");
      const signature = createHmac("sha256", Buffer.from(accessKey, "base64")).update(`POST\n${path}\n${date};${host};${contentHash}`).digest("base64");
      const response = await fetch(`https://${host}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-ms-date": date,
          "x-ms-content-sha256": contentHash,
          Authorization: `HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=${signature}`,
        },
        body,
        signal: AbortSignal.timeout(AZURE_TIMEOUT_MS),
      });
      if (!response.ok) throw new RefusedError(`Azure${response.status}`, response.status < 500);
    },
  };
}

/** The part of the SELF_HOST service binding this file uses. */
type HostFetch = { fetch(input: string, init?: RequestInit): Promise<Response> };

// A self-hosted server's SMTP mail, sent by the server around the Worker (POST /mail, self-host/host-api.mjs).
function selfHostMailBinding(env: TransactionalEmailEnv): SendEmailBinding | null {
  if (env.SPOONJOY_SELF_HOSTED !== "true" || env.SPOONJOY_SELF_HOST_MAIL !== "smtp") return null;
  const host = env.SELF_HOST as Partial<HostFetch> | undefined;
  if (typeof host?.fetch !== "function") return null;
  return {
    async send(message) {
      const response = await host.fetch!("http://self-host/mail", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(message),
      });
      if (!response.ok) throw new RefusedError(((await response.json()) as { error: string }).error);
    },
  };
}

function mailBinding(env: TransactionalEmailEnv | null | undefined): SendEmailBinding | null {
  if (!env) return null;
  return hasSendBinding(env.EMAIL) ? env.EMAIL : (selfHostMailBinding(env) ?? azureMailBinding(env.SPOONJOY_AZURE_EMAIL_CONNECTION));
}

export function resolveEmailDeliveryMode(env?: TransactionalEmailEnv | null): EmailDeliveryMode {
  if (env?.SPOONJOY_EMAIL_MODE?.trim().toLowerCase() === "capture") {
    return isCaptureSite(env.SPOONJOY_BASE_URL) ? "capture" : "disabled";
  }
  if (mailBinding(env) && env?.SPOONJOY_EMAIL_FROM?.trim()) return "send";
  return "disabled";
}

/** True when Spoonjoy can send account mail in this environment. */
export function canSendAccountEmail(env?: TransactionalEmailEnv | null): boolean {
  return resolveEmailDeliveryMode(env) !== "disabled";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Plain text is the source of truth. The HTML part is the same text with paragraphs and links,
// so the two can never say different things.
export function textToHtml(text: string): string {
  const paragraphs = text.split(/\n{2,}/).map((paragraph) => {
    const escaped = escapeHtml(paragraph).replace(/\n/g, "<br>");
    const linked = escaped.replace(/https:\/\/[^\s<]+/g, (url) => `<a href="${url}">${url}</a>`);
    return `<p>${linked}</p>`;
  });
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:16px;line-height:1.5;color:#1f1b16">${paragraphs.join("")}</div>`;
}

/**
 * Sends (or, on QA, captures) one account email. Throws EmailDeliveryError when mail is disabled
 * or the provider refuses it, so callers decide what the user is told.
 */
export async function sendTransactionalEmail(
  db: PrismaClientType,
  env: TransactionalEmailEnv | null | undefined,
  email: TransactionalEmail,
): Promise<void> {
  const mode = resolveEmailDeliveryMode(env);
  if (mode === "disabled") {
    throw new EmailDeliveryError("Account email is not configured in this environment");
  }

  if (mode === "capture") {
    await db.emailOutbox.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - CAPTURED_EMAIL_RETENTION_MS) } } });
    await db.emailOutbox.create({
      data: { toAddress: email.to, purpose: email.purpose, subject: email.subject, textBody: email.text, htmlBody: email.html ?? textToHtml(email.text) },
    });
    return;
  }

  try {
    await mailBinding(env)!.send({
      to: email.to,
      from: env!.SPOONJOY_EMAIL_FROM!.trim(),
      subject: email.subject,
      text: email.text,
      html: email.html ?? textToHtml(email.text),
    });
  } catch (error) {
    // The provider's message can include the address; keep it out of logs, telemetry and responses.
    // Callers turn this into a "couldn't send" answer, so this is where a refused send is recorded.
    await captureEvent(resolvePostHogServerConfig(env!), {
      event: "spoonjoy.email.delivery_failed",
      distinctId: "system",
      properties: { purpose: email.purpose, error_name: error instanceof Error ? error.name : typeof error },
    });
    throw new EmailDeliveryError(
      `Email provider refused the ${email.purpose} message${error instanceof Error ? ` (${error.name})` : ""}`,
      refusalCode(error),
    );
  }
}
