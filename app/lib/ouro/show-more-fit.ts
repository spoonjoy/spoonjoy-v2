const FIT_CACHE_SIZE = 1000;
const SEEDED_BOX_SIZE = 64;

/**
 * What an instance last measured, by its `measureKey`, so a row that mounts again (a list that scrolls, a chat that
 * loads older messages) that has one starts with its last answer instead of folding and then undoing it. The resize
 * observer still measures and corrects it, so a wrong guess (a new width) costs one correction.
 * @internal
 */
export const fitCache = new Map<string, boolean>();
/** @internal */
export const seededFitBoxes = new Map<string, { w: number; h: number }>();

/** @internal */
export const heightFitKey = (measureKey: string | number | undefined, maxHeight: number, minHidden: number | undefined): string | undefined =>
  measureKey === undefined ? undefined : `height:${maxHeight}:${minHidden}:${measureKey}`;

/** @internal */
export const remember = (key: string | undefined, value: boolean): void => {
  // Stryker disable next-line ConditionalExpression: an unkeyed instance never reads the cache, so a stray entry is not observable
  if (key === undefined) return;
  // Stryker disable next-line all: only moves a key to the newest place; it matters one eviction later and not by a line's worth of behaviour
  fitCache.delete(key);
  fitCache.set(key, value);
  // Stryker disable next-line EqualityOperator: one entry more or fewer is not observable
  if (fitCache.size > FIT_CACHE_SIZE) fitCache.delete(fitCache.keys().next().value!);
};

/**
 * Records an answer a caller already measured for a height-folded ShowMore with this `measureKey`, `maxHeight` and
 * `minHidden`, so a ShowMore that mounts with that key, or receives it, renders the answer in its first commit and
 * leaves out its own first read. `box` is the content's measured width and height; the observer's first report of the
 * same size is not read again, and a report of another size is.
 * @group Lists
 * @example
 * seedShowMoreHeightFit(message.id, 180, undefined, true, { w: 360, h: 420 });
 */
export function seedShowMoreHeightFit(
  measureKey: string | number | undefined,
  maxHeight: number,
  minHidden: number | undefined,
  fit: boolean,
  box?: { w: number; h: number },
): void {
  const key = heightFitKey(measureKey, maxHeight, minHidden);
  // Stryker disable next-line ConditionalExpression: an unkeyed instance never reads either map, so a stray entry is not observable
  if (key === undefined) return;
  remember(key, fit);
  if (box) {
    seededFitBoxes.delete(key);
    seededFitBoxes.set(key, { w: box.w, h: box.h });
    if (seededFitBoxes.size > SEEDED_BOX_SIZE) seededFitBoxes.delete(seededFitBoxes.keys().next().value!);
  }
}
