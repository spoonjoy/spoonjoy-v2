import { onTestFinished, vi } from "vitest";

/**
 * Loads every font face the page's stylesheets declare and waits for each to settle. A face that
 * loads mid-test moves text between a test's layout reads; a face that fails to load settles
 * without rejecting, so a missing font does not fail a file's setup.
 *
 * @claim "Loads every font face the page's stylesheets declare" registry/ouro/lib/ouro/testing/fonts.test.ts verify:testExists(registry/ouro/lib/ouro/testing/fonts.test.ts::loadFonts > loads a declared font face, which the browser otherwise loads only once text uses it)
 */
export async function loadFonts(): Promise<void> {
  // WebKit can rebuild the face set after a stylesheet changes, so a face listed before the
  // rebuild is replaced by an unloaded one; load again until every listed face has settled.
  for (let pass = 0; pass < 5; pass += 1) {
    await Promise.allSettled([...document.fonts].map((face) => face.load()));
    await document.fonts.ready;
    if ([...document.fonts].every((face) => face.status === "loaded" || face.status === "error")) return;
  }
}

let inputFont = 0;

/** Give the centering mock a fresh font key even when the app sets a font directly on inputs. */
export function mockInputMetrics() {
  const style = document.createElement("style");
  style.textContent = `input.ouro-input { font-family: "OuroInputCenterTest${++inputFont}" !important; }`;
  document.head.append(style);
  onTestFinished(() => style.remove());
  return vi.spyOn(CanvasRenderingContext2D.prototype, "measureText").mockReturnValue({
    fontBoundingBoxAscent: 15,
    fontBoundingBoxDescent: 3,
    actualBoundingBoxAscent: 10,
  } as TextMetrics);
}
