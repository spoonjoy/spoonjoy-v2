export { browserCopyEnv, copyText };

/** The text to copy, or a function that makes it inside the press: a promised value is registered as a ClipboardItem before it resolves, so the browser's user activation is not lost. */
export type CopyValue<A = void> = string | ((arg: A) => string | Promise<string>);

/** The browser's clipboard and selection, passed in so a test can fake them. */
export interface CopyEnv {
  writeText?: ((text: string) => Promise<void>) | undefined;
  write?: ((blob: Promise<Blob>) => Promise<void>) | undefined;
  /** Copies through a text selection; for a plain string only (it cannot take a promise). */
  select?: ((text: string) => boolean) | undefined;
}

export type CopyResult = { ok: true; value: string } | { ok: false; reason: "blocked" } | { ok: false; reason: "value"; error: unknown };

async function plain(text: string, env: CopyEnv, selection: boolean): Promise<CopyResult> {
  // Stryker disable next-line ConditionalExpression: calling a missing writeText throws inside the try, which falls through to the selection as its absence does.
  if (env.writeText) {
    try {
      await env.writeText(text);
      return { ok: true, value: text };
    } catch {
      // A browser that refuses (no permission, the page not focused) may still copy a selection.
    }
  }
  return selection && env.select?.(text) ? { ok: true, value: text } : { ok: false, reason: "blocked" };
}

/** Copies `value` through `env`: a function runs now and may return a promise; says what happened instead of throwing. */
async function copyText(value: CopyValue, env: CopyEnv): Promise<CopyResult> {
  if (typeof value === "string") return plain(value, env, true);
  let made: string | Promise<string>;
  try {
    made = value();
  } catch (error) {
    return { ok: false, reason: "value", error };
  }
  if (typeof made === "string") return plain(made, env, true);
  let failure: { error: unknown } | undefined;
  const text = made.catch((error: unknown) => {
    failure = { error };
    throw error;
  });
  if (env.write) {
    const blob = text.then((s) => new Blob([s], { type: "text/plain" }));
    // The browser may refuse before consuming the blob. Keep its rejection handled without changing what it receives.
    void blob.catch(() => {});
    try {
      await env.write(blob);
      return { ok: true, value: await text };
    } catch {
      return failure ? { ok: false, reason: "value", error: failure.error } : { ok: false, reason: "blocked" };
    }
  }
  try {
    return await plain(await text, env, false);
  } catch {
    // Stryker disable next-line OptionalChaining: plain never throws, so only the value's rejection lands here, and it has set failure first.
    return { ok: false, reason: "value", error: failure?.error };
  }
}

/** The page's own clipboard and a hidden-text-area selection, for the button. */
function browserCopyEnv(select: (text: string) => boolean): CopyEnv {
  const c = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  return {
    writeText: c?.writeText ? (t) => c.writeText(t) : undefined,
    write: c?.write && typeof ClipboardItem !== "undefined" ? (blob) => c.write([new ClipboardItem({ "text/plain": blob })]) : undefined,
    select,
  };
}
