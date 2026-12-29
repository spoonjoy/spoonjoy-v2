import { Alert } from "~/components/ouro/alert/alert";
import { CopyButton } from "~/components/ouro/copy-button/copy-button";
import { TextField } from "~/components/ouro/text-field/text-field";
import type { OneTimeValue } from "~/lib/one-time-value";

/** A new link or token whose page gave way to the error page, to copy while it is still here. */
export function OneTimeValueNote({ label, value }: OneTimeValue) {
  return (
    // The value is a secret: analytics never records a click or an address in here.
    <div className="ph-no-capture mt-6 grid gap-3">
      <Alert tone="success" title={`Your new ${label.toLowerCase()} is ready`} description="Copy it now: Spoonjoy won't show it again." />
      <div className="flex items-end gap-2">
        <TextField label={label} value={value} readOnly className="grow" />
        <CopyButton value={value} label="Copy" />
      </div>
    </div>
  );
}
