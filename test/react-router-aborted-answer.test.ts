import { UNSAFE_decodeViaTurboStream as decodeAnswer } from "react-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/** A whole answer whose stream hasn't closed yet, and how to break it off. */
function openAnswer() {
  let breakOff!: (reason: unknown) => void;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('[{"_1":2},"success",true]\n'));
      breakOff = (reason) => controller.error(reason);
    },
  });
  return { body, breakOff };
}

// React Router drops a request it already has the answer to when its sender has left the page. Until 8.5.3
// (remix-run/react-router#15765) each one ended in two uncaught errors; our patch carries that fix.
describe("an answer React Router breaks off before its stream closes", () => {
  const uncaught: unknown[] = [];
  const note = (reason: unknown) => { uncaught.push(reason); };
  let others: NodeJS.UnhandledRejectionListener[] = [];

  beforeEach(() => {
    uncaught.length = 0;
    others = process.listeners("unhandledRejection");
    process.removeAllListeners("unhandledRejection");
    process.on("unhandledRejection", note);
  });
  afterEach(() => {
    process.off("unhandledRejection", note);
    for (const other of others) process.on("unhandledRejection", other);
  });

  it("leaves no uncaught error", async () => {
    const { body, breakOff } = openAnswer();
    expect((await decodeAnswer(body, window)).value).toEqual({ success: true });
    breakOff(new DOMException("signal is aborted without reason", "AbortError"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(uncaught).toEqual([]);
  });

  it("still tells whoever waits for its end", async () => {
    const { body, breakOff } = openAnswer();
    const { done } = await decodeAnswer(body, window);
    const lost = new TypeError("network error");
    breakOff(lost);
    await expect(done).rejects.toBe(lost);
  });
});
