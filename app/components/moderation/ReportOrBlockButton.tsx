import { useEffect, useRef, useState } from "react";
import { useFetcher, useNavigation } from "react-router";
import { tellWhenAnswered, type ModerationAnswer } from "~/domains/community-and-federation";
import { useFormElsewhere } from "~/hooks/use-send-elsewhere";
import { Button } from "~/components/ouro/button/button";
import { Dialog } from "~/components/ouro/dialog/dialog";
import { RadioGroup } from "~/components/ouro/radio-group/radio-group";
import { Separator } from "~/components/ouro/separator/separator";
import { Text } from "~/components/ouro/text/text";
import { TextArea } from "~/components/ouro/text-field/text-area";
import { toast } from "~/lib/ouro/toast";

// The report and block reasons the server accepts (app/lib/moderation.server.ts).
export const REPORT_REASON_OPTIONS = [
  { value: "offensive", label: "Offensive or objectionable" },
  { value: "harassment", label: "Harassment or abuse" },
  { value: "spam", label: "Spam" },
  { value: "copyright", label: "Copyright" },
  { value: "other", label: "Something else" },
] as const;

export interface ReportOrBlockButtonProps {
  /** What the report is about. */
  targetType: "recipe" | "chef" | "spoon" | "cookbook";
  targetId: string;
  /** The chef behind it, who can be blocked from the same dialog. */
  chefId: string;
  chefUsername: string;
  /** How the dialog names the content, such as "this recipe". */
  targetLabel: string;
  triggerTestId?: string;
}

const NO_REASON = "Spoonjoy didn't record that and sent back no reason. Try again.";

/**
 * One "Report" control: a dialog to report the content to Spoonjoy's moderators, and to block its
 * chef. Either one hides the content from this chef at once (the page reloads its data after).
 */
export function ReportOrBlockButton({ targetType, targetId, chefId, chefUsername, targetLabel, triggerTestId }: ReportOrBlockButtonProps) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const fetcher = useFetcher<ModerationAnswer>();
  const leaving = useNavigation().state !== "idle";
  // Whether the dialog, or just the page, will be there to show an answer that comes later.
  const showing = useRef<"dialog" | "page" | "nothing">("nothing");
  useEffect(() => {
    showing.current = leaving ? "nothing" : open ? "dialog" : "page";
    return () => { showing.current = "nothing"; };
  }, [open, leaving]);
  // The answer a message has already told, so the dialog doesn't tell it again.
  const [told, setTold] = useState<ModerationAnswer>();

  // Said as the answer comes, not by this component: it can be off the page by then (tellSenderOutcome).
  const tell = (intent: "report" | "block", toastId: string) => (answer: ModerationAnswer | undefined) => {
    if (answer?.success === true) {
      setOpen(false);
      toast(
        intent === "block"
          ? `You blocked @${chefUsername}. You won't see their recipes, cookbooks or cooks.`
          : "Thanks. Spoonjoy reviews every report within 24 hours, and you won't see this again.",
        { tone: "success" },
      );
      return;
    }
    // An open dialog shows a refusal beside what they sent. With no answer to read, the page they are on becomes the error page.
    if (showing.current === "dialog" || (!answer && showing.current === "page")) return;
    setTold(answer);
    toast(intent === "block" ? `Blocking @${chefUsername} didn't work.` : "Your report didn't go through.", {
      id: toastId,
      tone: "destructive",
      description: answer?.error ?? NO_REASON,
      duration: Infinity,
    });
  };
  const onSend = (intent: "report" | "block") => (form: HTMLFormElement) => {
    const toastId = intent === "block" ? `block ${chefId}` : `report ${targetType} ${targetId}`;
    // Trying again takes away what was said about the last try.
    toast.dismiss(toastId);
    tellWhenAnswered(form, tell(intent, toastId));
  };
  const report = useFormElsewhere(fetcher, "routes/moderation", onSend("report"));
  const block = useFormElsewhere(fetcher, "routes/moderation", onSend("block"));
  const sending = fetcher.formData?.get("intent");
  const reporting = report.loading || sending === "report";
  const blocking = block.loading || sending === "block";
  // Read the answer while the page is still reloading, so a refusal shows at once.
  const answer = fetcher.state === "submitting" ? undefined : fetcher.data;
  const failure = answer?.success === false && answer !== told ? answer.error ?? NO_REASON : null;

  return (
    <>
      <Button type="button" variant="outline" tone="secondary" onClick={() => setOpen(true)} data-testid={triggerTestId}>
        Report
      </Button>
      <Dialog open={open} onOpenChange={setOpen} size="md" title={`Report ${targetLabel}`}>
        <fetcher.Form method="post" action="/moderation" onSubmit={report.onSubmit} className="grid gap-4">
          <input type="hidden" name="intent" value="report" />
          <input type="hidden" name="sendId" />
          <input type="hidden" name="targetType" value={targetType} />
          <input type="hidden" name="targetId" value={targetId} />
          <RadioGroup
            legend="What's wrong?"
            name="reason"
            required
            value={reason}
            onValueChange={setReason}
            options={REPORT_REASON_OPTIONS.map((option) => ({ ...option }))}
          />
          <TextArea name="details" label="Anything else (optional)" rows={3} />
          {failure ? <Text role="alert" tone="destructive" size="sm">{failure}</Text> : null}
          <div className="flex justify-end">
            <Button type="submit" loading={reporting} loadingLabel="Sending report" disabled={blocking || !reason}>Send report</Button>
          </div>
        </fetcher.Form>
        <Separator className="my-5" />
        <fetcher.Form method="post" action="/moderation" onSubmit={block.onSubmit} className="grid gap-3">
          <input type="hidden" name="intent" value="block" />
          <input type="hidden" name="sendId" />
          <input type="hidden" name="chefId" value={chefId} />
          <Text tone="muted" size="sm">
            Blocking @{chefUsername} hides their recipes, cookbooks, cooks and profile from you, and stops their notifications. You can unblock them in Settings.
          </Text>
          <div className="flex justify-end">
            <Button type="submit" variant="outline" tone="destructive" loading={blocking} loadingLabel="Blocking" disabled={reporting}>Block @{chefUsername}</Button>
          </div>
        </fetcher.Form>
      </Dialog>
    </>
  );
}
