import { useEffect, useRef, useState } from "react";
import { Form as RouterForm, useActionData, useLocation, useNavigation, useSubmit } from "react-router";
import { ChevronDown, Loader2, Sparkles } from "lucide-react";
import { Button } from "~/components/ouro/button/button";
import { Checkbox } from "~/components/ouro/checkbox/checkbox";
import { Field } from "~/components/ouro/field/field";
import { FileField } from "~/components/ouro/file-field/file-field";
import { FieldControl } from "~/components/ouro/field/field-parts";
import { Form } from "~/components/ouro/form/form";
import { TextArea } from "~/components/ouro/text-field/text-area";
import { TextField } from "~/components/ouro/text-field/text-field";
import { useFormMessage } from "~/hooks/use-form-errors";
import { localDateTimeToIso } from "~/lib/cooked-at";
import {
  FOOD_IMAGE_ACCEPT,
  FOOD_IMAGE_SIZE_MESSAGE,
  FOOD_IMAGE_TYPE_MESSAGE,
  IMAGE_MAX_FILE_SIZE,
} from "~/lib/recipe-image";
import { PHOTO_STUDIO_INTENTS } from "~/lib/recipe-cover-intents";
import { claim } from "~/lib/ouro/claims";

export interface RecipePhotoStudioProps {
  recipeTitle: string;
  hasActiveCover: boolean;
  /** The same photo sent again (after a 503 or a lost answer) carries the same token, so it makes one cover. */
  coverToken: string;
  activeCoverProcessing?: {
    coverId: string;
    activeVariant: "image" | "stylized";
    targetVariant: "stylized";
    status: string;
    generationStatus: string;
  } | null;
}

export function RecipePhotoStudio({
  recipeTitle,
  hasActiveCover,
  coverToken,
  activeCoverProcessing = null,
}: RecipePhotoStudioProps) {
  const submitInFlightRef = useRef(false);
  const navigation = useNavigation();
  const { key: locationKey } = useLocation();
  const submit = useSubmit();
  const answer = useActionData() as { intent?: unknown; error?: unknown } | null | undefined;
  // An answer from before this form opened is about photo and words it no longer holds.
  const [answerAtOpen] = useState(answer);
  const refused = answer !== answerAtOpen && answer?.intent === PHOTO_STUDIO_INTENTS[0] && typeof answer.error === "string";
  const errors = useFormMessage(refused ? String(answer.error) : undefined, answer);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [postAsSpoon, setPostAsSpoon] = useState(true);
  const [generateEditorial, setGenerateEditorial] = useState(true);
  const [showSpoonDetails, setShowSpoonDetails] = useState(false);
  const [submitStarted, setSubmitStarted] = useState(false);

  useEffect(() => {
    if (!postAsSpoon) {
      setShowSpoonDetails(false);
    }
  }, [postAsSpoon]);

  // A post answered at once can end before React renders it submitting. The location's key changes when any navigation
  // ends, so the form is freed then too.
  useEffect(() => {
    if (navigation.state === "idle") {
      submitInFlightRef.current = false;
      setSubmitStarted(false);
    }
  }, [navigation.state, locationKey]);

  const isRouterPostingPhoto =
    navigation.state !== "idle" &&
    navigation.formData?.get("intent") === "createFirstPhotoCover";
  const isPosting = submitStarted || isRouterPostingPhoto;
  const statusLabel = activeCoverProcessing
    ? "Styling cover"
    : generateEditorial
      ? "Styling cover"
      : postAsSpoon
        ? "Saving cook photo"
        : "Saving cover photo";
  const showProgressStatus = isPosting || activeCoverProcessing !== null;
  const canSubmit = photoFile !== null && !isPosting;
  const titleLabel = hasActiveCover ? "Add cover photo" : "Add first photo";
  const submitLabel = isPosting
    ? statusLabel
    : !photoFile
      ? "Save photo"
      : generateEditorial
        ? postAsSpoon ? "Save Spoon + cover" : "Save editorial cover"
        : postAsSpoon ? "Save Spoon photo" : "Save cover photo";

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    if (!canSubmit || submitInFlightRef.current) {
      event.preventDefault();
      return;
    }

    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    formData.set("photo", photoFile);
    formData.set("activateWhenReady", "true");
    if (postAsSpoon) {
      formData.set("postAsSpoon", "true");
      // "Cooked at" is a wall-clock time with no timezone; send the instant it means in the
      // cook's own timezone (see ~/lib/cooked-at).
      const cookedAt = formData.get("cookedAt");
      if (typeof cookedAt === "string") formData.set("cookedAt", localDateTimeToIso(cookedAt));
    } else {
      formData.delete("postAsSpoon");
      formData.delete("note");
      formData.delete("nextTime");
      formData.delete("cookedAt");
    }
    if (generateEditorial) {
      formData.set("generateEditorial", "true");
    } else {
      formData.delete("generateEditorial");
      formData.delete("promptAddition");
    }

    submitInFlightRef.current = true;
    setSubmitStarted(true);
    submit(formData, { method: "post", encType: "multipart/form-data" });
  }

  return (
    <section
      aria-labelledby="recipe-photo-studio-heading"
      className="border-t border-[var(--sj-border)] pt-5"
      data-testid="recipe-photo-studio"
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          {/* h3: under the Manage covers dialog's title, as the cover history's heading beside it. */}
          <h3
            id="recipe-photo-studio-heading"
            className="font-sj-display text-xl font-semibold leading-7 text-[var(--sj-ink)]"
          >
            Photos
          </h3>
          <p className="font-sj-ui text-sm font-semibold text-[var(--sj-brass)]">
            {titleLabel}
          </p>
        </div>
        {showProgressStatus ? (
          <span
            role="status"
            aria-live="polite"
            className="inline-flex min-h-7 items-center gap-2 border border-[var(--sj-brass)] px-2 font-sj-ui text-xs font-semibold text-[var(--sj-brass)]"
          >
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            {statusLabel}
          </span>
        ) : null}
      </div>

      <Form
        method="post"
        encType="multipart/form-data"
        errors={errors}
        render={<RouterForm />}
        className="mt-4 gap-4"
        data-testid="recipe-photo-studio-form"
        onSubmit={handleSubmit}
      >
        <input type="hidden" name="intent" value="createFirstPhotoCover" />
        <input type="hidden" name="coverToken" value={coverToken} />
        <input type="hidden" name="activateWhenReady" value="true" />
        <FileField
          label="Recipe photo"
          name="photo"
          accept={FOOD_IMAGE_ACCEPT}
          maxSize={IMAGE_MAX_FILE_SIZE}
          description={claim("JPG, PNG, or WebP. 5 MB max.", { source: { file: "app/lib/recipe-image.ts" }, verify: [{ fileLine: "app/lib/recipe-image.ts", pattern: "^export const FOOD_IMAGE_TYPES = \\[\"image/jpeg\", \"image/png\", \"image/webp\"\\] as const;$" }, { fileLine: "app/lib/recipe-image.ts", pattern: "^export const IMAGE_MAX_FILE_SIZE = 5 \\* 1024 \\* 1024;$" }, { fileLine: "app/components/recipe/RecipePhotoStudio.tsx", pattern: "accept=\\{FOOD_IMAGE_ACCEPT\\}" }] })}
          rejectMessage={(rejection) =>
            rejection.reason === "size" ? FOOD_IMAGE_SIZE_MESSAGE : FOOD_IMAGE_TYPE_MESSAGE
          }
          onFilesChange={(files) => setPhotoFile(files[0] ?? null)}
        />

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="border-y border-[var(--sj-border)] py-3 sm:border">
            <Checkbox
              label="Also log this as a cook"
              description="Keeps the photo as you took it, with your cook note."
              name="postAsSpoon"
              value="true"
              checked={postAsSpoon}
              onCheckedChange={setPostAsSpoon}
              disabled={isPosting}
            />
          </div>
          <div className="border-y border-[var(--sj-border)] py-3 sm:border">
            <Checkbox
              label="Make a styled cover"
              description="Makes a polished cover from your photo."
              name="generateEditorial"
              value="true"
              checked={generateEditorial}
              onCheckedChange={setGenerateEditorial}
              disabled={isPosting}
            />
          </div>
        </div>

        {postAsSpoon ? (
          <div className="space-y-3">
            <Button
              type="button"
              variant="outline" tone="secondary"
              aria-expanded={showSpoonDetails}
              onClick={() => setShowSpoonDetails((visible) => !visible)}
              disabled={isPosting}
            >
              <ChevronDown
                className={`size-4 transition ${showSpoonDetails ? "rotate-180" : ""}`}
                data-slot="icon"
                aria-hidden="true"
              />
              Optional Spoon details
            </Button>
            {showSpoonDetails ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <TextArea
                  label="Note"
                  name="note"
                  rows={3}
                  placeholder="How did it go?"
                  disabled={isPosting}
                  className="sm:col-span-2"
                />
                <TextField
                  label="Next time"
                  name="nextTime"
                  placeholder="What would you change?"
                  disabled={isPosting}
                />
                {/* Ouro UI's TextField has no date-and-time type, so this is its Field and control. */}
                <Field label="Cooked at" name="cookedAt" disabled={isPosting}>
                  <FieldControl type="datetime-local" />
                </Field>
              </div>
            ) : null}
          </div>
        ) : null}

        <TextField
          label="Editorial direction"
          description="Optional: say what should change while keeping the food recognizable."
          name="promptAddition"
          maxLength={240}
          placeholder="Brighter light, cleaner table, keep the plating"
          disabled={isPosting || !generateEditorial}
        />

        <div className="flex flex-wrap justify-end gap-3 border-t border-[var(--sj-border)] pt-4">
          <Button type="submit" disabled={!canSubmit} aria-busy={isPosting ? "true" : undefined}>
            {isPosting ? (
              <Loader2 className="size-4 animate-spin" data-slot="icon" aria-hidden="true" />
            ) : (
              <Sparkles className="size-4" data-slot="icon" aria-hidden="true" />
            )}
            {submitLabel}
          </Button>
        </div>
      </Form>
    </section>
  );
}
