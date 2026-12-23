/** "1 recipe", "4 recipes": the count and its noun joined by a no-break space, so the noun never wraps onto a line alone. */
export function countLabel(count: number, noun: string): string {
  return `${count}\u00a0${noun}${count === 1 ? "" : "s"}`;
}
