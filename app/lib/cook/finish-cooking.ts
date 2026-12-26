import { useCallback, useEffect, useRef } from "react";
import { toast } from "~/lib/ouro/toast";

/**
 * Finish cooking, with its "Finished cooking" message. `finish` ends the cook and returns what puts it back.
 *
 * The message's Undo puts back the cook that was finished, so it goes once there is a newer one to overwrite, or
 * another recipe or page. It belongs to the controller rather than the view: a page may show cook mode and the recipe
 * as two views, and finishing closes the first.
 */
export function useFinishCooking(recipeId: string, inProgress: boolean, finish: () => () => void): () => void {
  const message = useRef<string | null>(null);
  const dropUndo = useCallback(() => {
    if (message.current !== null) toast.dismiss(message.current);
    message.current = null;
  }, []);
  useEffect(() => dropUndo, [recipeId, dropUndo]);
  useEffect(() => {
    if (inProgress) dropUndo();
  }, [inProgress, dropUndo]);
  return () => {
    const undo = finish();
    message.current = toast("Finished cooking", { action: { label: "Undo", onClick: undo } });
  };
}
