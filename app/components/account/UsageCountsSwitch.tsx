import { useSyncExternalStore } from "react";
import { Switch } from "~/components/ouro/switch/switch";
import { browserSendsUsageCounts, setBrowserUsageCounts } from "~/domains/platform";
import { useQuietReload } from "~/lib/quiet-reload";

// Another tab may have changed it by the time this one is looked at again.
function onReturnToTab(check: () => void) {
  document.addEventListener("visibilitychange", check);
  return () => document.removeEventListener("visibilitychange", check);
}

/** The last row of account settings: whether this browser sends usage and error reports. */
export function UsageCountsSwitch({ initiallyOn }: { initiallyOn: boolean }) {
  const on = useSyncExternalStore(onReturnToTab, browserSendsUsageCounts, () => initiallyOn);
  const reload = useQuietReload();

  return (
    <Switch
      className="my-6"
      label="Send usage and error reports from this browser"
      description="Even when this is off, our servers keep a log of visits and errors."
      checked={on}
      onCheckedChange={(next) => {
        setBrowserUsageCounts(next);
        // Renders the switch as the browser kept it, and has the Worker set the cookie itself.
        void reload();
      }}
    />
  );
}
