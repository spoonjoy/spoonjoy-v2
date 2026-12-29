import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestRoutesStub } from "../../utils";
import { useActionWriteToken } from "~/hooks/use-write-token";
import { RecipePhotoStudio as PhotoStudio } from "~/components/recipe/RecipePhotoStudio";
import { PHOTO_STUDIO_INTENTS } from "~/lib/recipe-cover-intents";
import { withTimeZone } from "../../helpers/timezone";

/** The form with the token the recipe page keeps for it. */
function RecipePhotoStudio(props: Omit<React.ComponentProps<typeof PhotoStudio>, "coverToken">) {
  return <PhotoStudio {...props} coverToken={useActionWriteToken(PHOTO_STUDIO_INTENTS)} />;
}

// HX FileField writes the files it keeps back into its input, which user-event's upload stub
// does not allow, so choose the file the way the system picker does: set the input's files and
// fire change.
function chooseFile(input: HTMLElement, file: File) {
  const data = new DataTransfer();
  data.items.add(file);
  (input as HTMLInputElement).files = data.files;
  fireEvent.change(input);
}

function makeFile(name: string, type: string, size = 1024): File {
  return new File([new Uint8Array(size)], name, { type });
}

const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
const createObjectURLMock = vi.fn((file: Blob) => `blob:${file instanceof File ? file.name : "preview"}`);
const revokeObjectURLMock = vi.fn();

function renderStudio(
  props: Partial<React.ComponentProps<typeof RecipePhotoStudio>> = {},
  onSubmit?: (formData: FormData) => void,
) {
  const Stub = createTestRoutesStub([
    {
      path: "/recipes/r1",
      Component: () => (
        <RecipePhotoStudio
          recipeTitle="Weeknight pasta"
          hasActiveCover={false}
          {...props}
        />
      ),
      action: async ({ request }) => {
        onSubmit?.(await request.formData());
        return { success: true };
      },
    },
  ]);
  return render(<Stub initialEntries={["/recipes/r1"]} />);
}

describe("RecipePhotoStudio", () => {
  beforeEach(() => {
    createObjectURLMock.mockClear();
    revokeObjectURLMock.mockClear();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: createObjectURLMock,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: revokeObjectURLMock,
    });
  });

  afterEach(() => {
    if (originalCreateObjectURL) {
      Object.defineProperty(URL, "createObjectURL", {
        configurable: true,
        value: originalCreateObjectURL,
      });
    } else {
      delete (URL as typeof URL & { createObjectURL?: typeof URL.createObjectURL }).createObjectURL;
    }
    if (originalRevokeObjectURL) {
      Object.defineProperty(URL, "revokeObjectURL", {
        configurable: true,
        value: originalRevokeObjectURL,
      });
    } else {
      delete (URL as typeof URL & { revokeObjectURL?: typeof URL.revokeObjectURL }).revokeObjectURL;
    }
  });

  it("defaults a missing-cover upload to a Spoon-backed editorial cover", async () => {
    // A cook in Los Angeles: "Cooked at" is sent as the instant they meant, not a bare wall-clock time.
    await withTimeZone("America/Los_Angeles", () => defaultsToSpoonBackedEditorialCover());
  });

  async function defaultsToSpoonBackedEditorialCover() {
    const user = userEvent.setup();
    let captured: FormData | null = null;
    renderStudio({}, (formData) => {
      captured = formData;
    });

    expect(await screen.findByRole("heading", { name: "Photos" })).toBeInTheDocument();
    expect(screen.getByText("Add first photo")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Also log this as a cook" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Make a styled cover" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Save photo" })).toBeDisabled();

    chooseFile(screen.getByLabelText("Recipe photo"), makeFile("finished-pasta.png", "image/png"));
    expect(await screen.findByText("finished-pasta.png")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save Spoon + cover" })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Optional Spoon details" }));
    await user.type(screen.getByLabelText("Note"), "Ate this for Tuesday dinner.");
    await user.type(screen.getByLabelText("Next time"), "More lemon.");
    await user.type(screen.getByLabelText("Cooked at"), "2026-07-14T19:30");
    await user.type(screen.getByLabelText("Editorial direction"), "brighter window light");
    await user.click(screen.getByRole("button", { name: "Save Spoon + cover" }));

    await waitFor(() => expect(captured).not.toBeNull());
    expect(captured!.get("intent")).toBe("createFirstPhotoCover");
    expect(captured!.get("postAsSpoon")).toBe("true");
    expect(captured!.get("generateEditorial")).toBe("true");
    expect(captured!.get("activateWhenReady")).toBe("true");
    expect(captured!.get("note")).toBe("Ate this for Tuesday dinner.");
    expect(captured!.get("nextTime")).toBe("More lemon.");
    expect(captured!.getAll("cookedAt")).toEqual(["2026-07-15T02:30:00.000Z"]);
    expect(captured!.get("promptAddition")).toBe("brighter window light");
    expect((captured!.get("photo") as File).name).toBe("finished-pasta.png");
  }

  it("sends the same cover token again after a failed save, and a new one after a saved photo", async () => {
    const user = userEvent.setup();
    const tokens: Array<FormDataEntryValue | null> = [];
    const answers = [
      { intent: "createFirstPhotoCover", error: "We could not save that just now.", retryable: true },
      { success: true, intent: "createFirstPhotoCover", spoon: null, coverId: "c1" },
      { intent: "createFirstPhotoCover", savedEarlier: { message: "This photo was saved.", href: "/recipes/r1?cover=c2" } },
      { success: true, intent: "createFirstPhotoCover", spoon: null, coverId: "c3" },
    ];
    const Stub = createTestRoutesStub([
      {
        path: "/recipes/r1",
        Component: () => <RecipePhotoStudio recipeTitle="Weeknight pasta" hasActiveCover={false} />,
        action: async ({ request }) => {
          tokens.push((await request.formData()).get("coverToken"));
          // Answer after the form shows its posting state, as a real save does.
          await new Promise((resolve) => setTimeout(resolve, 20));
          return answers[tokens.length - 1];
        },
      },
    ]);
    render(<Stub initialEntries={["/recipes/r1"]} />);

    chooseFile(await screen.findByLabelText("Recipe photo"), makeFile("pasta.png", "image/png"));
    for (let submitted = 1; submitted <= 4; submitted += 1) {
      await user.click(await screen.findByRole("button", { name: "Save Spoon + cover" }));
      await waitFor(() => expect(tokens).toHaveLength(submitted));
    }

    expect(tokens[0]).toEqual(expect.stringMatching(/^[\w-]{8,}$/));
    // The failed save keeps its token, so the resubmit is the same write; the saved one renews it.
    expect(tokens[1]).toBe(tokens[0]);
    expect(tokens[2]).not.toBe(tokens[1]);
    // Told that an earlier send was saved, the person sends a new one.
    expect(tokens[3]).not.toBe(tokens[2]);
  });

  it("shows why the photo's note was refused, and keeps the photo and the words", async () => {
    const user = userEvent.setup();
    const Stub = createTestRoutesStub([
      {
        path: "/recipes/r1",
        Component: () => <RecipePhotoStudio recipeTitle="Weeknight pasta" hasActiveCover={false} />,
        action: async () => ({ intent: "createFirstPhotoCover", error: "That note can't be posted." }),
      },
    ]);
    render(<Stub initialEntries={["/recipes/r1"]} />);
    chooseFile(await screen.findByLabelText("Recipe photo"), makeFile("pasta.png", "image/png"));
    await user.click(screen.getByRole("button", { name: "Optional Spoon details" }));
    await user.type(screen.getByLabelText("Note"), "A rude word");

    await user.click(screen.getByRole("button", { name: "Save Spoon + cover" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("That note can't be posted.");
    expect(screen.getByLabelText("Note")).toHaveValue("A rude word");
    expect(screen.getByText("pasta.png")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save Spoon + cover" })).toBeEnabled();
  });

  it("can be sent again when the answer comes before the form can show it saving", async () => {
    const onSubmit = vi.fn();
    renderStudio({}, onSubmit);
    chooseFile(await screen.findByLabelText("Recipe photo"), makeFile("pasta.png", "image/png"));

    // act() holds back rendering, so the form never sees the router busy.
    await act(async () => {
      const button = screen.getByRole("button", { name: "Save Spoon + cover" });
      fireEvent.click(button);
      fireEvent.click(button);
      await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1), { timeout: 20_000 });
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Save Spoon + cover" })).toBeEnabled();
  });

  it("hides Spoon fields when the photo should only become a cover", async () => {
    const user = userEvent.setup();
    let captured: FormData | null = null;
    renderStudio({ hasActiveCover: true }, (formData) => {
      captured = formData;
    });

    expect(await screen.findByText("Add cover photo")).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Also log this as a cook" }));

    expect(screen.queryByRole("button", { name: "Optional Spoon details" })).toBeNull();
    chooseFile(screen.getByLabelText("Recipe photo"), makeFile("cover-only.png", "image/png"));
    await user.click(screen.getByRole("button", { name: "Save editorial cover" }));

    await waitFor(() => expect(captured).not.toBeNull());
    expect(captured!.get("intent")).toBe("createFirstPhotoCover");
    expect(captured!.get("postAsSpoon")).toBeNull();
    expect(captured!.get("generateEditorial")).toBe("true");
    expect((captured!.get("photo") as File).name).toBe("cover-only.png");
  });

  it("shows when the active original cover is being editorialized", async () => {
    renderStudio({
      hasActiveCover: true,
      activeCoverProcessing: {
        coverId: "cover-processing",
        activeVariant: "image",
        targetVariant: "stylized",
        status: "processing",
        generationStatus: "processing",
      },
    });

    expect(await screen.findByRole("heading", { name: "Photos" })).toBeInTheDocument();
    expect(screen.getAllByRole("status").some((status) => status.textContent?.includes("Styling cover"))).toBe(true);
  });

  it("blocks empty submits and rejects invalid photo files inline", async () => {
    let captured: FormData | null = null;
    renderStudio({}, (formData) => {
      captured = formData;
    });

    fireEvent.submit(await screen.findByTestId("recipe-photo-studio-form"));
    expect(captured).toBeNull();
    expect(screen.getByRole("button", { name: "Save photo" })).toBeDisabled();

    chooseFile(screen.getByLabelText("Recipe photo"), makeFile("photo.gif", "image/gif"));

    expect(await screen.findByText("Photos must be JPG, PNG, or WebP.")).toBeInTheDocument();
    expect(screen.queryByText("photo.gif")).toBeNull();
    expect(screen.getByRole("button", { name: "Save photo" })).toBeDisabled();

    chooseFile(screen.getByLabelText("Recipe photo"), makeFile("huge.png", "image/png", 6 * 1024 * 1024));
    expect(await screen.findByText(/5\s*MB/i, { selector: "[role=status], [role=status] *" })).toBeInTheDocument();
    expect(screen.queryByText("huge.png")).toBeNull();
  });

  it("forgets the photo when it is removed from the field", async () => {
    const user = userEvent.setup();
    renderStudio();
    chooseFile(await screen.findByLabelText("Recipe photo"), makeFile("chosen.png", "image/png"));
    expect(await screen.findByText("chosen.png")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save Spoon + cover" })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Remove chosen.png" }));
    expect(screen.queryByText("chosen.png")).toBeNull();
    expect(screen.getByRole("button", { name: "Save photo" })).toBeDisabled();
  });

  it("omits editorial fields when editorialization is off", async () => {
    const user = userEvent.setup();
    let captured: FormData | null = null;
    renderStudio({}, (formData) => {
      captured = formData;
    });

    chooseFile(await screen.findByLabelText("Recipe photo"), makeFile("verbatim.png", "image/png"));
    await user.click(screen.getByRole("checkbox", { name: "Make a styled cover" }));
    expect(screen.getByRole("button", { name: "Save Spoon photo" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Save Spoon photo" }));

    await waitFor(() => expect(captured).not.toBeNull());
    expect(captured!.get("generateEditorial")).toBeNull();
    expect(captured!.get("promptAddition")).toBeNull();
    expect((captured!.get("photo") as File).name).toBe("verbatim.png");
  });

  it("labels direct cover uploads when Spoon posting and editorialization are off", async () => {
    const user = userEvent.setup();
    let captured: FormData | null = null;
    renderStudio({ hasActiveCover: true }, (formData) => {
      captured = formData;
    });

    await user.click(await screen.findByRole("checkbox", { name: "Also log this as a cook" }));
    await user.click(screen.getByRole("checkbox", { name: "Make a styled cover" }));
    chooseFile(screen.getByLabelText("Recipe photo"), makeFile("plain-cover.png", "image/png"));

    expect(screen.getByRole("button", { name: "Save cover photo" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Save cover photo" }));

    await waitFor(() => expect(captured).not.toBeNull());
    expect(captured!.get("postAsSpoon")).toBeNull();
    expect(captured!.get("generateEditorial")).toBeNull();
    expect((captured!.get("photo") as File).name).toBe("plain-cover.png");
  });
});
