import { startActionReport } from "~/lib/ouro/action-reports";

type SaveArgs = { request: Request; serverAction: () => Promise<unknown> };

// A saved recipe answers with a redirect to its own page. A signed-out save redirects too, to the sign-in page.
const SAVED_RECIPE = /^\/recipes\/[^/?#]+$/;

function openedSavedRecipe(answer: unknown): boolean {
  return answer instanceof Response && SAVED_RECIPE.test(answer.headers.get("Location") ?? "");
}

/**
 * The arguments of a route's clientAction, with its server call reported as the action `recipe-save`: whether the recipe
 * was saved and how long the answer took. `onActionReport` in `entry.client.tsx` says where reports go.
 */
export function reportRecipeSave<Args extends SaveArgs>(args: Args): Args {
  return {
    ...args,
    serverAction: async () => {
      const finish = startActionReport("recipe-save");
      try {
        const answer = await args.serverAction();
        finish(openedSavedRecipe(answer) ? "worked" : "failed");
        return answer;
      } catch (error) {
        // React Router throws a redirect, and a request that was stopped. Leaving the page doesn't stop a save.
        finish(openedSavedRecipe(error) ? "worked" : args.request.signal.aborted ? "cancelled" : "failed");
        throw error;
      }
    },
  };
}
