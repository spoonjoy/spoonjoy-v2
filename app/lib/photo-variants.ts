/**
 * Size variants of stored photos.
 *
 * Every photo in R2 under `<key>` may have WebP copies at a few widths, stored under
 * `variants/w<width>/<key>.webp`. They are generated outside the Worker
 * (`scripts/generate-photo-variants.mjs`, run by the Photo variants workflow), never replace the
 * original, and are never larger than it in either dimension. A client asks for one with
 * `/photos/<key>?w=<width>`; any width is accepted and rounded up to the next variant width, and
 * until the variant exists the original is served instead.
 */

export const PHOTO_VARIANT_WIDTHS = [256, 512, 1024, 1536] as const;
export type PhotoVariantWidth = (typeof PHOTO_VARIANT_WIDTHS)[number];

export const PHOTO_VARIANT_PREFIX = "variants/";
export const PHOTO_VARIANT_CONTENT_TYPE = "image/webp";
export const PHOTO_VARIANT_QUERY_PARAMETER = "w";

const PHOTOS_PATH_PREFIX = "/photos/";
const LARGEST_VARIANT_WIDTH = PHOTO_VARIANT_WIDTHS[PHOTO_VARIANT_WIDTHS.length - 1];

/**
 * Prefix of photos the photo sweep has quarantined. They are never served, and neither are variants
 * made from them. The same prefix is defined by the photo lifecycle sweep (`photo-lifecycle.server.ts`).
 */
export const PHOTO_QUARANTINE_PREFIX = "quarantine/";

/**
 * Prefix of photos sent to a photo upload link (photo-upload-link.server.ts) and not yet used. They
 * belong to no row until an action stores them as a recipe or spoon photo, so they are never served.
 */
export const PHOTO_PENDING_UPLOAD_PREFIX = "pending-uploads/";
/**
 * Prefix of backups uploaded to move a kitchen in (app/domains/move-in). They hold another app's
 * accounts, so the photo sweep never copies them: move-in deletes each one itself.
 */
export const MOVE_IN_ARCHIVE_PREFIX = `${PHOTO_PENDING_UPLOAD_PREFIX}move-in/`;

const VARIANT_KEY = /^variants\/w[0-9]+\/(.+)\.webp$/;

/** False for keys `/photos/` must never serve: quarantined photos, pending uploads and variants of them. */
export function isServablePhotoKey(key: string): boolean {
  const original = VARIANT_KEY.exec(key)?.[1] ?? key;
  return [key, original].every((candidate) => !candidate.startsWith(PHOTO_QUARANTINE_PREFIX) && !candidate.startsWith(PHOTO_PENDING_UPLOAD_PREFIX));
}

/** True for keys that are themselves variants, which have no variants of their own. */
export function isPhotoVariantKey(key: string): boolean {
  return key.startsWith(PHOTO_VARIANT_PREFIX);
}

/** The R2 key of `originalKey`'s variant at `width`. */
export function photoVariantKey(originalKey: string, width: PhotoVariantWidth): string {
  return `${PHOTO_VARIANT_PREFIX}w${width}/${originalKey}.webp`;
}

/** Every variant key of `originalKey`, smallest first. */
export function photoVariantKeys(originalKey: string): string[] {
  return PHOTO_VARIANT_WIDTHS.map((width) => photoVariantKey(originalKey, width));
}

/**
 * The variant width for a requested `w` value: the smallest variant at least that wide, or the
 * largest variant for anything wider. Null when no width was asked for or the value is not a
 * positive whole number.
 */
export function photoVariantWidthFor(requested: string | null | undefined): PhotoVariantWidth | null {
  if (!requested || !/^[1-9][0-9]{0,5}$/.test(requested)) {
    return null;
  }
  const pixels = Number(requested);
  return PHOTO_VARIANT_WIDTHS.find((width) => width >= pixels) ?? LARGEST_VARIANT_WIDTH;
}

function isStoredPhotoPath(pathname: string): boolean {
  return pathname.startsWith(PHOTOS_PATH_PREFIX) && pathname.length > PHOTOS_PATH_PREFIX.length;
}

/**
 * `url` asking for the variant at `width`. Only Spoonjoy `/photos/...` URLs (relative, or absolute
 * with that path) have variants; any other URL comes back unchanged.
 */
export function photoVariantUrl(url: string, width: PhotoVariantWidth): string {
  const relative = url.startsWith("/");
  let parsed: URL;
  try {
    parsed = new URL(url, "https://spoonjoy.invalid");
  } catch {
    return url;
  }
  if (!isStoredPhotoPath(parsed.pathname) || parsed.search || parsed.hash) {
    return url;
  }
  if (isPhotoVariantKey(parsed.pathname.slice(PHOTOS_PATH_PREFIX.length))) {
    return url;
  }
  parsed.searchParams.set(PHOTO_VARIANT_QUERY_PARAMETER, String(width));
  return relative ? `${parsed.pathname}${parsed.search}` : parsed.toString();
}

/** `sizes` for a list row's small square photo: the square, and half as much again so a wide photo cropped to it stays sharp. */
export const ROW_PHOTO_SIZES = "6rem";
/** `sizes` for a photo that fills a phone's width and is a card's picture on a wide window. */
export const CARD_PHOTO_SIZES = "(min-width: 64rem) 24rem, 100vw";

/** `sizes` for a list row's picture that fills a phone's width and is a thumbnail beside the words from 40rem. */
export const LIST_PHOTO_SIZES = "(min-width: 40rem) 10rem, 100vw";
/** `sizes` for a recipe's cover: across a phone, and at most 32rem beside the title from 40rem. */
export const HERO_PHOTO_SIZES = "(min-width: 40rem) 32rem, 100vw";

/**
 * An `<img>`'s address props: a stored photo offers its variants, so a thumbnail does not download the original.
 * A photo without variants comes back as it is.
 * `src` is last, so a browser that fetches as each prop is set has the choices first.
 */
export function photoSources(url: string, sizes: string): { src: string; srcSet?: string; sizes?: string } {
  const srcSet = PHOTO_VARIANT_WIDTHS.map((width) => `${photoVariantUrl(url, width)} ${width}w`).join(", ");
  return photoVariantUrl(url, LARGEST_VARIANT_WIDTH) === url ? { src: url } : { sizes, srcSet, src: url };
}
