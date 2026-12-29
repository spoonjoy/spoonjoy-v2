import { useEffect, useRef, useState } from "react";
import { useNavigation, useSubmit } from "react-router";
import { NETWORK_RESEND_DELAY_MS, isNetworkFailureResult } from "~/lib/network-failure";

/**
 * Sends a submission that got no answer once more, as a new request with the same fields, when its
 * route said the intent is idempotent (NetworkFailureResult.resend). `resending` is true while that
 * second request is pending, so the page holds back the "couldn't be reached" message; once the second
 * request is lost too, or the resend is cancelled, it is false and the page shows it. It is also true
 * while anything else is being sent, since the message would be about an earlier press, and from then
 * on if the message had already shown. A later Save starts over. `firstLost` is the answer to the press
 * itself, when the one shown is its resend's.
 *
 * The resend waits NETWORK_RESEND_DELAY_MS and is cancelled if any navigation starts meanwhile (a
 * link, or a new Save): it must never post a page's old fields after the cook has moved on.
 *
 * It covers navigation `<Form method="post">` submissions to the route's own action, URL-encoded
 * (the default): it resends with `submit(fields, { method: "post" })`. It does not cover fetchers,
 * a form with its own `action`, or another encType.
 */
export function useResendLostSubmission<T>(actionData: T): { resending: boolean; firstLost: T } {
  const submit = useSubmit();
  const { state, formData } = useNavigation();
  const idle = state === "idle";
  const sending = formData !== undefined;
  // The lost result whose fields were sent again, set when the resend goes out.
  const resentFor = useRef<T>(undefined);
  // The lost result the page shows: a second loss, or one whose resend was cancelled.
  const [shown, setShown] = useState<{ result: T; firstLost: T; over?: boolean }>();
  // The lost result the person has been told about.
  const told = useRef<T>(undefined);
  const isShown = shown !== undefined && shown.result === actionData;
  const resendable = isNetworkFailureResult(actionData) && actionData.resend !== null;

  useEffect(() => {
    if (!isNetworkFailureResult(actionData) || actionData.resend === null) {
      resentFor.current = undefined;
      return;
    }
    if (isShown || resentFor.current === actionData) return;
    const resent = resentFor.current;
    // Something else pressed during the resend can be the one that was lost.
    const isResend = isNetworkFailureResult(resent) && JSON.stringify(resent.resend) === JSON.stringify(actionData.resend);
    if (isResend || !idle) {
      // The resend was lost too, or a navigation cancelled it: show this result. A later Save
      // starts over.
      setShown({ result: actionData, firstLost: isResend ? resent : actionData });
      resentFor.current = undefined;
      return;
    }
    const fields = actionData.resend;
    const timer = setTimeout(() => {
      resentFor.current = actionData;
      submit(fields, { method: "post" });
    }, NETWORK_RESEND_DELAY_MS);
    return () => clearTimeout(timer);
  }, [actionData, idle, isShown, submit]);

  useEffect(() => {
    if (!isShown) return;
    if (!sending) told.current = actionData;
    else if (told.current === actionData) setShown((current) => ({ ...current!, over: true }));
  }, [actionData, isShown, sending]);

  return { resending: resendable && (!isShown || sending || shown.over === true), firstLost: isShown ? shown.firstLost : actionData };
}
