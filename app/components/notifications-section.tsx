import { Card } from "~/components/ouro/card/card";
import { useEffect, useState } from "react";
import { Text } from "~/components/ouro/text/text";
import { Button } from "~/components/ouro/button/button";
import { checkAccount, noteAnswer } from "~/lib/one-time-value";
import { toast } from "~/lib/ouro/toast";
import { Fieldset } from "~/components/ouro/field/fieldset";
import { Switch } from "~/components/ouro/switch/switch";
import { Dialog } from "~/components/ouro/dialog/dialog";
import {
  isPushSupported,
  isIosNonStandalone,
  subscribeToPush,
  unsubscribeFromPush,
} from "~/lib/push-client";


export interface NotificationPreferenceFlags {
  notifySpoonOnMyRecipe: boolean;
  notifyForkOfMyRecipe: boolean;
  notifyCookbookSaveOfMine: boolean;
  notifyFellowChefOriginCook: boolean;
}

const DEFAULT_PREFS: NotificationPreferenceFlags = {
  notifySpoonOnMyRecipe: true,
  notifyForkOfMyRecipe: true,
  notifyCookbookSaveOfMine: true,
  notifyFellowChefOriginCook: true,
};

export interface NotificationsSectionProps {
  initiallySubscribed: boolean;
  initialPreferences?: NotificationPreferenceFlags;
}

const FAILURE_COPY: Record<string, string> = {
  permission_denied: "Permission was denied — re-enable notifications in your browser to continue.",
  permission_dismissed: "Notifications need permission. Tap Enable again to try once more.",
  unsupported: "Notifications are not available on this browser.",
  public_key_unavailable: "Notifications can't be switched on yet: Spoonjoy's server has no push key set up.",
  server_error: "Notifications didn't switch on: Spoonjoy's server refused the subscription. Try again in a moment.",
};

const PREF_LABELS: Array<{
  key: keyof NotificationPreferenceFlags;
  label: string;
  description?: string;
}> = [
  { key: "notifySpoonOnMyRecipe", label: "Someone cooks my recipe" },
  { key: "notifyForkOfMyRecipe", label: "Someone forks my recipe" },
  {
    key: "notifyCookbookSaveOfMine",
    label: "Someone saves my recipe to a cookbook",
    description: "A save without a cookbook is private, so you won't hear about it.",
  },
  {
    key: "notifyFellowChefOriginCook",
    label: "A fellow chef cooks a new recipe of their own",
    description: "Fellow chefs are the people whose recipes you've cooked, forked or saved to a cookbook.",
  },
];

/** A switch's outcome takes the place of an earlier save's, and a refusal can mean the tab is signed out by now. */
async function noteSave(saved: boolean) {
  noteAnswer();
  if (!saved) await checkAccount();
}

export function NotificationsSection({
  initiallySubscribed,
  initialPreferences,
}: NotificationsSectionProps) {
  const [support, setSupport] = useState<ReturnType<typeof isPushSupported>>({
    supported: true,
  });
  const [subscribed, setSubscribed] = useState(initiallySubscribed);
  const [busy, setBusy] = useState(false);
  const [prefs, setPrefs] = useState<NotificationPreferenceFlags>(
    initialPreferences ?? DEFAULT_PREFS,
  );
  const [iosDialogOpen, setIosDialogOpen] = useState(false);

  useEffect(() => {
    setSupport(isPushSupported());
  }, []);

  if (!support.supported) {
    return (
      <Card as="section" headingLevel={2} stackBelow="sm" className="my-4" title="Notifications">
        <Text tone="muted" className="mt-2">
          Not supported on this browser ({support.reason}).
        </Text>
      </Card>
    );
  }

  async function onEnable() {
    if (isIosNonStandalone()) {
      setIosDialogOpen(true);
      return;
    }
    setBusy(true);
    try {
      const result = await subscribeToPush();
      await noteSave(result.ok);
      if (result.ok) {
        setSubscribed(true);
        toast("Notifications enabled.", { tone: "success" });
      } else {
        const msg = FAILURE_COPY[result.reason] ?? "Notifications didn't switch on, and the browser gave no reason.";
        toast(msg, { tone: "destructive" });
      }
    } finally {
      setBusy(false);
    }
  }

  async function onDisable() {
    setBusy(true);
    try {
      const result = await unsubscribeFromPush();
      await noteSave(result.ok);
      if (result.ok) {
        setSubscribed(false);
        toast("Notifications disabled.");
      } else {
        toast("Notifications are still on: the browser kept the subscription. Try again.", { tone: "destructive" });
      }
    } finally {
      setBusy(false);
    }
  }

  async function onTogglePreference(
    key: keyof NotificationPreferenceFlags,
    nextValue: boolean,
  ) {
    const previous = prefs[key];
    setPrefs((p) => ({ ...p, [key]: nextValue }));
    try {
      const res = await fetch("/api/push/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [key]: nextValue }),
      });
      if (!res.ok) {
        throw new Error(`status ${res.status}`);
      }
      noteAnswer();
    } catch {
      // Rollback on failure.
      setPrefs((p) => ({ ...p, [key]: previous }));
      toast("That setting is back as it was: Spoonjoy's server didn't save the change. Try again.", { tone: "destructive" });
      await noteSave(false);
    }
  }

  return (
    <Card as="section" headingLevel={2} stackBelow="sm" className="my-4" title="Notifications">
      {subscribed ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <Text tone="muted">Notifications enabled.</Text>
          <Button type="button" variant="outline" tone="secondary" onClick={onDisable} disabled={busy}>
            Disable
          </Button>
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <Text tone="muted">Get a ping when someone cooks or forks your recipe, or saves it to a cookbook.</Text>
          <Button type="button" onClick={onEnable} disabled={busy}>
            Enable notifications
          </Button>
        </div>
      )}

      <Fieldset legend="What to notify me about" className="mt-6 gap-3">
        {PREF_LABELS.map(({ key, label, description }) => (
          <Switch
            key={key}
            label={label}
            description={description}
            checked={prefs[key]}
            disabled={!subscribed}
            onCheckedChange={(next) => onTogglePreference(key, next)}
          />
        ))}
      </Fieldset>

      <Dialog
        open={iosDialogOpen}
        onOpenChange={setIosDialogOpen}
        title="Add Spoonjoy to your Home Screen first"
        description="Tap Share → Add to Home Screen, then open Spoonjoy from your Home Screen and try again."
        footer={(
          <Button type="button" onClick={() => setIosDialogOpen(false)}>
            Got it
          </Button>
        )}
      >{null}</Dialog>
    </Card>
  );
}
