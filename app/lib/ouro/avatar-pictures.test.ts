import { describe, expect, it } from "vitest";
import { forgetPicture, isPictureKnown, isPictureReady, markPicturesReady, KNOWN_PICTURES, READY_PICTURES, rememberPicture, trimReadyPictures } from "~/lib/ouro/avatar-pictures";

// A 1x1 PNG that always loads, and an address that never does.
const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** An image at a fresh address, once the browser has loaded or failed it. */
async function settledImage(src?: string): Promise<HTMLImageElement> {
  const address = src ?? URL.createObjectURL(await (await fetch(pixel)).blob());
  const image = new Image();
  await new Promise((resolve) => {
    image.onload = image.onerror = resolve;
    image.src = address;
  });
  return image;
}

describe("avatar pictures", () => {
  it("keeps a loaded image the app marks under the src it set, and skips one with no src attribute or no picture", async () => {
    const loaded = await settledImage();
    const src = loaded.getAttribute("src")!;
    expect(isPictureReady(src)).toBe(false);
    const failed = await settledImage("data:image/png;base64,broken");
    const bare = new Image();
    markPicturesReady([loaded, failed, bare]);
    expect(isPictureReady(src)).toBe(true);
    expect(isPictureKnown(src)).toBe(true);
    expect(isPictureReady("data:image/png;base64,broken")).toBe(false);
  });

  it("evicts detached images past READY_PICTURES by LRU while keeping the URL known-drawable until forgotten or trimmed", async () => {
    trimReadyPictures(new Set());
    const first = await settledImage();
    rememberPicture("first", first);
    for (let index = 0; index < READY_PICTURES; index++) rememberPicture(`later-${index}`, await settledImage());
    expect(isPictureReady("first")).toBe(false);
    expect(first.getAttribute("src")).toBeNull();
    expect(isPictureKnown("first")).toBe(true);
    expect(isPictureReady(`later-${READY_PICTURES - 1}`)).toBe(true);

    forgetPicture("first");
    expect(isPictureKnown("first")).toBe(false);

    const dropped = trimReadyPictures(new Set([`later-${READY_PICTURES - 1}`]));
    expect(dropped).toBe(READY_PICTURES - 1);
    expect(isPictureReady(`later-${READY_PICTURES - 1}`)).toBe(true);
    expect(isPictureKnown("later-0")).toBe(false);
  });

  it("forgetting a ready picture releases its image and makes the address unknown", async () => {
    const image = await settledImage();
    rememberPicture("forgotten", image);
    expect(isPictureReady("forgotten")).toBe(true);
    forgetPicture("forgotten");
    expect(isPictureReady("forgotten")).toBe(false);
    expect(isPictureKnown("forgotten")).toBe(false);
    expect(image.getAttribute("src")).toBeNull();
  });

  it("replacing a picture's image releases the old one, and re-remembering the same image keeps it", async () => {
    const old = await settledImage();
    const next = await settledImage();
    rememberPicture("swap", old);
    rememberPicture("swap", old);
    expect(old.getAttribute("src")).not.toBeNull();
    rememberPicture("swap", next);
    expect(old.getAttribute("src")).toBeNull();
    expect(next.getAttribute("src")).not.toBeNull();
    expect(isPictureReady("swap")).toBe(true);
  });

  it("re-remembering a picture makes it the newest, so the next eviction takes another", async () => {
    trimReadyPictures(new Set());
    const first = await settledImage();
    rememberPicture("fresh-0", first);
    for (let index = 1; index < READY_PICTURES; index++) rememberPicture(`fresh-${index}`, await settledImage());
    rememberPicture("fresh-0", first);
    rememberPicture("over", await settledImage());
    expect(isPictureReady("fresh-1")).toBe(false);
    expect(isPictureReady("fresh-0")).toBe(true);
  });

  it("never knows an address it was not told of, and trimming with no keep set forgets every known address", async () => {
    expect(isPictureKnown("stranger")).toBe(false);
    expect(isPictureKnown("stranger")).toBe(false);
    rememberPicture("kept-known", await settledImage());
    expect(isPictureKnown("kept-known")).toBe(true);
    trimReadyPictures();
    expect(isPictureKnown("kept-known")).toBe(false);
    expect(isPictureReady("kept-known")).toBe(false);
  });

  it("keeps at most KNOWN_PICTURES known addresses, forgetting the least recently used", async () => {
    trimReadyPictures();
    const image = await settledImage();
    for (let index = 0; index <= KNOWN_PICTURES; index++) rememberPicture(`known-${index}`, image);
    expect(isPictureKnown("known-0")).toBe(false);
    expect(isPictureKnown("known-1")).toBe(true);
    expect(isPictureKnown(`known-${KNOWN_PICTURES}`)).toBe(true);
  });

  it("a read refreshes an address's recency in both the ready and the known lists", async () => {
    trimReadyPictures();
    const image = await settledImage();
    rememberPicture("reread", image);
    for (let index = 0; index < KNOWN_PICTURES + 40; index++) {
      rememberPicture(`filler-${index}`, image);
      expect(isPictureKnown("reread")).toBe(true);
    }
    expect(isPictureReady("reread")).toBe(true);
    for (let index = 0; index < READY_PICTURES + 1; index++) rememberPicture(`after-${index}`, image);
    expect(isPictureReady("reread")).toBe(false);
    expect(isPictureKnown("reread")).toBe(true);
  });

  it("a read of a known address that is no longer ready keeps it past the next known eviction", async () => {
    trimReadyPictures();
    const image = await settledImage();
    for (let index = 0; index < KNOWN_PICTURES; index++) rememberPicture(`old-${index}`, image);
    expect(isPictureReady("old-0")).toBe(false);
    expect(isPictureKnown("old-0")).toBe(true);
    rememberPicture("newcomer", image);
    expect(isPictureKnown("old-0")).toBe(true);
    expect(isPictureKnown("old-1")).toBe(false);
  });

  it("trimming releases the dropped images and keeps a kept address known", async () => {
    trimReadyPictures();
    const dropped = await settledImage();
    rememberPicture("trim-dropped", dropped);
    rememberPicture("trim-kept", await settledImage());
    expect(trimReadyPictures(new Set(["trim-kept"]))).toBe(1);
    expect(dropped.getAttribute("src")).toBeNull();
    expect(isPictureKnown("trim-kept")).toBe(true);
    expect(isPictureKnown("trim-dropped")).toBe(false);
  });

  it("reading a ready picture alone keeps it known after many others are remembered", async () => {
    trimReadyPictures();
    const image = await settledImage();
    rememberPicture("ready-only", image);
    for (let index = 0; index < KNOWN_PICTURES + 5; index++) {
      rememberPicture(`churn-${index}`, image);
      expect(isPictureReady("ready-only")).toBe(true);
    }
    expect(isPictureKnown("ready-only")).toBe(true);
  });

  it("trimming keeps a kept address known even when it is no longer ready", async () => {
    trimReadyPictures();
    const image = await settledImage();
    rememberPicture("evicted-kept", image);
    for (let index = 0; index < READY_PICTURES; index++) rememberPicture(`push-${index}`, image);
    expect(isPictureReady("evicted-kept")).toBe(false);
    trimReadyPictures(new Set(["evicted-kept"]));
    expect(isPictureKnown("evicted-kept")).toBe(true);
    expect(isPictureKnown("push-0")).toBe(false);
  });
});
