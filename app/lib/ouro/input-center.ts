export { centerInput };

// Measures a font's vertical cap-height bias inside its line box, once per computed font string,
// so untrimmed single-line inputs sit optically centred on every engine without clipping descenders.
// Reads batch into a microtask after React's synchronous commit so mounting never interleaves
// style reads with DOM writes (test/mount-reads.test.tsx).

const cache = new Map<string, number>();
const pending = new Set<HTMLInputElement>();
let canvas: HTMLCanvasElement | undefined;

function flush(): void {
  const inputs = [...pending];
  pending.clear();
  const entries: Array<[HTMLInputElement, number]> = [];
  const dpr = window.devicePixelRatio || 1;
  for (const el of inputs) {
    if (!el.isConnected) continue;
    const s = getComputedStyle(el);
    const font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
    let padding = cache.get(font);
    if (padding === undefined) {
      const ctx = (canvas ??= document.createElement("canvas")).getContext("2d");
      if (!ctx) return;
      ctx.font = font;
      const m = ctx.measureText("H");
      // Padding moves the centre by half its size, so the signed padding is twice the bias.
      padding = m.fontBoundingBoxAscent - m.fontBoundingBoxDescent - m.actualBoundingBoxAscent;
      cache.set(font, padding);
    }
    entries.push([el, padding]);
  }
  for (const [el, padding] of entries) {
    const scaled = padding * dpr;
    el.style.setProperty("--ouro-input-py", scaled < -1 ? `${-padding}px 0` : scaled > 1 ? `0 ${padding}px` : "");
  }
}

/**
 * Shifts a single-line `<input>`'s vertical padding via `--ouro-input-py`
 * when its font sits more than half a device pixel off centre (macOS Chromium SF Pro, Windows
 * Segoe UI), leaving already-centred engines (macOS WebKit "Ouro Text", Linux CI) untouched and
 * descenders whole.
 *
 * @internal
 */
function centerInput(el: Element | null): void {
  if (!el || el.tagName !== "INPUT") return;
  if (pending.size === 0) queueMicrotask(flush);
  pending.add(el as HTMLInputElement);
}
