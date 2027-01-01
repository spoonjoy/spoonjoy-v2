import { Heading } from "~/components/ouro/text/heading";
import { Empty } from "~/components/ouro/empty/empty";
import type { Route } from "./+types/recipes.$id.edit";
import { Form, redirect, data, useActionData, useLoaderData, useNavigate, useNavigation, useSubmit, useFetcher } from "react-router";
import { getCloudflareEnv, getRequestDb } from "~/lib/route-platform.server";
import { requestD1 } from "~/lib/d1-read.server";
import {
  deleteRecipeStepOnD1,
  RECIPE_CHANGED_MESSAGE,
  recipeEditorUnavailable,
  saveRecipeEditOnD1,
  stepDeletionRaceAnswer,
  stepSwapRaceAnswer,
  swapRecipeStepsOnD1,
} from "~/lib/recipe-d1-edits.server";
import { isD1GuardFailure } from "~/lib/d1-write.server";
import { sentForm } from "~/lib/d1-write-retry.server";
import { useWriteToken } from "~/hooks/use-write-token";
import { requireUserId } from "~/lib/session.server";
import { Alert } from "~/components/ouro/alert/alert";
import { Link } from "~/components/ouro/link/link";
import { CookbookPage } from "~/components/cookbook/page";
import { PageHeader } from "~/components/ouro/page-header/page-header";
import { RecipeBuilder, type RecipeBuilderData } from "~/components/recipe/RecipeBuilder";
import { ImportedRecipeNotice } from "~/components/recipe/RecipeImportPanel";
import {
  validateTitle,
  validateDescription,
  validateServings,
} from "~/lib/validation";
import { validateStepReorderComplete } from "~/lib/step-reorder-validation.server";
import { validateStepDeletion } from "~/lib/step-deletion-validation.server";
import {
  deleteStoredImageWithCapture,
  hasUploadedImageFile,
  imageUploadFormDataWithinLimit,
  RECIPE_IMAGE_TYPES,
  storeImage,
  validateImageFileForStorage,
} from "~/lib/image-storage.server";
import { captureException, resolvePostHogServerConfig } from "~/lib/analytics-server";
import { RECIPE_IMAGE_SIZE_MESSAGE, RECIPE_IMAGE_TYPE_MESSAGE } from "~/lib/recipe-image";
import { ACTIVE_RECIPE_TITLE_CONFLICT_ERROR, validateActiveRecipeTitleUnique } from "~/lib/recipe-title-uniqueness.server";
import { createCover, getRecipeCoverImageUrl, setActiveRecipeCover } from "~/lib/recipe-cover.server";
import { scheduleSpoonCoverStylization } from "~/lib/spoon-cover-stylization.server";
import { runAfterRecipeSave } from "~/lib/recipe-save-follow-up.server";
import {
  touchNativeSyncCookbooksForRecipeOperation,
  touchNativeSyncRecipeOperation,
} from "~/lib/native-sync-invalidation.server";
import { Button } from "~/components/ouro/button/button";
import { ConfirmDialog } from "~/components/ouro/dialog/confirm-dialog";
import { startTransition, useEffect, useRef, useState } from "react";
import { parseRecipeVisibility, type RecipeVisibility } from "~/domains/kitchen";
import { keepPageWhenLost } from "~/lib/lost-request";
import { reportRecipeSave } from "~/lib/recipe-save-report";

interface ActionData {
  errors?: {
    title?: string;
    description?: string;
    servings?: string;
    image?: string;
    general?: string;
    reorder?: string;
    stepDeletion?: string;
  };
  success?: boolean;
  /** On a 409 edit conflict: the recipe's updatedAt now, so saving again keeps this version. */
  currentUpdatedAt?: string;
}

/** Shown when the recipe changed after the page loaded it, so the save was not applied. */
const RECIPE_EDIT_CONFLICT_MESSAGE =
  "This recipe changed after you opened it, maybe by an earlier try to save it, in another tab or in the app. This save changed nothing. Save again to keep your version, or reload the page to see what is saved.";

/** The form's expectedUpdatedAt: the recipe's updatedAt as the page loaded it. */
function parseExpectedUpdatedAt(value: FormDataEntryValue | null): Date | undefined {
  const parsed = typeof value === "string" && value ? new Date(value) : undefined;
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed : undefined;
}

/** The loaded recipe's updatedAt for the form; empty (no precondition) if the loader gave none. */
function loadedUpdatedAt(updatedAt: Date | string | undefined): string {
  return updatedAt ? new Date(updatedAt).toISOString() : "";
}

function editConflict(currentUpdatedAt: Date) {
  return data(
    { errors: { general: RECIPE_EDIT_CONFLICT_MESSAGE }, currentUpdatedAt: currentUpdatedAt.toISOString() },
    { status: 409 },
  );
}

export function meta({ data }: Route.MetaArgs) {
  if (!data) {
    return [
      { title: "Edit recipe - Spoonjoy" },
      { name: "description", content: "Edit this Spoonjoy recipe." },
    ];
  }
  return [
    { title: `Edit ${data.recipe.title} - Spoonjoy` },
    { name: "description", content: `Edit "${data.recipe.title}" on Spoonjoy.` },
  ];
}

export async function loader({ request, params, context }: Route.LoaderArgs) {
  const userId = await requireUserId(request, "/login", context.cloudflare?.env);
  const { id } = params;

  const database = await getRequestDb(context);

  const recipe = await database.recipe.findUnique({
    where: { id },
    include: {
      covers: {
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      },
      steps: {
        orderBy: {
          stepNum: "asc",
        },
        include: {
          ingredients: {
            include: {
              unit: true,
              ingredientRef: true,
            },
          },
        },
      },
    },
  });

  if (!recipe || recipe.deletedAt) {
    throw new Response("Recipe not found", { status: 404 });
  }

  if (recipe.chefId !== userId) {
    throw new Response("Unauthorized", { status: 403 });
  }

  const coverImageUrl = getRecipeCoverImageUrl(recipe, recipe.covers);

  // Transform steps data for RecipeBuilder
  const formattedSteps = recipe.steps.map((step) => ({
    id: step.id,
    stepNum: step.stepNum,
    stepTitle: step.stepTitle || undefined,
    description: step.description,
    duration: step.duration || undefined,
    ingredients: step.ingredients.map((ing) => ({
      quantity: ing.quantity,
      unit: ing.unit!.name,
      ingredientName: ing.ingredientRef!.name,
    })),
  }));

  const imported = new URL(request.url).searchParams.get("imported") === "1";

  // A stored level the editor can't name shows as the most closed one.
  const visibility = parseRecipeVisibility(recipe.visibility) ?? "private";

  return { recipe, coverImageUrl, formattedSteps, imported, visibility };
}

// A save carries a photo, so it is the one form here sent as multipart; a step's move or delete is not.
export async function clientAction(args: Route.ClientActionArgs) {
  const isSave = args.request.headers.get("Content-Type")?.startsWith("multipart/form-data");
  return keepPageWhenLost(isSave ? reportRecipeSave(args) : args);
}

export async function action({ request, params, context }: Route.ActionArgs) {
  const userId = await requireUserId(request, "/login", context.cloudflare?.env);
  const { id } = params;
  // The recipe image is the only large field, so the body is read through the image upload
  // limit: an oversized upload is refused before it is buffered whole.
  const formData = await imageUploadFormDataWithinLimit(request);
  if (!formData) {
    return data({ errors: { image: RECIPE_IMAGE_SIZE_MESSAGE } }, { status: 413 });
  }
  const intent = formData.get("intent")?.toString();

  const database = await getRequestDb(context);

  // Verify ownership
  const recipe = await database.recipe.findUnique({
    where: { id },
    select: {
      chefId: true,
      deletedAt: true,
      updatedAt: true,
    },
  });

  if (!recipe || recipe.deletedAt) {
    throw new Response("Recipe not found", { status: 404 });
  }

  if (recipe.chefId !== userId) {
    throw new Response("Unauthorized", { status: 403 });
  }

  if (intent === "reorderStep") {
    const stepId = formData.get("stepId")?.toString();
    const direction = formData.get("direction")?.toString();

    if (stepId && (direction === "up" || direction === "down")) {
      const step = await database.recipeStep.findUnique({
        where: { id: stepId },
        select: { stepNum: true, recipeId: true },
      });

      if (step && step.recipeId === id) {
        // Where the step was when the button was drawn (an older page doesn't say). The same press sent
        // again after its answer was lost finds the step where it would put it, and moves nothing.
        const drawnAt = Number(formData.get("stepNum")) || step.stepNum;
        const targetStepNum = direction === "up" ? drawnAt - 1 : drawnAt + 1;
        if (step.stepNum === targetStepNum) return data({ success: true });
        if (step.stepNum !== drawnAt) return data({ errors: { reorder: RECIPE_CHANGED_MESSAGE } }, { status: 409 });

        const validationResult = await validateStepReorderComplete(database, id, step.stepNum, targetStepNum);
        if (!validationResult.valid) {
          return data({ errors: { reorder: validationResult.error } }, { status: 400 });
        }

        const targetStep = await database.recipeStep.findUnique({
          where: {
            recipeId_stepNum: {
              recipeId: id,
              stepNum: targetStepNum,
            },
          },
        });

        const d1 = requestD1(context);
        if (targetStep && d1) {
          try {
            await swapRecipeStepsOnD1(d1, {
              recipeId: id,
              stepId,
              stepNum: step.stepNum,
              targetStepId: targetStep.id,
              targetStepNum,
            });
          } catch (error) {
            // A step moved or went away, or the step gained an output dependency the move
            // would break, in between; nothing was swapped.
            const unavailable = recipeEditorUnavailable(error, "reorder");
            if (unavailable) return unavailable;
            if (!isD1GuardFailure(error)) throw error;
            const now = await database.recipeStep.findUnique({ where: { id: stepId }, select: { stepNum: true } });
            if (now?.stepNum === targetStepNum) return data({ success: true });
            const answer = await stepSwapRaceAnswer(database, id, stepId, direction);
            return data({ errors: { reorder: answer.error } }, { status: answer.status });
          }

          return data({ success: true });
        }

        if (targetStep) {
          const tempStepNum = -1;

          await database.$transaction([
            database.recipeStep.update({
              where: { id: stepId },
              data: { stepNum: tempStepNum },
            }),
            database.recipeStep.update({
              where: { id: targetStep.id },
              data: { stepNum: step.stepNum },
            }),
            database.recipeStep.update({
              where: { id: stepId },
              data: { stepNum: targetStepNum },
            }),
            touchNativeSyncRecipeOperation(database, id),
          ]);

          return data({ success: true });
        }
      }
    }
  }

  if (intent === "deleteStep") {
    const stepId = formData.get("stepId")?.toString();

    if (!stepId) {
      return data({ errors: { stepDeletion: "Step not found" } }, { status: 400 });
    }

    const step = await database.recipeStep.findUnique({
      where: { id: stepId },
      select: { id: true, recipeId: true, stepNum: true },
    });

    if (!step || step.recipeId !== id) {
      return data({ errors: { stepDeletion: "Step not found" } }, { status: 404 });
    }

    const validationResult = await validateStepDeletion(database, id, step.stepNum);
    if (!validationResult.valid) {
      return data(
        { errors: { stepDeletion: validationResult.error } },
        { status: 400 }
      );
    }

    const d1 = requestD1(context);
    if (d1) {
      try {
        await deleteRecipeStepOnD1(d1, { recipeId: id, stepId, stepNum: step.stepNum });
      } catch (error) {
        // The step moved, went away or gained a dependent step in between; nothing was deleted.
        const unavailable = recipeEditorUnavailable(error, "stepDeletion");
        if (unavailable) return unavailable;
        if (!isD1GuardFailure(error)) throw error;
        const answer = await stepDeletionRaceAnswer(database, id, stepId);
        return data({ errors: { stepDeletion: answer.error } }, { status: answer.status });
      }
    } else {
      await database.$transaction([
        database.recipeStep.delete({
          where: { id: stepId },
        }),
        touchNativeSyncRecipeOperation(database, id),
      ]);
    }

    return data({ success: true });
  }

  const title = formData.get("title")?.toString() || "";
  const description = formData.get("description")?.toString() || "";
  const servings = formData.get("servings")?.toString() || "";
  const imageEntry = formData.get("image");
  const imageFile = hasUploadedImageFile(imageEntry) ? imageEntry : null;
  const clearImage = formData.get("clearImage")?.toString() === "true";
  // Sent by the page, so a save never silently overwrites a change made after the page loaded.
  // Without it (an older page, a scripted post) the save applies as it always has.
  const expectedUpdatedAt = parseExpectedUpdatedAt(formData.get("expectedUpdatedAt"));

  const errors: ActionData["errors"] = {};

  // Validation
  const titleResult = validateTitle(title);
  if (!titleResult.valid) {
    errors.title = titleResult.error;
  }

  const descriptionResult = validateDescription(description || null);
  if (!descriptionResult.valid) {
    errors.description = descriptionResult.error;
  }

  const servingsResult = validateServings(servings || null);
  if (!servingsResult.valid) {
    errors.servings = servingsResult.error;
  }

  if (imageFile) {
    const imageError = await validateImageFileForStorage(imageFile, {
      allowedTypes: RECIPE_IMAGE_TYPES,
      messages: {
        invalidType: RECIPE_IMAGE_TYPE_MESSAGE,
        fileTooLarge: RECIPE_IMAGE_SIZE_MESSAGE,
      },
    });

    if (imageError) {
      errors.image = imageError;
    }
  }

  if (Object.keys(errors).length > 0) {
    return data({ errors }, { status: 400 });
  }

  const titleUniquenessResult = await validateActiveRecipeTitleUnique(database, {
    chefId: userId,
    title,
    excludeRecipeId: id,
  });
  if (!titleUniquenessResult.valid) {
    return data({ errors: { title: titleUniquenessResult.error } }, { status: 400 });
  }

  // A save without a visibility level keeps the stored one.
  const chosenVisibility = parseRecipeVisibility(formData.get("visibility"));
  const updateData: { title: string; description: string | null; servings: string | null; visibility?: RecipeVisibility } = {
    title: title.trim(),
    description: description.trim() || null,
    servings: servings.trim() || null,
    ...(chosenVisibility ? { visibility: chosenVisibility } : {}),
  };
  // An uploaded cover's id comes from the form, so the same save sent again after its answer was
  // lost finds the cover the first one saved.
  const coverId = expectedUpdatedAt
    ? (await sentForm(`recipe-cover:${id}`, userId, formData, "saveToken")).id
    : crypto.randomUUID();
  const alreadySaved = async () => {
    const saved = await database.recipe.findFirst({
      where: { id, ...updateData, ...(imageFile ? { covers: { some: { id: coverId } } } : clearImage ? { coverMode: "none" } : {}) },
      select: { id: true },
    });
    return saved ? redirect(`/recipes/${id}`) : null;
  };

  if (expectedUpdatedAt && recipe.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
    return (await alreadySaved()) ?? editConflict(recipe.updatedAt);
  }

  const cloudflareEnv = getCloudflareEnv(context);
  const photosBucket = cloudflareEnv?.PHOTOS;
  let uploadedImageUrl: string | null = null;

  if (imageFile) {
    try {
      uploadedImageUrl = await storeImage({
        bucket: photosBucket,
        file: imageFile,
        namespace: `recipes/${userId}/${id}`,
      });
    } catch {
      return data(
        { errors: { image: "Failed to upload image. Please try again." } },
        { status: 500 }
      );
    }
  }

  // The uploaded cover, once the save has committed it. Stylization follows the save.
  let savedCover: { id: string; imageUrl: string } | null = null;
  try {
    const d1 = requestD1(context);
    if (d1) {
      // One atomic batch: the fields, the uploaded or cleared cover and the cookbook touch.
      await saveRecipeEditOnD1(d1, {
        recipeId: id,
        chefId: userId,
        fields: updateData,
        expectedUpdatedAt,
        cover: uploadedImageUrl
          ? { kind: "upload", coverId, imageUrl: uploadedImageUrl, createdById: userId }
          : clearImage ? { kind: "clear" } : null,
      });
      if (uploadedImageUrl) savedCover = { id: coverId, imageUrl: uploadedImageUrl };
    } else {
      // Without a D1 binding (local development and tests) the save runs through Prisma: the
      // fields and cookbook touch, then the uploaded cover made active, or the cleared cover.
      const updatedAt = new Date();
      await database.$transaction([
        database.recipe.update({
          where: { id },
          data: { ...updateData, updatedAt },
        }),
        touchNativeSyncCookbooksForRecipeOperation(database, id, updatedAt),
      ]);

      if (uploadedImageUrl) {
        const uploadedCover = await createCover(database, {
          id: coverId,
          recipeId: id,
          imageUrl: uploadedImageUrl,
          sourceType: "chef-upload",
          status: "ready",
          createdById: userId,
          sourceImageUrl: uploadedImageUrl,
          generationStatus: "none",
        });
        await setActiveRecipeCover(database, {
          recipeId: id,
          coverId: uploadedCover.id,
          variant: "image",
        });
        savedCover = { id: uploadedCover.id, imageUrl: uploadedImageUrl };
      } else if (clearImage) {
        const clearedAt = new Date();
        await database.$transaction([
          database.recipe.update({
            where: { id },
            data: {
              activeCoverId: null,
              activeCoverVariant: null,
              coverMode: "none",
              updatedAt: clearedAt,
            },
          }),
          touchNativeSyncCookbooksForRecipeOperation(database, id, clearedAt),
        ]);
      }
    }
  } catch (error) {
    const postHogConfig = cloudflareEnv
      ? resolvePostHogServerConfig(cloudflareEnv)
      : ({ enabled: false, reason: "missing-key" } as const);
    const waitUntil = context.cloudflare?.ctx?.waitUntil
      ? context.cloudflare.ctx.waitUntil.bind(context.cloudflare.ctx)
      : undefined;
    const deleteUpload = async () => {
      if (!uploadedImageUrl) return;
      await deleteStoredImageWithCapture({
        bucket: photosBucket,
        imageUrl: uploadedImageUrl,
        event: "spoonjoy.storage.orphan_cleanup_failed",
        postHogConfig,
        waitUntil,
        distinctId: userId,
        extras: { surface: "recipe_edit" },
      });
    };
    // The save lost a race, so nothing was written. Nothing else would ever remove the upload,
    // so it is deleted; this is an expected outcome, not a server fault, so nothing is captured.
    // Answer as the checks above now do: the recipe was deleted in between, someone else
    // changed it, or another recipe took the title.
    if (isD1GuardFailure(error)) {
      await deleteUpload();
      const current = await database.recipe.findUnique({ where: { id }, select: { deletedAt: true, updatedAt: true } });
      if (!current || current.deletedAt) {
        throw new Response("Recipe not found", { status: 404 });
      }
      if (expectedUpdatedAt && current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
        return (await alreadySaved()) ?? editConflict(current.updatedAt);
      }
      return data({ errors: { title: ACTIVE_RECIPE_TITLE_CONFLICT_ERROR } }, { status: 400 });
    }
    // The database was briefly unavailable and every try failed: a retryable 503 the form shows,
    // keeping what the cook entered. The upload is kept: the last try may still commit, with a
    // cover pointing at it.
    const unavailable = recipeEditorUnavailable(error);
    if (unavailable) return unavailable;
    // The recipe update threw after a replacement image landed in R2. Capture
    // the real failure (previously discarded), then decide what to do with the
    // upload; a failed delete is captured too.
    if (postHogConfig.enabled) {
      const capture = captureException(postHogConfig, {
        error,
        distinctId: userId,
        route: new URL(request.url).pathname,
        method: request.method,
      });
      if (waitUntil) {
        waitUntil(capture);
      } else {
        void capture;
      }
    }
    // A thrown save is not proof that nothing was written: on D1 an error can be reported after
    // the batch committed, and without D1 the writes are separate statements, so an early one may
    // have committed. So look for a cover row pointing at the upload before deleting it. If there
    // is one, the save landed and is answered as a success. If the lookup itself fails, the upload
    // is kept: an unreferenced image is harmless, a cover pointing at a deleted one is not.
    const landedCover = uploadedImageUrl
      ? await database.recipeCover
        .findFirst({ where: { recipeId: id, imageUrl: uploadedImageUrl }, select: { id: true, imageUrl: true } })
        .catch(() => undefined)
      : null;
    if (!landedCover) {
      if (landedCover === null) await deleteUpload();
      return data(
        { errors: { general: "Failed to update recipe. Please try again." } },
        { status: 500 }
      );
    }
    savedCover = landedCover;
  }

  // The save is committed and the saved cover points at the upload. From here a failure is
  // captured, never answered as a failed save and never a reason to delete the upload.
  const committedCover = savedCover;
  if (committedCover) {
    await runAfterRecipeSave(() => scheduleSpoonCoverStylization({
      db: database,
      userId,
      recipeId: id,
      coverId: committedCover.id,
      rawPhotoUrl: committedCover.imageUrl,
      recipeTitle: updateData.title,
      env: cloudflareEnv,
      bucket: photosBucket,
      sourceType: "chef-upload",
    }), {
      env: cloudflareEnv,
      waitUntil: context.cloudflare?.ctx?.waitUntil
        ? context.cloudflare.ctx.waitUntil.bind(context.cloudflare.ctx)
        : undefined,
      distinctId: userId,
      request,
      surface: "recipe_edit",
    });
  }

  return redirect(`/recipes/${id}`);
}

export default function EditRecipe() {
  const { recipe, coverImageUrl, formattedSteps, imported, visibility } = useLoaderData<typeof loader>();
  const actionData = useActionData<ActionData>();
  const [initialActionData] = useState(actionData);
  const saveFetcher = useFetcher<ActionData>();
  const [saveAnswer, setSaveAnswer] = useState<ActionData>();
  const saveData = saveAnswer ?? initialActionData;
  const navigate = useNavigate();
  const navigation = useNavigation();
  const submit = useSubmit();
  const submitInFlightRef = useRef(false);
  const [stepToDelete, setStepToDelete] = useState<{ id: string; stepNum: number } | null>(null);
  const [submitStarted, setSubmitStarted] = useState(false);
  // A save lost at once can end before React renders it submitting, with the same `null` data as the loss before it.
  // Counting finished saves lets the effect below see that one end too.
  const [finishedSaves, setFinishedSaves] = useState(0);
  const [saveToken] = useWriteToken();
  // One move at a time: a second press would start from the order the page still shows, and move the step nowhere new.
  const moving = navigation.formData?.get("intent") === "reorderStep" ? navigation.formData : undefined;
  const movingStep = moving !== undefined;
  const isMoving = (stepId: string, direction: "up" | "down") => moving?.get("stepId") === stepId && moving.get("direction") === direction;
  const isSaving = saveFetcher.state === "submitting" || (submitStarted && saveFetcher.state === "idle");
  // The page's own submission is a step's move or delete, not a save: the form waits for it without calling it one.
  const otherActionRunning = navigation.state === "submitting";

  useEffect(() => {
    if (navigation.state === "idle" && saveFetcher.state !== "submitting") {
      submitInFlightRef.current = false;
      setSubmitStarted(false);
    }
    if (saveFetcher.state === "idle") setSaveAnswer(saveFetcher.data);
  }, [navigation.state, saveFetcher.state, saveFetcher.data, finishedSaves]);

  const handleCancel = () => {
    navigate(`/recipes/${recipe.id}`);
  };

  const handleSave = (recipeData: RecipeBuilderData) => {
    /* istanbul ignore next -- @preserve duplicate-submit latch is asserted through route action call counts */
    if (submitInFlightRef.current || navigation.state !== "idle" || saveFetcher.state !== "idle") {
      return;
    }

    submitInFlightRef.current = true;
    setSubmitStarted(true);

    const formData = new FormData();
    formData.set("id", recipe.id);
    formData.set("expectedUpdatedAt", saveData?.currentUpdatedAt ?? loadedUpdatedAt(recipe.updatedAt));
    formData.set("saveToken", saveToken);
    formData.set("title", recipeData.title);
    formData.set("description", recipeData.description || "");
    formData.set("servings", recipeData.servings || "");
    formData.set("steps", JSON.stringify(recipeData.steps));
    formData.set("clearImage", recipeData.clearImage ? "true" : "");
    if (recipeData.visibility) formData.set("visibility", recipeData.visibility);
    if (recipeData.imageFile) formData.set("image", recipeData.imageFile);
    // A transition, as React Router's own updates are, so the page doesn't take the save as finished before its result shows.
    void saveFetcher.submit(formData, { method: "post", encType: "multipart/form-data" })
      .finally(() => startTransition(() => setFinishedSaves((count) => count + 1)));
  };

  const handleDeleteStep = () => {
    /* istanbul ignore if -- @preserve defensive guard for stale dialog callbacks */
    if (!stepToDelete) return;

    const formData = new FormData();
    formData.set("intent", "deleteStep");
    formData.set("stepId", stepToDelete.id);
    submit(formData, { method: "post" });
    setStepToDelete(null);
  };

  return (
    <CookbookPage>
      <PageHeader
        eyebrow="Edit recipe"
        title="Edit Recipe"
        actions={<Link href={`/recipes/${recipe.id}`} className="inline-flex min-h-11 items-center">← Back to recipe</Link>}
        size="lg"
        divider
      />

      {imported ? <ImportedRecipeNotice sourceUrl={recipe.sourceUrl} /> : null}

      <div className="mt-8 max-w-5xl">
        {actionData?.errors?.reorder && (
          <Alert tone="destructive" title={actionData.errors.reorder} className="mb-4" />
        )}

        {actionData?.errors?.stepDeletion && (
          <Alert tone="destructive" title={actionData.errors.stepDeletion} className="mb-4" />
        )}

        <RecipeBuilder
          recipe={{
            id: recipe.id,
            title: recipe.title,
            description: recipe.description,
            servings: recipe.servings,
            coverImageUrl,
            steps: formattedSteps,
          }}
          onSave={handleSave}
          onCancel={handleCancel}
          errors={saveData?.errors}
          answer={saveAnswer}
          loading={isSaving}
          disabled={otherActionRunning}
          showSteps={false}
          visibility={visibility}
        />

        <section aria-label="Recipe steps" className="mt-10">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <Heading level={2} size="xl" className="my-5 my-0 flex-1">Recipe Steps</Heading>
            <Link href={`/recipes/${recipe.id}/steps/new`} className="inline-flex min-h-11 items-center">+ Add step</Link>
          </div>

          {recipe.steps.length === 0 ? (
            <Empty headingLevel={2} align="start" description={<>
              Add the first step when you are ready to turn the dish into a cooking path.
            </>} title="No steps yet." />
          ) : (
            <div className="sj-list-ruled mt-5">
              {recipe.steps.map((step, index) => {
                const title = step.stepTitle?.trim() || step.description;
                return (
                  <article
                    key={step.id}
                    className="grid gap-4 py-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center"
                    aria-label={`Step ${step.stepNum}`}
                  >
                    <div className="min-w-0">
                      <p className="font-sj-ui m-0 text-xs font-semibold uppercase tracking-[0.16em] text-[var(--sj-ink-soft)]">Step {step.stepNum}</p>
                      <h3 className="font-sj-display m-0 truncate text-xl/7 font-semibold text-[var(--sj-ink)]">{title}</h3>
                      <p className="m-0 mt-1 line-clamp-2 text-sm/6 text-[var(--sj-ink-soft)]">
                        {step.description}
                      </p>
                      <p className="m-0 mt-1 text-sm text-[var(--sj-ink-soft)]">
                        {step.ingredients.length} ingredient{step.ingredients.length === 1 ? "" : "s"}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 lg:justify-end">
                      <Form method="post" className="m-0">
                        <input type="hidden" name="intent" value="reorderStep" />
                        <input type="hidden" name="stepId" value={step.id} />
                        <input type="hidden" name="stepNum" value={step.stepNum} />
                        <input type="hidden" name="direction" value="up" />
                        <Button type="submit" variant="outline" tone="secondary" loading={isMoving(step.id, "up")} loadingLabel="Moving the step" disabled={movingStep || index === 0}>Move up</Button>
                      </Form>

                      <Form method="post" className="m-0">
                        <input type="hidden" name="intent" value="reorderStep" />
                        <input type="hidden" name="stepId" value={step.id} />
                        <input type="hidden" name="stepNum" value={step.stepNum} />
                        <input type="hidden" name="direction" value="down" />
                        <Button type="submit" variant="outline" tone="secondary" loading={isMoving(step.id, "down")} loadingLabel="Moving the step" disabled={movingStep || index === recipe.steps.length - 1}>Move down</Button>
                      </Form>

                      <Button href={`/recipes/${recipe.id}/steps/${step.id}/edit`}>Edit</Button>
                      <Button
                        type="button"
                        variant="soft" tone="destructive"
                        onClick={() => setStepToDelete({ id: step.id, stepNum: step.stepNum })}
                      >
                        Delete
                      </Button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <ConfirmDialog
          open={stepToDelete !== null}
          onOpenChange={() => setStepToDelete(null)}
          title="Delete step"
          description={`Delete step ${stepToDelete?.stepNum}? This cannot be undone.`}
          confirmLabel="Confirm"
          tone="destructive"
          onConfirm={handleDeleteStep}
        />
      </div>
    </CookbookPage>
  );
}
