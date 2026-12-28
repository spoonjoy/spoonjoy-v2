import { ApiAuthError } from "~/lib/api-auth.server";
import { SpoonjoyRefusal } from "~/lib/spoonjoy-refusal.server";
import { StepUpdateError } from "~/lib/recipe-steps-update.server";
import { SpoonAuthError, SpoonNotFoundError, SpoonValidationError } from "~/lib/recipe-spoon.server";
import { ActiveRecipeTitleConflictError } from "~/lib/recipe-title-uniqueness.server";
import { RecipeWriteInFlightError, RecipeWriteKeyConflictError } from "~/lib/recipe-write-dedupe.server";
import { ForkSourceNotFoundError, ForkTitleExhaustedError } from "~/lib/recipe-fork.server";
import { ObjectionableContentError } from "~/lib/objectionable-terms";
import { PlanEntryConflictError } from "~/domains/planning";

export function toolRefusal(error: unknown): { message: string; status: number } | null {
  if (error instanceof SpoonjoyRefusal) return error;
  if (error instanceof ApiAuthError && error.status < 500) return error;
  if (error instanceof SpoonNotFoundError || error instanceof ForkSourceNotFoundError) return { message: error.message, status: 404 };
  if (error instanceof SpoonAuthError) return { message: error.message, status: 403 };
  if (error instanceof ActiveRecipeTitleConflictError || error instanceof RecipeWriteInFlightError ||
      error instanceof RecipeWriteKeyConflictError || error instanceof ForkTitleExhaustedError || error instanceof PlanEntryConflictError) {
    return { message: error.message, status: 409 };
  }
  if (error instanceof StepUpdateError || error instanceof SpoonValidationError || error instanceof ObjectionableContentError) {
    return { message: error.message, status: 400 };
  }
  return null;
}
