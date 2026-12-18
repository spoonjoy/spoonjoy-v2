export { forgetPicture, isPictureKnown, isPictureReady, KNOWN_PICTURES, markPicturesReady, READY_PICTURES, rememberPicture, trimReadyPictures };

// Pictures an avatar on this page has loaded, each held by an image so the browser keeps it ready: an avatar
// of one draws it in its first render, with no second render to swap the initials for it. The least recently
// used go past the limit.
const readyPictures = new Map<string, HTMLImageElement>();
const READY_PICTURES = 36;
// String-only LRU of URLs proven drawable in this window (no HTMLImageElement/bitmap retention) so avatars
// scrolling or reordering back into view past READY_PICTURES draw their <img> on frame 1 without spawning a
// detached Image probe or triggering LRU thrashing on readyPictures.
const knownPictures = new Set<string>();
const KNOWN_PICTURES = 256;

const release = (image: HTMLImageElement | undefined): void => {
  if (image && !image.isConnected) image.removeAttribute("src");
};

const touchKnown = (src: string): void => {
  knownPictures.delete(src);
  knownPictures.add(src);
  if (knownPictures.size > KNOWN_PICTURES) knownPictures.delete(knownPictures.values().next().value!);
};

/**
 * Whether the picture at this address is ready, so an avatar draws it on its first frame.
 * @internal
 */
function isPictureReady(src: string): boolean {
  const image = readyPictures.get(src);
  if (!image) return false;
  readyPictures.delete(src);
  readyPictures.set(src, image);
  return true;
}

/**
 * Whether this address is either pinned in `readyPictures` or was recently verified drawable in this window.
 * @internal
 */
function isPictureKnown(src: string): boolean {
  if (isPictureReady(src)) {
    touchKnown(src);
    return true;
  }
  if (!knownPictures.has(src)) return false;
  touchKnown(src);
  return true;
}

/**
 * Forgets a picture address if a previously known-good <img> later fails to load.
 * @internal
 */
function forgetPicture(src: string): void {
  release(readyPictures.get(src));
  readyPictures.delete(src);
  knownPictures.delete(src);
}

/**
 * Keeps a picture the avatar has loaded ready under its address, dropping the oldest past the limit.
 * @internal
 */
function rememberPicture(src: string, image: HTMLImageElement): void {
  const prev = readyPictures.get(src);
  if (prev && prev !== image) release(prev);
  readyPictures.delete(src);
  readyPictures.set(src, image);
  touchKnown(src);
  if (readyPictures.size > READY_PICTURES) {
    const oldest = readyPictures.keys().next().value!;
    release(readyPictures.get(oldest));
    readyPictures.delete(oldest);
  }
}

/**
 * Drops ready picture entries not in `keepSrcs` so detached offscreen Images can be collected.
 * @internal
 */
function trimReadyPictures(keepSrcs?: ReadonlySet<string>): number {
  let dropped = 0;
  for (const [src, image] of [...readyPictures]) {
    if (keepSrcs?.has(src)) continue;
    readyPictures.delete(src);
    release(image);
    dropped++;
  }
  for (const src of [...knownPictures]) {
    if (!keepSrcs?.has(src)) knownPictures.delete(src);
  }
  return dropped;
}

/**
 * Marks pictures the app has already loaded and decoded as ready, so an `Avatar` with the same `src`
 * draws the picture on its first frame instead of its initials. An image that is not loaded, or
 * failed, is skipped. Give it images whose `src` attribute is the exact string you pass `Avatar` as `src`.
 *
 * Use it after warming pictures ahead of time, such as in a list's preload. Without it, an avatar
 * whose picture the browser holds may still draw its initials first.
 *
 * @group Display
 *
 * @example
 * const image = new Image();
 * image.src = "/people/ana.jpg";
 * await image.decode();
 * markPicturesReady([image]);
 * // <Avatar name="Ana Lind" src="/people/ana.jpg" /> now draws the picture on its first frame.
 */
function markPicturesReady(images: Iterable<HTMLImageElement>): void {
  for (const image of images) {
    // The string the app set as the image's src, which it gives Avatar too (an image's src property is the resolved URL).
    const src = image.getAttribute("src");
    // Stryker disable next-line ConditionalExpression: an image with no src attribute (srcset alone) would be kept under null, which no avatar looks up.
    if (src === null) continue;
    if (image.complete && image.naturalWidth > 0) rememberPicture(src, image);
  }
}
