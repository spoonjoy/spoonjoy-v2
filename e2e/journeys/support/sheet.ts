import { expect, type Locator } from "@playwright/test";
import { settledBox } from "../../ouro/story";

/**
 * Clicks `target` in `sheet` once, when the sheet is at rest and the click would land on the target. A sheet mounts open
 * at its starting place, just below the screen, and on a freshly loaded phone page it can stay there for several frames
 * before it slides. Playwright then finds the control visible and stable at the bottom edge and clicks there as the
 * sheet starts to move, and the control doesn't take the click (spoonjoy-v2#1893). Neither `data-open` nor the end of
 * `data-starting-style` proves the sheet is at rest, so this waits for both and then for every slide in the sheet to
 * finish (`settledBox`). It fails without clicking unless the target lies wholly in the viewport and in the sheet, and a
 * press at its centre, where Playwright clicks, would hit it.
 *
 * @example
 * await clickInSheet(sheet, sheet.getByRole("radio", { name: "Note", exact: true }));
 */
export async function clickInSheet(sheet: Locator, target: Locator) {
  await expect(sheet).toHaveAttribute("data-open");
  await expect(sheet).not.toHaveAttribute("data-starting-style");
  await settledBox(sheet);
  await settledBox(target);
  const { label, problems } = await target.evaluate((element, sheetElement) => {
    const describe = (node: Element) => `${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ""}${node.getAttribute("data-ouro") ? `[data-ouro="${node.getAttribute("data-ouro")}"]` : ""}`;
    const label = `${describe(element)} "${(element.textContent ?? "").trim().slice(0, 40)}"`;
    const found: string[] = [];
    const box = element.getBoundingClientRect();
    const round = (value: number) => Math.round(value * 10) / 10;
    if (!sheetElement || !sheetElement.contains(element)) return { label, problems: ["is not in the sheet"] };
    if (!sheetElement.hasAttribute("data-open") || sheetElement.hasAttribute("data-starting-style") || sheetElement.hasAttribute("data-ending-style")) found.push("is in a sheet that is not resting open");
    if (box.top < -0.5 || box.left < -0.5 || box.bottom > innerHeight + 0.5 || box.right > innerWidth + 0.5)
      found.push(`is cut off by the viewport: ${round(box.left)},${round(box.top)} to ${round(box.right)},${round(box.bottom)} in ${innerWidth} × ${innerHeight}`);
    const held = sheetElement.getBoundingClientRect();
    if (box.top < held.top - 0.5 || box.left < held.left - 0.5 || box.bottom > held.bottom + 0.5 || box.right > held.right + 0.5) found.push("sticks out of its sheet");
    const hit = element.ownerDocument.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    if (!hit || !element.contains(hit)) found.push(`a press at its centre would hit ${hit ? describe(hit) : "nothing"}`);
    return { label, problems: found };
  }, await sheet.elementHandle());
  if (problems.length) throw new Error(`clickInSheet: ${label} ${problems.join("; ")}`);
  await target.click();
}
