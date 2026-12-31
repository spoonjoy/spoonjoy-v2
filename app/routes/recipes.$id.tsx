import type { Route } from "./+types/recipes.$id";
import { RecipeNutrition } from "~/components/recipe/RecipeNutrition";
import { useFlag } from "~/domains/platform";
import { keepPageWhenLost } from "~/lib/lost-request";
import { isNetworkFailure } from "~/lib/network-failure";
import { chefDisplayName } from "~/lib/username";
import { recipePageTitle } from "~/lib/seo-titles";
import { shareImageMeta } from "~/lib/og-metadata";
import {
  isRouteErrorResponse,
  useActionData,
  useFetcher,
  useFetchers,
  useLoaderData,
  useLocation,
  useNavigation,
  useParams,
  useRouteError,
  useSubmit,
  type ShouldRevalidateFunctionArgs,
} from "react-router";
import { RecipeNotFound } from "~/components/recipe/RecipeNotFound";
import { RouteErrorContent } from "~/components/errors/route-error";
import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import type { MouseEvent } from "react";
import { useSendElsewhere } from "~/hooks/use-send-elsewhere";
import { usePostHog } from "~/lib/use-posthog";
import { ArrowLeft, Bookmark, Ellipsis, Play, Printer, ShoppingCart } from "lucide-react";
import {
  handleRecipeDetailAction,
  loadRecipeDetail,
} from "~/lib/recipe-detail.server";
import { Button } from "~/components/ouro/button/button";
import { toast } from "~/lib/ouro/toast";
import { ConfirmDialog } from "~/components/ouro/dialog/confirm-dialog";
import { Dialog as OuroDialog } from "~/components/ouro/dialog/dialog";
import { Form } from "~/components/ouro/form/form";
import { useFormErrors, useFormMessage } from "~/hooks/use-form-errors";
import { TextField } from "~/components/ouro/text-field/text-field";
import { Heading } from "~/components/ouro/text/heading";
import { Link } from "~/components/ouro/link/link";
import { Menu, MenuItem } from "~/components/ouro/menu/menu";
import { cookTimeLabel } from "~/lib/recipe-cook-time";
import { Text } from "~/components/ouro/text/text";
import { Toggle } from "~/components/ouro/toggle/toggle";
import { RecipeHeader } from "~/components/recipe/RecipeHeader";
import { CookTimerTray } from "~/components/recipe/CookTimers";
import { RecipeProvenance } from "~/components/recipe/RecipeProvenance";
import { ForkRecipeButton, ForkRecipeDialog } from "~/components/recipe/ForkRecipeButton";
import { ReportOrBlockButton } from "~/components/moderation/ReportOrBlockButton";
import { RecipeCoverHistory } from "~/components/recipe/RecipeCoverHistory";
import { RecipePhotoStudio } from "~/components/recipe/RecipePhotoStudio";
import { SpoonDialog } from "~/components/recipe/SpoonDialog";
import { SpoonsStrip } from "~/components/recipe/SpoonsStrip";
import { RecipeCookView, useCookModeReturnFocus } from "~/components/cook/RecipeCookView";
import { RecipePrintPage } from "~/components/recipe/RecipePrintPage";
import { recipePageInput } from "~/components/recipe/recipe-page-input";
import { RecipeLayoutDialog } from "~/components/recipe/RecipeLayoutDialog";
import { SAVE_RECIPE_VIEW_INTENT, useRecipeView } from "~/components/recipe/use-recipe-view";
import { DEFAULT_RECIPE_VIEW } from "~/domains/cooking";
import { UnitSystemProvider } from "~/components/recipe/UnitSystemProvider";
import { useDockSuppressed } from "~/components/navigation";
import { ShareButton } from "~/components/ouro/share-button/share-button";
import type { ShareResult } from "~/lib/ouro/share";
import { useBackNavigation } from "~/hooks/use-back-navigation";
import { confirmCookSessionRecipeDeletion } from "~/hooks/use-cook-session-sync";
import { endTimerCook, forgetTimerCook } from "~/lib/cook/timer-cook";
import { getCookProgressStorageKey, useRouteCookController } from "~/hooks/use-route-cook-controller";
import { useResumeStepScroll } from "~/hooks/use-resume-step-scroll";
import { finishWrite, unfinishedWriteToken, useAnswerWriteToken } from "~/hooks/use-write-token";
import { cookAutoStartStorageKey } from "~/lib/cook-session-sync";
import { revalidateUnlessHashOnly } from "~/lib/hash-only-revalidation";
import { keepPageWhenReloadFails, useQuietReload } from "~/lib/quiet-reload";
import { tellSenderOutcome, tellWhenAnswered, type ModerationAnswer } from "~/domains/community-and-federation";

export async function loader({ request, params, context }: Route.LoaderArgs) {
  return loadRecipeDetail({ request, params, context });
}

// A failed look for the finished cover keeps the recipe, with any open dialog and its words (#1616).
export function clientLoader(args: Route.ClientLoaderArgs) {
  return keepPageWhenReloadFails(args);
}

export function meta({ data, error }: Route.MetaArgs) {
  if (isRouteErrorResponse(error) && error.status === 404) {
    return [
      { title: "Recipe not found - Spoonjoy" },
      { name: "robots", content: "noindex" },
    ];
  }
  if (!data) {
    return [
      { title: "Recipe - Spoonjoy" },
      { name: "description", content: "Open this Spoonjoy recipe." },
    ];
  }

  const description = data.recipe.description?.trim()
    || `${data.recipe.title.trim()}, a recipe by ${chefDisplayName(data.recipe.chef.username)}. Cook it step by step on Spoonjoy.`;

  return [
    { title: recipePageTitle(data.recipe.title) },
    { name: "description", content: description },
    { property: "og:site_name", content: "Spoonjoy" },
    { property: "og:type", content: "article" },
    { property: "og:title", content: data.recipe.title },
    { property: "og:description", content: description },
    { property: "og:url", content: data.canonicalUrl },
    ...shareImageMeta(data.ogImageUrl),
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:title", content: data.recipe.title },
    { name: "twitter:description", content: description },
    { tagName: "link", rel: "canonical", href: data.canonicalUrl },
    ...(data.recipeJsonLd
      ? [{ "script:ld+json": data.recipeJsonLd }]
      : []),
  ];
}

// Entering and leaving cook mode (`#cook`) changes only the hash: keep the loaded recipe, so
// closing cook mode never waits on (or, offline, fails on) a data fetch.
export function shouldRevalidate(args: ShouldRevalidateFunctionArgs) {
  // Saving the print layout changes nothing else the page shows.
  if (args.formData?.get("intent") === SAVE_RECIPE_VIEW_INTENT) return false;
  return revalidateUnlessHashOnly(args);
}

export async function action({ request, params, context }: Route.ActionArgs) {
  return handleRecipeDetailAction({ request, params, context });
}

export async function clientAction(args: Route.ClientActionArgs) {
  const { request, params, serverAction } = args;
  const formData = await request.clone().formData();
  const intent = formData.get("intent");
  if (intent === "addToCookbook" || intent === "removeFromCookbook" || intent === "createCookbookAndSave") {
    // keepPageWhenLost says a lost connection itself, so the sender hears only what was answered.
    return tellSenderOutcome(args, () => keepPageWhenLost({
      request,
      serverAction: async () => {
        try {
          const answer = await serverAction();
          if (answer && typeof answer === "object" && "error" in answer
            && answer.error && typeof answer.error === "object" && "message" in answer.error
            && typeof answer.error.message === "string") {
            return { ...answer, intent, error: answer.error.message };
          }
          return answer;
        } catch (error) {
          if (request.signal.aborted || isNetworkFailure(error)
            || (error instanceof Response && error.status < 400)) throw error;
          return { intent, error: "Spoonjoy's server answered with an error, so the cookbook change may not have been kept. Try it again." };
        }
      },
    }));
  }
  const confirmDeletion = (result: unknown) => {
    // Both delete implementations redirect here only after the delete/tombstone commit. A
    // single-fetch redirect is thrown, not returned; neither a 404 nor a login redirect proves it.
    if (formData.get("intent") !== "delete" || !params.id || !(result instanceof Response)
      || result.status !== 302 || result.headers.get("Location") !== "/recipes") return;
    const userId = formData.get("cookSessionUserId");
    if (typeof userId === "string" && userId) confirmCookSessionRecipeDeletion(userId, params.id);
    try {
      window.localStorage.removeItem(getCookProgressStorageKey(params.id));
      window.localStorage.removeItem(cookAutoStartStorageKey(null, params.id));
    } catch {
      // Storage can be unavailable; that must not replace the successful server redirect.
    }
  };
  try {
    const result = formData.has("sendId")
      ? await tellSenderOutcome(args, serverAction)
      : intent === SAVE_RECIPE_VIEW_INTENT
        ? await serverAction()
        : await keepPageWhenLost(args);
    confirmDeletion(result);
    return result;
  } catch (error) {
    confirmDeletion(error);
    throw error;
  }
}

type CookbookListItem = { id: string; title: string };
const EMPTY_COOKBOOKS: CookbookListItem[] = [];
const EMPTY_SAVED_COOKBOOK_IDS: string[] = [];

type SpoonListItem = {
  id: string;
  cookedAt: string;
  photoUrl: string | null;
  note: string | null;
  nextTime: string | null;
  chef: { id: string; username: string; photoUrl: string | null };
};
const EMPTY_SPOONS: SpoonListItem[] = [];
const EMPTY_NOTES: readonly string[] = [];

type RecipeDetailActionData = {
  success?: boolean;
  intent?: string;
  spoon?: { id?: string };
  savedEarlier?: unknown;
  /** Why the action failed, such as the database being briefly unavailable (a 503). */
  error?: unknown;
};

const COVER_PROCESSING_POLL_INTERVAL_MS = 3000;

export function applyCreatedCookbookState(
  currentCookbooks: CookbookListItem[],
  currentSavedCookbookIds: Set<string>,
  newCookbook: CookbookListItem
) {
  const hasCookbook = currentCookbooks.some((cookbook) => cookbook.id === newCookbook.id);
  const nextCookbooks = hasCookbook
    ? currentCookbooks
    : [...currentCookbooks, newCookbook].sort((a, b) => a.title.localeCompare(b.title));

  const nextSavedCookbookIds = new Set(currentSavedCookbookIds);
  nextSavedCookbookIds.add(newCookbook.id);

  return {
    cookbooks: nextCookbooks,
    savedCookbookIds: nextSavedCookbookIds,
  };
}

/** Names one recipe's change in one cookbook, for its send and for what is said about it. */
function cookbookChangeKey(recipeId: string, cookbookId: string) {
  return `change ${recipeId} in cookbook ${cookbookId}`;
}

function withCookbook(cookbookIds: string[], cookbookId: string, isIn: boolean) {
  const others = cookbookIds.filter((id) => id !== cookbookId);
  return isIn ? [...others, cookbookId] : others;
}

function recipeNotFoundDetails(error: unknown): { deleted: boolean; hidden: boolean } | null {
  if (!isRouteErrorResponse(error) || error.status !== 404) return null;
  const body = (error.data && typeof error.data === "object" ? error.data : {}) as { deleted?: unknown; hidden?: unknown };
  return { deleted: body.deleted === true, hidden: body.hidden === true };
}

// A missing or deleted recipe gets a recipe-specific page; any other error (including one from a
// page under this recipe) gets the app's usual error screen, inside the app's own layout.
export function ErrorBoundary() {
  const error = useRouteError();
  const notFound = recipeNotFoundDetails(error);
  const { id } = useParams();
  const gone = notFound !== null;
  // A cook begun by a timer is only known to this browser, which hears here that its recipe is gone.
  useEffect(() => {
    if (gone && id) forgetTimerCook(id);
  }, [gone, id]);
  return notFound ? <RecipeNotFound {...notFound} /> : <RouteErrorContent error={error} />;
}

// The cook's units hold across the page and cook mode, which replaces it, so the provider sits above both.
export default function RecipeDetailRoute() {
  const { unitSystem, recipe } = useLoaderData<typeof loader>();
  return (
    <UnitSystemProvider initialSystem={unitSystem}>
      <RecipeDetail key={recipe.id} />
    </UnitSystemProvider>
  );
}

function RecipeDetail() {
  const loaderData = useLoaderData<typeof loader>();
  const actionData = useActionData() as RecipeDetailActionData | undefined;
  const {
    recipe,
    coverImageUrl,
    coverProvenanceLabel,
    activeCoverProcessing = null,
    isOwner,
    hasIngredientsInShoppingList = false,
  } = loaderData;
  const recipeCoverFields = recipe as unknown as {
    coverImageUrl?: unknown;
    coverProvenanceLabel?: unknown;
  };
  const recipeCoverImageUrl = typeof recipeCoverFields.coverImageUrl === "string"
    ? recipeCoverFields.coverImageUrl
    : null;
  const recipeCoverProvenanceLabel = typeof recipeCoverFields.coverProvenanceLabel === "string"
    ? recipeCoverFields.coverProvenanceLabel
    : null;
  const isAuthenticated = loaderData.isAuthenticated ?? true;
  const cookSessionUserId = loaderData.cookSessionUserId ?? null;
  const cookbooks = loaderData.cookbooks ?? EMPTY_COOKBOOKS;
  const savedInCookbookIds = loaderData.savedInCookbookIds ?? EMPTY_SAVED_COOKBOOK_IDS;
  const spoons = loaderData.spoons ?? EMPTY_SPOONS;
  const coverHistory = loaderData.coverHistory ?? [];
  const spoonImages = loaderData.spoonImages ?? [];
  const isOriginCookCandidate = loaderData.isOriginCookCandidate ?? false;
  const coverPromptMode = loaderData.coverPromptMode ?? "none";
  const submit = useSubmit();
  const reloadQuietly = useQuietReload();
  const addToListFetcher = useFetcher();
  const { send: sendElsewhere, loading: addToListLoading } = useSendElsewhere();
  const createCookbookFetcher = useFetcher<typeof action>();
  const posthog = usePostHog();
  // Cook progress, cook mode and timers: the view below draws them, the controller owns them.
  const cookController = useRouteCookController(loaderData, { coverImageUrl: coverImageUrl ?? recipeCoverImageUrl });
  const { scaleFactor, setScale: handleScaleChange, enterCookMode, resumeStepNum } = cookController;
  const isCookMode = cookController.cookMode;
  useResumeStepScroll(resumeStepNum, isCookMode);
  // Leaving cook mode returns the page to the step the cook was on, so focus goes back to Cook mode
  // without scrolling away from it.
  const cookActionRef = useCookModeReturnFocus<HTMLAnchorElement>(isCookMode, { preventScroll: true });

  // The one-page recipe: what it shows follows the view this person keeps, chosen in Print and layout.
  const [isLayoutOpen, setIsLayoutOpen] = useState(false);
  const recipeView = useRecipeView(loaderData.recipeView ?? DEFAULT_RECIPE_VIEW, { canSave: isAuthenticated, isOpen: isLayoutOpen });
  const nextTimeNotes = loaderData.nextTimeNotes ?? EMPTY_NOTES;
  const pageInput = useMemo(() => recipePageInput(cookController.recipe, {
    servings: recipe.servings ?? null,
    chefUsername: recipe.chef.username,
    forkedFrom: recipe.sourceRecipe ? { title: recipe.sourceRecipe.title, chefUsername: recipe.sourceRecipe.chef.username } : null,
    webSource: recipe.sourceUrl ?? null,
    nextTimeNotes,
    source: (loaderData.canonicalUrl ?? "").replace(/^https?:\/\//, ""),
  }), [cookController.recipe, recipe.servings, recipe.chef.username, recipe.sourceRecipe, recipe.sourceUrl, nextTimeNotes, loaderData.canonicalUrl]);
  // The screen follows the same choices as the printed page.
  const cookLayout = {
    view: recipeView.view,
    page: pageInput,
    onShowIngredients: () => recipeView.change({ ...recipeView.view, miseEnPlace: true, stepAmounts: true }),
  };
  const printPage = <RecipePrintPage input={pageInput} view={recipeView.view} scale={scaleFactor} />;
  const layoutDialog = (
    <RecipeLayoutDialog
      open={isLayoutOpen}
      onOpenChange={setIsLayoutOpen}
      view={recipeView.view}
      onViewChange={recipeView.change}
      status={recipeView.status}
      failure={recipeView.failure}
      onRetry={recipeView.retry}
      signInHref={isAuthenticated ? null : `/login?redirectTo=${encodeURIComponent(`/recipes/${recipe.id}`)}`}
      page={{ input: pageInput, scale: scaleFactor }}
    />
  );

  // A print link (print_recipe's printUrl) opens the page ready to print, once it has loaded.
  const location = useLocation();
  const printRequested = new URLSearchParams(location.search).get("print") === "1";
  useEffect(() => {
    if (printRequested) window.print();
  }, [printRequested]);

  const [availableCookbooks, setAvailableCookbooks] = useState(() => cookbooks);

  // Kept in Saved without a cookbook. The tap shows at once and goes back if it wasn't kept.
  const saveFetcher = useFetcher<typeof action>();
  const savingIntent = saveFetcher.formData?.get("intent");
  const isSaved = savingIntent ? savingIntent === "saveRecipe" : loaderData.isSaved === true;

  // The cookbooks known to hold this recipe: the last ones loaded, plus the changes kept since.
  const [savedCookbookIds, setSavedCookbookIds] = useState<string[]>(savedInCookbookIds);
  const loadedCookbookIds = [...savedInCookbookIds].sort().join(" ");
  const [appliedCookbookIds, setAppliedCookbookIds] = useState(loadedCookbookIds);
  if (appliedCookbookIds !== loadedCookbookIds) {
    setAppliedCookbookIds(loadedCookbookIds);
    setSavedCookbookIds(savedInCookbookIds);
  }
  // A change on its way shows at once and goes back if it wasn't kept. It is read from the router, which
  // still has it when the person leaves the recipe and comes back before the answer.
  let shownCookbookIds = savedCookbookIds;
  const changingCookbookIds: string[] = [];
  for (const { key, formData } of useFetchers()) {
    const cookbookId = String(formData?.get("cookbookId"));
    if (key !== cookbookChangeKey(recipe.id, cookbookId)) continue;
    changingCookbookIds.push(cookbookId);
    shownCookbookIds = withCookbook(shownCookbookIds, cookbookId, formData?.get("intent") === "addToCookbook");
  }
  const isKept = isSaved || shownCookbookIds.length > 0;
  const [isAlreadyInList, setIsAlreadyInList] = useState(() => hasIngredientsInShoppingList);
  const loginRedirect = `/login?redirectTo=${encodeURIComponent(`/recipes/${recipe.id}`)}`;

  // Track view start time for engagement metrics
  const viewStartTime = useRef<number>(Date.now());
  const lastHandledCreatedCookbookId = useRef<string | null>(null);
  // "Create & Save" disables itself while it submits and stays disabled once the title clears, so
  // focus would fall to the page behind the dialog. The new cookbook's toggle takes it instead.
  const [cookbookToFocus, setCookbookToFocus] = useState<string | null>(null);
  const focusCreatedCookbook = useCallback((toggle: HTMLButtonElement | null) => {
    if (!toggle) return;
    toggle.focus();
    setCookbookToFocus(null);
  }, []);
  // The recipe that will be on screen when a later answer comes, or null once the person is leaving.
  const shownRecipeId = useRef<string | null>(null);
  const isLeaving = useNavigation().state !== "idle";
  useEffect(() => {
    shownRecipeId.current = isLeaving ? null : recipe.id;
    return () => { shownRecipeId.current = null; };
  }, [isLeaving, recipe.id]);
  // With no answer to read, the page they are on becomes the error page, so only someone who left needs a message.
  const tellFailure = useCallback((answer: ModerationAnswer | undefined, id: string, unconfirmed: string) => {
    if (typeof answer?.error === "string") toast(answer.error, { tone: "destructive" });
    else if (shownRecipeId.current === null) toast(unconfirmed, { id, tone: "destructive", duration: Infinity });
  }, []);
  // How often they have gone anywhere, cook mode and back included: going back restores the old location key.
  const timesMoved = useRef(0);
  useEffect(() => () => { timesMoved.current += 1; }, [isLeaving, location.key]);
  // A cookbook refusal stays until it is read or the change is tried again. No answer at all means a redirect to log
  // in, which the router drops if they have gone anywhere since; a lost connection has its own message.
  const tellCookbookFailure = (answer: ModerationAnswer | undefined, sentAt: number, id: string, unconfirmed: string) => {
    if (typeof answer?.error === "string") toast(answer.error, { id, tone: "destructive", duration: Infinity });
    else if (answer === undefined && timesMoved.current !== sentAt) toast(unconfirmed, { id, tone: "destructive", duration: Infinity });
  };
  const lastHandledLoggedSpoonId = useRef<string | null>(null);
  const nutritionOn = useFlag("nutrition");
  const ingredientCount = recipe.steps.reduce((count, step) => count + step.ingredients.length, 0);

  // PostHog: Track recipe view on mount
  useEffect(() => {
    /* istanbul ignore next -- @preserve PostHog client-only analytics */
    if (posthog) {
      posthog.capture("recipe_viewed", {
        recipe_id: recipe.id,
        chef_id: recipe.chef.id,
        step_count: recipe.steps.length,
        is_owner: isOwner,
      });
    }

    // Track time on recipe when leaving
    /* istanbul ignore next -- @preserve PostHog client-only analytics */
    return () => {
      if (posthog) {
        const timeOnRecipe = Math.round((Date.now() - viewStartTime.current) / 1000);
        posthog.capture("recipe_view_ended", {
          recipe_id: recipe.id,
          time_on_recipe_seconds: timeOnRecipe,
        });
      }
    };
  }, [recipe.id, recipe.chef.id, recipe.steps.length, isOwner, posthog]);

  useEffect(() => {
    if (!activeCoverProcessing?.coverId) {
      return;
    }

    // Poll while the cover is being made, whether or not the tab is in view, so the finished
    // cover is already there when the cook comes back (HX gated-load).
    const intervalId = globalThis.setInterval(() => void reloadQuietly(), COVER_PROCESSING_POLL_INTERVAL_MS);

    return () => {
      globalThis.clearInterval(intervalId);
    };
  }, [activeCoverProcessing?.coverId, reloadQuietly]);

  const handleShared = useCallback((result: ShareResult) => {
    /* istanbul ignore next -- @preserve PostHog client-only analytics */
    if (posthog) {
      posthog.capture("recipe_shared", {
        recipe_id: recipe.id,
        share_method: result === "shared" ? "native" : "clipboard",
        share_success: result === "shared" || result === "copied",
      });
    }
  }, [recipe.id, posthog]);

  // State for Save modal (bottom sheet)
  const [isSaveModalOpen, setIsSaveModalOpen] = useState(false);
  const showingSaveModal = useRef(false);
  useEffect(() => {
    showingSaveModal.current = isSaveModalOpen && !isLeaving;
    return () => { showingSaveModal.current = false; };
  }, [isSaveModalOpen, isLeaving]);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [isSpoonDialogOpen, setIsSpoonDialogOpen] = useState(false);
  // A cook the server could not save shows its message in the open dialog, which keeps the input.
  // Keep the response itself: a display projection must never manufacture acceptance.
  const [spoonAnswer, setSpoonAnswer] = useState<{ error?: unknown }>();
  const spoonErrors = useFormMessage(typeof spoonAnswer?.error === "string" ? spoonAnswer.error : undefined, spoonAnswer);
  const openSpoonDialog = useCallback(() => {
    setSpoonAnswer(undefined);
    setIsSpoonDialogOpen(true);
  }, []);
  const [isCoversDialogOpen, setIsCoversDialogOpen] = useState(false);
  const [isVariationDialogOpen, setIsVariationDialogOpen] = useState(false);
  const [newCookbookTitle, setNewCookbookTitle] = useState("");
  const currentCookbookTitle = useRef(newCookbookTitle);
  useEffect(() => { currentCookbookTitle.current = newCookbookTitle; }, [newCookbookTitle]);
  const submittedCookbookTitle = useRef("");
  // The create's error belongs on the cookbook name field.
  const [createCookbookAnswer, setCreateCookbookAnswer] = useState<{ error?: unknown }>();
  const createCookbookErrors = useFormErrors(
    typeof createCookbookAnswer?.error === "string" ? { title: createCookbookAnswer.error } : undefined,
    undefined,
    createCookbookAnswer,
  );

  useEffect(() => {
    const loggedSpoonId = actionData?.success && actionData.intent === "createSpoon"
      ? actionData.spoon?.id
      : null;

    if (!loggedSpoonId || lastHandledLoggedSpoonId.current === loggedSpoonId) {
      return;
    }

    lastHandledLoggedSpoonId.current = loggedSpoonId;
    setIsSpoonDialogOpen(false);
    toast("Cook logged.", { tone: "success" });
    // The logged cook is over, so a timer it left behind no longer counts as cooking.
    endTimerCook(cookSessionUserId, recipe.id);
  }, [actionData, cookSessionUserId, recipe.id]);

  useEffect(() => {
    if (actionData?.intent === "createSpoon" && typeof actionData.error === "string") {
      setSpoonAnswer(actionData);
    } else if (actionData === null || actionData?.savedEarlier) {
      setSpoonAnswer(undefined);
    }
  }, [actionData]);

  const handleOpenSaveModal = () => {
    if (!isAuthenticated) {
      window.location.assign(loginRedirect);
      return;
    }

    setCreateCookbookAnswer(undefined);
    // A Create & Save that answered after the dialog closed leaves its toggle to focus; opening the
    // dialog again starts from the dialog's own first focus instead.
    setCookbookToFocus(null);
    setIsSaveModalOpen(true);
  };

  const handleAddToList = useCallback(() => {
    if (!isAuthenticated) {
      window.location.assign(loginRedirect);
      return;
    }

    sendElsewhere("routes/shopping-list", () => {
      const form = new FormData();
      form.set("intent", "addFromRecipe");
      form.set("recipeId", recipe.id);
      form.set("scaleFactor", String(scaleFactor));
      // One add per tap that succeeds: a tap after a failure, or a double tap, carries the same token and adds the
      // ingredients once, even if the person left the page in between.
      const write = `add ${recipe.id} to the list`;
      form.set("writeToken", unfinishedWriteToken(write));
      // Trying again takes away what was said about the last try.
      toast.dismiss(write);
      tellWhenAnswered(form, (answer) => {
        if (answer?.success !== true) {
          tellFailure(answer, write, `Spoonjoy's server answered with an error, so ${recipe.title} may not be on your list. Add it again: it won't be added twice.`);
          return;
        }
        finishWrite(write);
        // Another recipe may be on this page by now.
        if (shownRecipeId.current === recipe.id) setIsAlreadyInList(true);
        toast(`${ingredientCount} ${ingredientCount === 1 ? "item" : "items"} added at ${scaleFactor}x`, { tone: "success" });
      });
      void addToListFetcher.submit(form, { method: "post", action: "/shopping-list" });
    });

    /* istanbul ignore next -- @preserve PostHog client-only analytics */
    if (posthog) {
      posthog.capture("recipe_added_to_shopping_list", {
        recipe_id: recipe.id,
        source: "recipe_detail_header",
        scale_factor: scaleFactor,
      });
    }
  }, [addToListFetcher, sendElsewhere, recipe.id, recipe.title, scaleFactor, ingredientCount, tellFailure, posthog, isAuthenticated, loginRedirect]);

  const handleEnterCookMode = useCallback((event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    enterCookMode();
  }, [enterCookMode]);

  // Back means back: the "Recipes" link returns to the previous in-app page when there is
  // one, and only goes to /recipes when the recipe was opened directly.
  const handleBackToRecipes = useBackNavigation();

  const addToListLabel = addToListLoading || addToListFetcher.state !== "idle"
    ? "Adding"
    : isAlreadyInList
      ? "In list"
      : "Add to list";

  const headerProvenance = recipe.sourceUrl || recipe.sourceRecipe ? (
    <RecipeProvenance
      sourceUrl={recipe.sourceUrl ?? undefined}
      sourceRecipe={recipe.sourceRecipe ?? undefined}
    />
  ) : null;

  // The one-book recipe page (desk target.md, Recipe): Back, then Share and a ⋯ menu beside it at
  // the top; Cook, Save and Add to list as one row under the description.
  const headerMasthead = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <Link href="/recipes" onClick={handleBackToRecipes} tone="secondary">
        <ArrowLeft className="size-4" aria-hidden="true" />
        Recipes
      </Link>
      <div className="flex flex-wrap items-center gap-2" data-testid="recipe-header-actions">
        <ShareButton
          variant="plain"
          data-testid="recipe-header-share-action"
          title={recipe.title}
          text={recipe.description ?? `Check out this recipe: ${recipe.title}`}
          onShare={handleShared}
        />
        {!isOwner && (
          isAuthenticated ? (
            <ForkRecipeButton
              recipeId={recipe.id}
              recipeTitle={recipe.title}
              sourceChefUsername={recipe.chef.username}
              isOwner={false}
              triggerTestId="recipe-header-fork-action"
            />
          ) : (
            <Button href={loginRedirect} variant="outline" tone="secondary" data-testid="recipe-header-fork-action">
              Fork
            </Button>
          )
        )}
        {!isOwner && isAuthenticated ? (
          <ReportOrBlockButton
            targetType="recipe"
            targetId={recipe.id}
            chefId={recipe.chef.id}
            chefUsername={recipe.chef.username}
            targetLabel="this recipe"
            triggerTestId="recipe-header-report-action"
          />
        ) : null}
        <Menu
          trigger={(
            <Button variant="outline" tone="secondary" aria-label="Recipe actions" data-testid="recipe-header-more-action">
              <Ellipsis />
            </Button>
          )}
        >
          {isOwner ? (
            <MenuItem href={`/recipes/${recipe.id}/edit`}>Edit</MenuItem>
          ) : null}
          {isOwner ? (
            <MenuItem href={`/recipes/${recipe.id}/organize`}>Organize</MenuItem>
          ) : null}
          {isOwner ? <MenuItem onClick={() => setIsCoversDialogOpen(true)}>Manage covers</MenuItem> : null}
          {isOwner ? <MenuItem onClick={() => setIsVariationDialogOpen(true)}>Make a variation</MenuItem> : null}
          {isAuthenticated ? (
            <MenuItem onClick={openSpoonDialog}>Log cook</MenuItem>
          ) : (
            <MenuItem href={loginRedirect}>Log cook</MenuItem>
          )}
          {isAuthenticated ? (
            <MenuItem href={`/plan?recipe=${encodeURIComponent(recipe.id)}`}>Plan this meal</MenuItem>
          ) : null}
          <MenuItem onClick={() => setIsLayoutOpen(true)}>Print and layout</MenuItem>
          {isOwner ? <MenuItem tone="destructive" onClick={() => setIsDeleteDialogOpen(true)}>Delete</MenuItem> : null}
        </Menu>
      </div>
    </div>
  );

  const headerActions = (
    <div className="flex items-center gap-3" data-testid="recipe-header-primary-actions">
      <Button
        ref={cookActionRef}
        href="#cook"
        onClick={handleEnterCookMode}
        startIcon={Play}
        aria-label="Cook mode"
        className="grow sm:grow-0 sm:min-w-48"
        data-testid="recipe-header-cook-action"
      >
        Cook
      </Button>
      {/* Kept in Saved or in a cookbook, it says so: the name for a screen reader, the filled bookmark for the eye. */}
      <Button variant="outline" tone="secondary" aria-label={isKept ? "Saved" : "Save"} onClick={handleOpenSaveModal} data-testid="recipe-header-save-action">
        <Bookmark fill={isKept ? "currentColor" : "none"} />
      </Button>
      <Button variant="outline" tone="secondary" aria-label={addToListLabel} loading={addToListLoading} loadingLabel="Adding to the list" onClick={handleAddToList} aria-pressed={isAlreadyInList} data-testid="recipe-header-list-action">
        <ShoppingCart />
      </Button>
    </div>
  );

  // The tab bar is hidden in cook mode so it never covers the step controls.
  useDockSuppressed(isCookMode);

  useEffect(() => {
    setAvailableCookbooks(cookbooks);
  }, [cookbooks]);

  useEffect(() => {
    setIsAlreadyInList(hasIngredientsInShoppingList);
  }, [hasIngredientsInShoppingList]);

  const createdCookbook = (createCookbookFetcher.data as { newCookbook?: CookbookListItem } | null | undefined)?.newCookbook;
  const cookbookToken = useAnswerWriteToken(createCookbookFetcher.data, Boolean(createdCookbook));

  useEffect(() => {
    const result = createCookbookFetcher.data as { success?: unknown; newCookbook?: CookbookListItem } | undefined;
    if (
      result?.newCookbook &&
      lastHandledCreatedCookbookId.current !== result.newCookbook.id
    ) {
      const nextState = applyCreatedCookbookState(
        availableCookbooks,
        new Set(savedCookbookIds),
        result.newCookbook
      );
      setAvailableCookbooks(nextState.cookbooks);
      setSavedCookbookIds([...nextState.savedCookbookIds]);
      setNewCookbookTitle((current) => result.success === true && current.trim() === result.newCookbook?.title ? "" : current);
      setCookbookToFocus((current) => result.success === true ? result.newCookbook!.id : current);
      lastHandledCreatedCookbookId.current = result.newCookbook.id;
    }
  }, [createCookbookFetcher.data, availableCookbooks, savedCookbookIds]);

  // A refused "Create & Save" (a title the user already has) shows its error under the field.
  useEffect(() => {
    const result = createCookbookFetcher.data as { intent?: unknown; error?: unknown } | undefined;
    if (result?.intent === "createCookbookAndSave" && typeof result.error === "string"
      && currentCookbookTitle.current.trim() === submittedCookbookTitle.current) {
      setCreateCookbookAnswer(result);
    }
  }, [createCookbookFetcher.data]);

  const handleToggleCookbookSave = (cookbook: CookbookListItem) => {
    const cookbookId = cookbook.id;
    const isCurrentlySaved = shownCookbookIds.includes(cookbookId);
    const change = cookbookChangeKey(recipe.id, cookbookId);
    const form = new FormData();
    form.set("intent", isCurrentlySaved ? "removeFromCookbook" : "addToCookbook");
    form.set("cookbookId", cookbookId);
    const sentAt = timesMoved.current;
    toast.dismiss(change);
    tellWhenAnswered(form, (answer) => {
      if (answer?.success === true) {
        setSavedCookbookIds((prev) => withCookbook(prev, cookbookId, !isCurrentlySaved));
      } else {
        tellCookbookFailure(answer, sentAt, change, `Your change to ${recipe.title} in ${cookbook.title} may not have been kept. Open the recipe to check.`);
      }
    });
    // A second tap before the toggle shows the change sends the same change again, which takes this one's place.
    void submit(form, { method: "post", navigate: false, fetcherKey: change });

    /* istanbul ignore next -- @preserve PostHog client-only analytics */
    if (posthog) {
      posthog.capture(isCurrentlySaved ? "recipe_removed_from_cookbook" : "recipe_saved_to_cookbook", {
        recipe_id: recipe.id,
        cookbook_id: cookbookId,
      });
    }
  };

  const handleCreateAndSave = (title: string) => {
    submittedCookbookTitle.current = title;
    const form = new FormData();
    form.set("intent", "createCookbookAndSave");
    form.set("title", title);
    form.set("cookbookToken", cookbookToken);
    const creation = `new cookbook for ${recipe.id}`;
    const sentAt = timesMoved.current;
    toast.dismiss(creation);
    tellWhenAnswered(form, (answer) => {
      // The open form shows a refusal of the title still in it.
      if (showingSaveModal.current && currentCookbookTitle.current.trim() === title) return;
      if (answer?.success !== true) tellCookbookFailure(answer, sentAt, creation, `${title} may not have been created with ${recipe.title} in it. Open the recipe to check.`);
    });
    void createCookbookFetcher.submit(form, { method: "post" });

    // PostHog: Track cookbook creation from recipe detail
    /* istanbul ignore next -- @preserve PostHog client-only analytics */
    if (posthog) {
      posthog.capture("cookbook_created_from_recipe", {
        recipe_id: recipe.id,
      });
    }
  };

  const handleConfirmDelete = () => {
    setIsDeleteDialogOpen(false);
    submit({ intent: "delete", cookSessionUserId: cookSessionUserId ?? "" }, { method: "post" });
  };

  // Cook mode replaces the whole page.
  if (isCookMode) {
    return (
      <>
        {printPage}
        <RecipeCookView
          controller={cookController}
          layout={cookLayout}
          cookModeAction={
            <Button variant="outline" tone="secondary" aria-label="Print and layout" onClick={() => setIsLayoutOpen(true)}>
              <Printer />
            </Button>
          }
        />
        {layoutDialog}
      </>
    );
  }

  return (
    <>
    {printPage}
    {/* Running timers stay in view while the cook scrolls the steps: at the top, and on a wide screen just under the
        desktop top bar (root.tsx's sticky .sj-desktop-topbar, an Ouro Navbar 3.5rem tall), not beneath it. Outside
        .sj-page, whose overflow: hidden makes it a scroll container that a sticky child would stick to instead. */}
    <div className="sticky top-0 z-20 bg-[var(--sj-page)] lg:top-14">
      <div className="mx-auto w-full max-w-7xl px-4 sm:px-6 lg:px-8">
        <CookTimerTray timers={cookController.timers} onTimerChange={cookController.noteTimers} />
      </div>
    </div>
    <div className="sj-page pb-24">
      {/* Recipe Header with prominent image */}
      <RecipeHeader
        title={recipe.title}
        description={recipe.description ?? undefined}
        chefName={chefDisplayName(recipe.chef.username)}
        chefId={recipe.chef.id}
        chefProfileHref={`/users/${recipe.chef.username}`}
        chefPhotoUrl={recipe.chef.photoUrl ?? undefined}
        coverImageUrl={coverImageUrl ?? recipeCoverImageUrl}
        coverProvenanceLabel={coverProvenanceLabel ?? recipeCoverProvenanceLabel}
        coverPlaceholderLabel={isOwner ? "Awaiting first photo" : "Cover coming soon"}
        activeCoverProcessing={activeCoverProcessing}
        servings={recipe.servings ?? undefined}
        scaleFactor={scaleFactor}
        onScaleChange={handleScaleChange}
        progressSyncStatus={cookController.syncStatus}
        masthead={headerMasthead}
        actions={headerActions}
        cookTime={cookTimeLabel(recipe.steps.map((step) => step.duration))}
        provenance={headerProvenance}
      />

      {/* Owner recipe management lives in the header's ⋯ menu, as the Apple app's (desk target.md, Recipe): Edit,
          Manage covers, Make a variation and Delete. Covers and the variation open their own dialogs here, since the
          menu's popup closes before they open. */}
      {isOwner && (
        <>
          <OuroDialog title="Manage covers" open={isCoversDialogOpen} onOpenChange={setIsCoversDialogOpen} size="lg">
            <div id="recipe-owner-maintenance" className="space-y-6" data-testid="recipe-owner-tools">
              <RecipePhotoStudio
                recipeTitle={recipe.title}
                hasActiveCover={Boolean(coverImageUrl ?? recipeCoverImageUrl)}
                activeCoverProcessing={activeCoverProcessing}
              />
              <RecipeCoverHistory covers={coverHistory} spoonImages={spoonImages} />
            </div>
          </OuroDialog>
          <ForkRecipeDialog
            open={isVariationDialogOpen}
            onOpenChange={setIsVariationDialogOpen}
            recipeId={recipe.id}
            recipeTitle={recipe.title}
            sourceChefUsername={recipe.chef.username}
            isOwner
          />
        </>
      )}

      <SpoonDialog
        isOpen={isSpoonDialogOpen}
        onClose={() => setIsSpoonDialogOpen(false)}
        actionUrl={`/recipes/${recipe.id}`}
        isOriginCookCandidate={isOriginCookCandidate}
        coverPromptMode={coverPromptMode}
        errors={spoonErrors}
        answer={actionData}
      />

      {layoutDialog}

      {/* Save: Ouro UI's Dialog, a bottom sheet on phones and centred from 640px up. It
          brings its own title, Close button, focus handling and scrolling body; tapping a cookbook
          toggles it and leaves the dialog open. */}
      <OuroDialog
        title={isOwner ? "Save to cookbook" : "Save recipe"}
        open={isSaveModalOpen}
        onOpenChange={setIsSaveModalOpen}
        footer={
          <div className="w-full" data-testid="save-modal-footer">
            <Form
              method="post"
              errors={createCookbookErrors}
              render={<createCookbookFetcher.Form />}
              className="gap-3"
              onSubmit={(event) => {
                const title = newCookbookTitle.trim();
                if (!title) {
                  event.preventDefault();
                  return;
                }
                handleCreateAndSave(title);
                event.preventDefault();
              }}
            >
              <input type="hidden" name="intent" value="createCookbookAndSave" />
              <TextField
                label="Create new cookbook"
                name="title"
                placeholder="Cookbook name"
                value={newCookbookTitle}
                onChange={(event) => {
                  setNewCookbookTitle(event.target.value);
                  setCreateCookbookAnswer(undefined);
                }}
                data-testid="new-cookbook-input"
              />
              <Button
                type="submit"
                disabled={newCookbookTitle.trim().length === 0 || createCookbookFetcher.state !== "idle"}
                data-testid="create-cookbook-button"
              >
                Create & Save
              </Button>
            </Form>
          </div>
        }
      >
        <div data-testid="save-modal">
          <div data-testid="save-modal-body" className="space-y-4">
            {/* The cook's own recipes are already in their kitchen, so theirs go only into cookbooks. */}
            {isOwner ? null : (
              <div className="space-y-2">
                <Toggle
                  label="Saved recipes"
                  variant="outline"
                  pressed={isSaved}
                  onPressedChange={(pressed) => {
                    const form = new FormData();
                    form.set("intent", pressed ? "saveRecipe" : "unsaveRecipe");
                    const change = `change Saved for ${recipe.id}`;
                    toast.dismiss(change);
                    tellWhenAnswered(form, (answer) => {
                      if (answer?.success !== true) tellFailure(answer, change, `Spoonjoy's server answered with an error, or its answer was lost, so your change to ${recipe.title} in Saved recipes may not have been kept. Open the recipe to check.`);
                    });
                    void saveFetcher.submit(form, { method: "post" });
                  }}
                  className="w-full justify-start"
                  data-testid="save-recipe-toggle"
                />
                <Text size="sm" tone="muted">Only you see this. Add it to a cookbook too, if you like.</Text>
              </div>
            )}
            {availableCookbooks.length > 0 ? (
              <div className="space-y-2">
                {availableCookbooks.map((cookbook) => {
                  const isSaved = shownCookbookIds.includes(cookbook.id);
                  return (
                    <Toggle
                      key={cookbook.id}
                      ref={cookbook.id === cookbookToFocus ? focusCreatedCookbook : undefined}
                      label={cookbook.title}
                      variant="outline"
                      pressed={isSaved}
                      disabledReason={changingCookbookIds.includes(cookbook.id) ? "Saving cookbook change" : undefined}
                      onPressedChange={() => handleToggleCookbookSave(cookbook)}
                      className="w-full justify-start"
                      data-testid={`cookbook-item-${cookbook.id}`}
                    />
                  );
                })}
              </div>
            ) : (
              <Text tone="muted" align="center" className="py-8">
                No cookbooks yet. Create your first one below!
              </Text>
            )}
          </div>
        </div>
      </OuroDialog>

      <ConfirmDialog
        open={isDeleteDialogOpen}
        onOpenChange={setIsDeleteDialogOpen}
        title={`Delete "${recipe.title}"?`}
        description="It will be removed from your kitchen and your cookbooks, and links to it will stop working. You can't undo this."
        confirmLabel="Delete"
        tone="destructive"
        onConfirm={handleConfirmDelete}
      />

      {/* Steps Section */}
      <RecipeCookView
        controller={cookController}
        layout={cookLayout}
        emptyStepsAction={isOwner ? (
          <Button href={`/recipes/${recipe.id}/edit`}>
            Add steps
          </Button>
        ) : null}
      >
        {loaderData.canonicalUrl ? (
          <p className="hidden font-sj-ui text-sm text-[var(--sj-ink-soft)] print:mt-6 print:block" data-testid="recipe-print-source">
            From Spoonjoy: {loaderData.canonicalUrl}
          </p>
        ) : null}

        {nutritionOn ? (
          <RecipeNutrition
            servings={recipe.servings}
            ingredients={recipe.steps.flatMap((step) =>
              step.ingredients.map((ingredient) => ({
                name: ingredient.ingredientRef.name,
                quantity: ingredient.quantity,
                unit: ingredient.unit?.name,
              })),
            )}
          />
        ) : null}

        <div id="cooks" className="mt-10 space-y-4 print:hidden" data-testid="recipe-cooks">
          <Heading level={2} size="xl">
            Cooks
          </Heading>
          <SpoonsStrip
            spoons={spoons}
            emptyAction={
              isAuthenticated ? (
                <Button type="button" variant="outline" tone="secondary" onClick={openSpoonDialog}>
                  Log the first cook
                </Button>
              ) : (
                <Button href={loginRedirect} variant="outline" tone="secondary">
                  Log the first cook
                </Button>
              )
            }
          />
        </div>
      </RecipeCookView>
    </div>
    </>
  );
}
