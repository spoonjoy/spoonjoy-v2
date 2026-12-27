import { useCallback, useEffect, useState, type MouseEvent } from "react";
import { Timer } from "~/components/ouro/timer/timer";
import { TimerTray } from "~/components/ouro/timer/timer-tray";
import { useMediaQuery } from "~/lib/ouro/use-media-query";
import { useTimer, type TimerDoneEvent } from "~/lib/ouro/use-timer";
import { restoreCookTimer, type CookTimer } from "~/lib/cook-timers";

const LABELS = {
  start: "Start timer",
  pause: "Pause timer",
  resume: "Resume timer",
  cancel: "Cancel timer",
  restart: "Restart timer",
};
/** The cook step's ring says only "Start" under its ▶, as the Apple app does; the step names the timer. */
const RING_LABELS = { ...LABELS, start: "Start" };
const DONE = "Time's up";
/** A finished timer notifies only when it ended a moment ago, not when a page opens long after. */
const FRESH_MS = 60_000;

/**
 * What the idle ring says under its ▶, as the Apple app's does: tap on a touch screen and click with a mouse, and
 * checking the step's ingredients starts the timer too.
 */
function startHint(ingredientCount: number, touch: boolean): string {
  const start = touch ? "Tap to start" : "Click to start";
  if (ingredientCount === 0) return start;
  if (ingredientCount === 1) return `${start} or check it off`;
  if (ingredientCount === 2) return `${start} or check both`;
  return `${start} or check all ${ingredientCount}`;
}

/** The current step's timer, inside the cook-mode step page. */
export function CookStepTimer({ timer, ingredientCount }: { timer: CookTimer | undefined; ingredientCount: number }) {
  // The server can't tell the pointer, so its page says "Tap" until the browser answers.
  const touch = useMediaQuery("(pointer: coarse)", true);
  useEffect(() => {
    if (timer) restoreCookTimer(timer);
  }, [timer]);
  if (!timer) return null;
  // The one-book cook step (desk target.md, Cook step): the timer is the ring, with its time and
  // Start, Pause or Resume inside it, as the Apple app draws it: about 45% of a phone's width, so the
  // step's ingredients stay above the fold, with light tabular figures (see .sj-cook-timer).
  return (
    <Timer
      data-testid="cook-mode-timer"
      variant="ring"
      size="md"
      className="sj-cook-timer mt-5 w-full max-w-44 self-center"
      label={timer.label}
      hint={startHint(ingredientCount, touch)}
      duration={timer.duration}
      timerId={timer.timerId}
      labels={RING_LABELS}
      alert="repeat"
      onDone={(event) => notifyTimeUp(timer.label, event)}
    />
  );
}

/**
 * Every running, paused or finished timer that is not on the step in view, so a cook who moves on
 * can still see (and stop) the pasta timer from step 1. In cook mode its "Go to" opens that
 * step; on the recipe page the tray has no link.
 */
export function CookTimerTray({
  timers,
  currentStepNum,
  onGoToStep,
  onTimerChange,
}: {
  timers: readonly CookTimer[];
  currentStepNum?: number;
  onGoToStep?: (stepNum: number) => void;
  /** Called when any of the timers starts, stops, rings or is put away, and once as they first show. */
  onTimerChange?: () => void;
}) {
  // The tray's "Go to" is a link to #step-N; cook mode shows steps one at a time, so the click
  // opens the step instead of following the link.
  const goToStep = onGoToStep
    ? (event: MouseEvent<HTMLElement>) => {
        const link = (event.target as Element).closest<HTMLAnchorElement>('a[href*="#step-"]');
        if (!link) return;
        event.preventDefault();
        onGoToStep(Number(link.hash.slice("#step-".length)));
      }
    : undefined;
  return (
    <>
      <TimerTray
        data-testid="cook-timer-tray"
        label="Running timers"
        labels={LABELS}
        alert="repeat"
        onClickCapture={goToStep}
        timers={timers
          .filter((timer) => timer.stepNum !== currentStepNum)
          .map((timer) => ({
            timerId: timer.timerId,
            label: timer.label,
            duration: timer.duration,
            href: onGoToStep ? `#step-${timer.stepNum}` : undefined,
            onDone: (event) => notifyTimeUp(timer.label, event),
          }))}
      />
      <CookTimerAlerts timers={timers} onTimerChange={onTimerChange} />
    </>
  );
}

/**
 * What a cook sees and hears from across the room while a timer is up: the tab's title says so
 * until the timer is dismissed, and a cook who already allowed notifications gets one while the
 * tab is in the background.
 */
function CookTimerAlerts({ timers, onTimerChange }: { timers: readonly CookTimer[]; onTimerChange?: () => void }) {
  const [finished, setFinished] = useState<ReadonlyMap<string, { label: string; endedAt: number }>>(new Map());
  const report = useCallback((timer: CookTimer, endedAt: number | null) => {
    setFinished((current) => {
      if (current.get(timer.timerId)?.endedAt === (endedAt ?? undefined)) return current;
      const next = new Map(current);
      if (endedAt !== null) next.set(timer.timerId, { label: timer.label, endedAt });
      else next.delete(timer.timerId);
      return next;
    });
  }, []);
  const labels = [...finished.values()].map((timer) => timer.label).join("; ");
  useEffect(() => {
    if (!labels) return;
    const previousTitle = document.title;
    document.title = `${DONE}: ${labels}`;
    return () => {
      document.title = previousTitle;
    };
  }, [labels]);
  return (
    <>
      {timers.map((timer) => (
        <CookTimerWatch key={timer.timerId} timer={timer} onFinished={report} onChange={onTimerChange} />
      ))}
    </>
  );
}

function CookTimerWatch({ timer, onFinished, onChange }: {
  timer: CookTimer;
  onFinished: (timer: CookTimer, endedAt: number | null) => void;
  onChange?: () => void;
}) {
  const { status, endedAt } = useTimer({ duration: timer.duration, timerId: timer.timerId });
  useEffect(() => { restoreCookTimer(timer); }, [timer]);
  useEffect(() => onChange?.(), [status, onChange]);
  const done = status === "done";
  useEffect(() => onFinished(timer, done ? endedAt : null), [timer, done, endedAt, onFinished]);
  return null;
}

/** A system notification for a timer that just ended, while the tab is in the background. */
export function notifyTimeUp(label: string, event: TimerDoneEvent) {
  if (!event.first || Date.now() - event.endedAt > FRESH_MS) return;
  // Only notify when the cook already allowed notifications; never prompt from a timer.
  if (typeof window.Notification !== "function" || window.Notification.permission !== "granted") return;
  if (document.visibilityState !== "hidden") return;
  try {
    new window.Notification(DONE, { body: label, tag: "spoonjoy-cook-timer" });
  } catch {
    // Some browsers only allow notifications from a service worker.
  }
}
