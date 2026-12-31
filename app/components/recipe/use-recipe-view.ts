import { createElement, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useFetcher, useNavigation } from "react-router";
import { tellWhenAnswered } from "~/domains/community-and-federation";
import { RECIPE_VIEW_CHOICES, RECIPE_VIEW_CHOICE_LABELS, type RecipeViewChoices } from "~/domains/cooking";
import { useStillHere } from "~/hooks/use-still-here";
import { toast } from "~/lib/ouro/toast";

/** The recipe page's action intent that saves a person's view. */
export const SAVE_RECIPE_VIEW_INTENT = "saveRecipeView";

/** What the save form posts: each changed choice as "true" or "false". */
function recipeViewFormData(change: Partial<RecipeViewChoices>): FormData {
  const form = new FormData();
  form.set("intent", SAVE_RECIPE_VIEW_INTENT);
  for (const [choice, on] of Object.entries(change)) form.set(choice, String(on));
  return form;
}

export type RecipeViewSaveStatus = "idle" | "saving" | "saved" | "failed";

interface SaveAnswer {
  success?: boolean;
  recipeView?: RecipeViewChoices;
  error?: string;
}

/** What the dialog says when Spoonjoy answered a save without keeping it, or didn't answer at all. */
export const NO_SAVE_ANSWER = "Your layout wasn't saved: Spoonjoy sent no answer to the save.";

type Choice = keyof RecipeViewChoices;

const unsavedToast = (send: number) => `recipe-view-unsaved-${send}`;

let sends = 0;
/** The last save that sent each choice, from any recipe. */
const lastSends = new Map<Choice, number>();
const readers = new Set<() => void>();

/** The choices only `send` still answers for: a later save tells its own outcome. */
const stillOf = (send: number, choices: Choice[]) => choices.filter((choice) => lastSends.get(choice) === send);

/** Numbers a save of `choices`, and takes away what was said of any earlier save they have now all replaced. */
function nextSend(choices: Choice[]): number {
  const send = ++sends;
  const replaced = new Set(choices.map((choice) => lastSends.get(choice)));
  for (const choice of choices) lastSends.set(choice, send);
  const waiting = new Set(lastSends.values());
  for (const earlier of replaced) if (earlier !== undefined && !waiting.has(earlier)) toast.dismiss(unsavedToast(earlier));
  for (const read of readers) read();
  return send;
}

function subscribe(read: () => void) {
  readers.add(read);
  return () => { readers.delete(read); };
}

/** What an unsaved message names, and how to save it: true on any page, for as long as the message stays. */
function HowToSave({ send, choices, signedOut }: { send: number; choices: Choice[]; signedOut: boolean }) {
  const names = useSyncExternalStore(subscribe, () => {
    const still = stillOf(send, choices);
    // With none left the message is on its way out.
    return new Intl.ListFormat("en").format((still.length ? still : choices).map((choice) => `“${RECIPE_VIEW_CHOICE_LABELS[choice]}”`));
  });
  return `${signedOut ? "Sign in, then open" : "Open"} Print and layout on a recipe to change ${names} again.`;
}

/**
 * The view the recipe page and its printed page follow. A change applies at once; signed in, it is also saved for
 * every recipe, and the status says whether the server kept it. Only what the cook changed here is sent, so a tab left
 * open doesn't put back what they have since changed on another device.
 *
 * While the dialog is open (`isOpen`) it says so when a save fails. Otherwise a message does, here or on whatever page
 * they have gone to.
 */
export function useRecipeView(saved: RecipeViewChoices, { canSave, isOpen }: { canSave: boolean; isOpen: boolean }) {
  const [chosen, setChosen] = useState(saved);
  const [unsaved, setUnsaved] = useState<Partial<RecipeViewChoices>>({});
  // The answer that was already here when the last save was sent, so it isn't read as that save's own.
  const [sent, setSent] = useState<{ send: number; before: SaveAnswer | undefined } | null>(null);
  const fetcher = useFetcher<SaveAnswer>();
  const here = useStillHere();
  const dialogOpen = useRef(isOpen);
  useEffect(() => { dialogOpen.current = isOpen; }, [isOpen]);
  // Said as the answer comes, because this page can be gone by then (tellSenderOutcome).
  const tell = (send: number, choices: Choice[], answer: SaveAnswer | undefined, signedOut: boolean) => {
    if (answer?.success === true || !stillOf(send, choices).length) return;
    // With no answer to read, the page they are on becomes the error page. Signed out, it becomes the login page.
    if (here.current && !signedOut && (dialogOpen.current || !answer)) return;
    let said = "Your layout may not be saved: Spoonjoy's answer was an error or didn't arrive.";
    if (signedOut) said = "Your layout wasn't saved: you were signed out.";
    else if (answer) said = answer.error ?? NO_SAVE_ANSWER;
    toast(said, {
      id: unsavedToast(send),
      tone: "destructive",
      description: createElement(HowToSave, { send, choices, signedOut }),
      duration: Infinity,
    });
  };
  const save = (change: Partial<RecipeViewChoices>) => {
    const form = recipeViewFormData(change);
    const choices = Object.keys(change) as Choice[];
    const send = nextSend(choices);
    tellWhenAnswered(form, (answer, signedOut) => tell(send, choices, answer, signedOut));
    void fetcher.submit(form, { method: "post" });
    setUnsaved(change);
    setSent({ send, before: fetcher.data });
  };
  let status: RecipeViewSaveStatus = "idle";
  if (sent) {
    if (fetcher.state !== "idle" || fetcher.data === sent.before) status = "saving";
    else status = fetcher.data!.success === true ? "saved" : "failed";
  }
  // Once saved, the page follows what is kept, which has the changes the cook made on other devices too.
  const view = (status === "saved" ? fetcher.data?.recipeView : null) ?? chosen;
  const change = (next: RecipeViewChoices) => {
    setChosen(next);
    if (!canSave) return;
    const changed = Object.fromEntries(RECIPE_VIEW_CHOICES.flatMap((choice) => (next[choice] === view[choice] ? [] : [[choice, next[choice]]])));
    // A save still on its way, or one that failed, goes along with this one.
    save(status === "saved" ? changed : { ...unsaved, ...changed });
  };
  // The open dialog says it now, with its Retry, unless it is about to go with the page.
  const staying = useNavigation().state === "idle";
  useEffect(() => {
    if (isOpen && staying && status === "failed") toast.dismiss(unsavedToast(sent!.send));
  }, [isOpen, staying, status, sent]);
  const failure = status === "failed" ? fetcher.data?.error ?? NO_SAVE_ANSWER : null;
  return { view, change, retry: () => save(unsaved), status, failure };
}
