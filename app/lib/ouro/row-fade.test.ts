import { afterEach, describe, expect, it } from "vitest";
import { watchRowFade } from "~/lib/ouro/row-fade";

let row: HTMLElement;
let stop = () => {};
afterEach(() => {
  stop();
  row.remove();
});

function start(dir: "ltr" | "rtl", content: number) {
  row = document.createElement("div");
  row.dir = dir;
  row.style.cssText = "display:flex;overflow-x:auto;width:100px;height:20px";
  row.innerHTML = `<i style="flex:none;width:${content}px"></i>`;
  document.body.append(row);
  stop = watchRowFade(row, row.children);
}
const cut = () => ["data-before", "data-more"].filter((name) => row.hasAttribute(name));

describe("watchRowFade", () => {
  it.each(["ltr", "rtl"] as const)("marks each end that hides more, as the row scrolls, in %s", async (dir) => {
    start(dir, 300);
    expect(row.hasAttribute("data-ouro-measured")).toBe(true);
    const sign = dir === "rtl" ? -1 : 1;
    await expect.poll(cut).toEqual(["data-more"]);
    row.scrollLeft = 50 * sign;
    await expect.poll(cut).toEqual(["data-before", "data-more"]);
    row.scrollLeft = 200 * sign;
    await expect.poll(cut).toEqual(["data-before"]);
  });

  it("follows the row and its contents as they change size, until it is stopped", async () => {
    start("ltr", 80);
    const content = row.firstElementChild as HTMLElement;
    content.style.width = "300px";
    await expect.poll(cut).toEqual(["data-more"]);
    row.style.width = "400px";
    await expect.poll(cut).toEqual([]);
    stop();
    row.style.width = "100px";
    row.scrollLeft = 50;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    expect(cut()).toEqual([]);
  });
});
