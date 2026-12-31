import { createHash, createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { db } from "~/lib/db.server";
import {
  EmailDeliveryError,
  canSendAccountEmail,
  resolveEmailDeliveryMode,
  sendTransactionalEmail,
  textToHtml,
} from "~/lib/transactional-email.server";

const message = {
  to: "codex_e2e_mail@example.com",
  purpose: "verify_email" as const,
  subject: "Confirm your email for Spoonjoy",
  text: "Hi chef,\n\nConfirm your address:\nhttps://spoonjoy.app/verify-email?token=abc&x=1\n\nThanks",
};

describe("transactional-email.server", () => {
  afterEach(async () => {
    await db.emailOutbox.deleteMany({ where: { toAddress: message.to } });
  });

  it("chooses capture, send or disabled from the environment", () => {
    const binding = { send: vi.fn() };
    expect(resolveEmailDeliveryMode(undefined)).toBe("disabled");
    expect(resolveEmailDeliveryMode(null)).toBe("disabled");
    expect(resolveEmailDeliveryMode({})).toBe("disabled");
    expect(resolveEmailDeliveryMode({ EMAIL: binding })).toBe("disabled");
    expect(resolveEmailDeliveryMode({ EMAIL: binding, SPOONJOY_EMAIL_FROM: "  " })).toBe("disabled");
    expect(resolveEmailDeliveryMode({ EMAIL: {}, SPOONJOY_EMAIL_FROM: "chef@spoonjoy.app" })).toBe("disabled");
    expect(resolveEmailDeliveryMode({ EMAIL: binding, SPOONJOY_EMAIL_FROM: "chef@spoonjoy.app" })).toBe("send");
    expect(resolveEmailDeliveryMode({ SPOONJOY_EMAIL_MODE: " Capture ", SPOONJOY_BASE_URL: "https://spoonjoy-v2-qa.mendelow-studio.workers.dev" })).toBe("capture");
    expect(resolveEmailDeliveryMode({ SPOONJOY_EMAIL_MODE: "send" })).toBe("disabled");
    expect(canSendAccountEmail({})).toBe(false);
    expect(canSendAccountEmail({ SPOONJOY_EMAIL_MODE: "capture", SPOONJOY_BASE_URL: "https://spoonjoy-v2-qa.mendelow-studio.workers.dev" })).toBe(true);
    // Captured mail keeps its sign-in links in a readable table, so production never captures,
    // even if the variable reaches it by mistake.
    expect(resolveEmailDeliveryMode({ SPOONJOY_EMAIL_MODE: "capture", SPOONJOY_BASE_URL: "https://spoonjoy.app/" })).toBe("disabled");
    // Only QA stacks and local hosts capture; an unknown, missing or malformed site never does.
    for (const baseUrl of [undefined, "not a url", "https://www.spoonjoy.app", "https://spoonjoy-v2-qa.mendelow-studio.workers.dev.evil.example"]) {
      expect(resolveEmailDeliveryMode({ SPOONJOY_EMAIL_MODE: "capture", SPOONJOY_BASE_URL: baseUrl })).toBe("disabled");
    }
    expect(resolveEmailDeliveryMode({
      SPOONJOY_EMAIL_MODE: "capture",
      SPOONJOY_BASE_URL: "https://spoonjoy-v2-qa-run-37930015761-1.mendelow-studio.workers.dev",
    })).toBe("capture");
    expect(resolveEmailDeliveryMode({ SPOONJOY_EMAIL_MODE: "capture", SPOONJOY_BASE_URL: "http://localhost:5173" })).toBe("capture");
    expect(resolveEmailDeliveryMode({
      SPOONJOY_EMAIL_MODE: "capture",
      SPOONJOY_BASE_URL: "https://spoonjoy-v2-qa.mendelow-studio.workers.dev",
    })).toBe("capture");
  });

  it("refuses to pretend when mail is not configured", async () => {
    await expect(sendTransactionalEmail(db, {}, message)).rejects.toBeInstanceOf(EmailDeliveryError);
    expect(await db.emailOutbox.count({ where: { toAddress: message.to } })).toBe(0);
  });

  it("captures the message in the outbox on QA instead of sending it", async () => {
    await sendTransactionalEmail(db, { SPOONJOY_EMAIL_MODE: "capture", SPOONJOY_BASE_URL: "https://spoonjoy-v2-qa.mendelow-studio.workers.dev" }, message);

    const rows = await db.emailOutbox.findMany({ where: { toAddress: message.to } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ purpose: "verify_email", subject: message.subject, textBody: message.text, htmlBody: textToHtml(message.text) });
  });

  it("sends and captures a mail's own HTML part when it has one", async () => {
    const withHtml = { ...message, html: "<!doctype html><p>Styled</p>" };
    const send = vi.fn().mockResolvedValue({ messageId: "m2" });
    await sendTransactionalEmail(db, { EMAIL: { send }, SPOONJOY_EMAIL_FROM: "hello@spoonjoy.app" }, withHtml);
    expect(send.mock.calls[0][0]).toMatchObject({ text: message.text, html: withHtml.html });

    await sendTransactionalEmail(db, { SPOONJOY_EMAIL_MODE: "capture", SPOONJOY_BASE_URL: "https://spoonjoy-v2-qa.mendelow-studio.workers.dev" }, withHtml);
    expect(await db.emailOutbox.findFirst({ where: { toAddress: message.to } })).toMatchObject({ textBody: message.text, htmlBody: withHtml.html });
  });

  it("drops captured QA mail older than a day, so sign-in links do not pile up", async () => {
    const stale = await db.emailOutbox.create({
      data: { toAddress: "old@example.com", purpose: "verify_email", subject: "Old", textBody: "old link", createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) },
    });
    const recent = await db.emailOutbox.create({
      data: { toAddress: "recent@example.com", purpose: "verify_email", subject: "Recent", textBody: "recent link", createdAt: new Date(Date.now() - 60 * 60 * 1000) },
    });

    await sendTransactionalEmail(db, { SPOONJOY_EMAIL_MODE: "capture", SPOONJOY_BASE_URL: "https://spoonjoy-v2-qa.mendelow-studio.workers.dev" }, message);

    expect(await db.emailOutbox.findUnique({ where: { id: stale.id } })).toBeNull();
    expect(await db.emailOutbox.findUnique({ where: { id: recent.id } })).not.toBeNull();
  });

  it("sends text and matching HTML through the Cloudflare binding from the configured address", async () => {
    const send = vi.fn().mockResolvedValue({ messageId: "m1" });

    await sendTransactionalEmail(db, { EMAIL: { send }, SPOONJOY_EMAIL_FROM: " Spoonjoy <hello@spoonjoy.app> " }, message);

    expect(send).toHaveBeenCalledWith({
      to: message.to,
      from: "Spoonjoy <hello@spoonjoy.app>",
      subject: message.subject,
      text: message.text,
      html: textToHtml(message.text),
    });
    expect(await db.emailOutbox.count({ where: { toAddress: message.to } })).toBe(0);
  });

  it("reports a provider refusal without echoing the provider's message", async () => {
    const env = { EMAIL: { send: vi.fn().mockRejectedValue(new TypeError(`bad recipient ${message.to}`)) }, SPOONJOY_EMAIL_FROM: "hello@spoonjoy.app" };
    const error = await sendTransactionalEmail(db, env, message).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(EmailDeliveryError);
    expect((error as Error).message).toBe("Email provider refused the verify_email message (TypeError)");

    const nonError = { EMAIL: { send: vi.fn().mockRejectedValue("nope") }, SPOONJOY_EMAIL_FROM: "hello@spoonjoy.app" };
    await expect(sendTransactionalEmail(db, nonError, message)).rejects.toThrow("Email provider refused the verify_email message");
  });

  it("records a refused send in PostHog with its purpose and error type, never the address", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("ok"));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const env = {
        EMAIL: { send: vi.fn().mockRejectedValue(new TypeError(`bad recipient ${message.to}`)) },
        SPOONJOY_EMAIL_FROM: "hello@spoonjoy.app",
        POSTHOG_KEY: "phc_test",
      };
      await expect(sendTransactionalEmail(db, env, message)).rejects.toBeInstanceOf(EmailDeliveryError);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const body = JSON.parse(String(fetchMock.mock.calls[0]![1].body));
      expect(body).toMatchObject({
        event: "spoonjoy.email.delivery_failed",
        distinct_id: "system",
        properties: { purpose: "verify_email", error_name: "TypeError" },
      });
      expect(JSON.stringify(body)).not.toContain(message.to);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  describe("through Azure Communication Services", () => {
    const azureEnv = {
      SPOONJOY_AZURE_EMAIL_CONNECTION: "endpoint=https://mail.example.communication.azure.com/;accesskey=c2VjcmV0LWtleQ==",
      SPOONJOY_EMAIL_FROM: "hello@spoonjoy.app",
    };
    afterEach(() => vi.unstubAllGlobals());

    it("sends only with a whole connection string and a From address", () => {
      expect(resolveEmailDeliveryMode(azureEnv)).toBe("send");
      expect(resolveEmailDeliveryMode({ ...azureEnv, SPOONJOY_EMAIL_FROM: undefined })).toBe("disabled");
      expect(resolveEmailDeliveryMode({ ...azureEnv, SPOONJOY_AZURE_EMAIL_CONNECTION: "endpoint=https://mail.example" })).toBe("disabled");
    });

    it("posts the message, signed with the access key over exactly what it sends", async () => {
      const fetch = vi.fn().mockResolvedValue(Response.json({ status: "Running" }, { status: 202 }));
      vi.stubGlobal("fetch", fetch);

      await sendTransactionalEmail(db, azureEnv, message);

      const [url, init] = fetch.mock.calls[0]!;
      expect(url).toBe("https://mail.example.communication.azure.com/emails:send?api-version=2023-03-31");
      expect(JSON.parse(init.body)).toEqual({
        senderAddress: "hello@spoonjoy.app",
        recipients: { to: [{ address: message.to }] },
        content: { subject: message.subject, plainText: message.text, html: textToHtml(message.text) },
      });
      const contentHash = createHash("sha256").update(init.body).digest("base64");
      expect(init.headers["x-ms-content-sha256"]).toBe(contentHash);
      const signature = createHmac("sha256", "secret-key")
        .update(`POST\n/emails:send?api-version=2023-03-31\n${init.headers["x-ms-date"]};mail.example.communication.azure.com;${contentHash}`)
        .digest("base64");
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(init.headers.Authorization).toBe(`HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=${signature}`);
    });

    it("leaves a self-hosted server's mail to the SMTP settings its owner chose", async () => {
      const azure = vi.fn();
      vi.stubGlobal("fetch", azure);
      const host = { fetch: vi.fn().mockResolvedValue(Response.json({ ok: true })) };

      await sendTransactionalEmail(db, { ...azureEnv, SPOONJOY_SELF_HOSTED: "true", SPOONJOY_SELF_HOST_MAIL: "smtp", SELF_HOST: host }, message);

      expect(host.fetch).toHaveBeenCalledTimes(1);
      expect(azure).not.toHaveBeenCalled();
    });

    it("reports a send that timed out", async () => {
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new DOMException("The operation timed out", "TimeoutError")));

      await expect(sendTransactionalEmail(db, azureEnv, message)).rejects.toThrow("Email provider refused the verify_email message (TimeoutError)");
    });

    it("reports Azure's refusal by its status, never its message", async () => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: { message: message.to } }, { status: 401 })));

      await expect(sendTransactionalEmail(db, azureEnv, message)).rejects.toThrow("Email provider refused the verify_email message (Azure401)");
    });

    it("gives a code only when the message certainly didn't go out", async () => {
      const failedWith = async (env: Parameters<typeof sendTransactionalEmail>[1]) =>
        ((await sendTransactionalEmail(db, env, message).catch((caught: unknown) => caught)) as EmailDeliveryError).code;
      const answers = vi.fn();
      vi.stubGlobal("fetch", answers);

      answers.mockResolvedValueOnce(new Response(null, { status: 429 }));
      expect(await failedWith(azureEnv)).toBe("Azure429");
      answers.mockResolvedValueOnce(new Response(null, { status: 503 }));
      expect(await failedWith(azureEnv)).toBeUndefined();
      answers.mockRejectedValueOnce(new DOMException("The operation timed out", "TimeoutError"));
      expect(await failedWith(azureEnv)).toBeUndefined();

      const cloudflare = (error: unknown) => ({ SPOONJOY_EMAIL_FROM: "hello@spoonjoy.app", EMAIL: { send: vi.fn().mockRejectedValue(error) } });
      expect(await failedWith(cloudflare(Object.assign(new Error("slow down"), { code: "E_RATE_LIMIT_EXCEEDED" })))).toBe("E_RATE_LIMIT_EXCEEDED");
      expect(await failedWith(cloudflare(Object.assign(new Error("oops"), { code: "E_INTERNAL_SERVER_ERROR" })))).toBeUndefined();
      expect(await failedWith(cloudflare(undefined))).toBeUndefined();
    });
  });

  describe("on a self-hosted server with SMTP settings", () => {
    const smtpEnv = (host: unknown) => ({
      SPOONJOY_SELF_HOSTED: "true",
      SPOONJOY_SELF_HOST_MAIL: "smtp",
      SELF_HOST: host,
      SPOONJOY_EMAIL_FROM: " Our kitchen <kitchen@example.com> ",
    });

    it("sends only when the server around the Worker has SMTP settings and the binding to reach it", () => {
      const host = { fetch: vi.fn() };
      expect(resolveEmailDeliveryMode(smtpEnv(host))).toBe("send");
      expect(resolveEmailDeliveryMode({ ...smtpEnv(host), SPOONJOY_EMAIL_FROM: undefined })).toBe("disabled");
      expect(resolveEmailDeliveryMode({ ...smtpEnv(host), SPOONJOY_SELF_HOST_MAIL: undefined })).toBe("disabled");
      expect(resolveEmailDeliveryMode({ ...smtpEnv(host), SPOONJOY_SELF_HOSTED: undefined })).toBe("disabled");
      expect(resolveEmailDeliveryMode(smtpEnv(undefined))).toBe("disabled");
      expect(resolveEmailDeliveryMode(smtpEnv({}))).toBe("disabled");
      expect(host.fetch).not.toHaveBeenCalled();
    });

    it("hands each message to the server, which sends it through the SMTP server", async () => {
      const fetch = vi.fn().mockResolvedValue(Response.json({ sent: true }));

      await sendTransactionalEmail(db, smtpEnv({ fetch }), message);

      expect(fetch).toHaveBeenCalledTimes(1);
      const [url, init] = fetch.mock.calls[0]!;
      expect(url).toBe("http://self-host/mail");
      expect(init).toMatchObject({ method: "POST", headers: { "Content-Type": "application/json" } });
      expect(JSON.parse(init.body)).toEqual({
        to: message.to,
        from: "Our kitchen <kitchen@example.com>",
        subject: message.subject,
        text: message.text,
        html: textToHtml(message.text),
      });
    });

    it("reports the SMTP server's refusal by its code, as a provider refusal", async () => {
      const fetch = vi.fn().mockResolvedValue(Response.json({ error: "EAUTH" }, { status: 502 }));

      const error = await sendTransactionalEmail(db, smtpEnv({ fetch }), message).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(EmailDeliveryError);
      expect((error as Error).message).toBe("Email provider refused the verify_email message (EAUTH)");
    });

    it("prefers a Cloudflare binding when there is one", async () => {
      const send = vi.fn().mockResolvedValue({});
      const fetch = vi.fn();

      await sendTransactionalEmail(db, { ...smtpEnv({ fetch }), EMAIL: { send } }, message);

      expect(send).toHaveBeenCalledTimes(1);
      expect(fetch).not.toHaveBeenCalled();
    });
  });

  it("renders paragraphs, line breaks and links, escaping markup", () => {
    expect(textToHtml('Hi <chef> & "friends"\nline two\n\nhttps://spoonjoy.app/a?b=1&c=2')).toBe(
      '<div style="font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',sans-serif;font-size:16px;line-height:1.5;color:#1f1b16">' +
        "<p>Hi &lt;chef&gt; &amp; &quot;friends&quot;<br>line two</p>" +
        '<p><a href="https://spoonjoy.app/a?b=1&amp;c=2">https://spoonjoy.app/a?b=1&amp;c=2</a></p>' +
        "</div>",
    );
  });
});
