import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { fillWidenedText } from "~/lib/ouro/text-fill";

const prose = "A sentence that runs on. ".repeat(40);

let popup: HTMLElement;
let sheet: HTMLStyleElement;
let stop: () => void;

// The cap a dialog sets, in pixels so the arithmetic is exact.
const cap = (width: number) =>
  `.popup { width: ${width}px } .popup p { margin: 0 } :where(.popup p:not([data-ouro-fill=measuring])) { max-width: 500px }`;

beforeEach(() => {
  stop = () => {};
  sheet = document.createElement("style");
  sheet.textContent = cap(820);
  popup = document.createElement("div");
  popup.className = "popup";
  document.body.append(sheet, popup);
});

afterEach(() => {
  stop();
  sheet.remove();
  popup.remove();
});

const marked = () => [...popup.querySelectorAll("p")].map((text) => text.getAttribute("data-ouro-fill") === "");

/** Long enough for a size change to be seen and what it asked for to be drawn. */
async function drawn(): Promise<void> {
  for (let i = 0; i < 4; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
}

describe("fillWidenedText", () => {
  it.each([
    ["text of its own", `<p>${prose}</p>`],
    ["text as wide as its padded box", `<div style="width: 300px; padding-inline: 40px 60px"><p>${prose}</p></div>`],
    ["text in a padded box wider than the cap", `<div style="padding-inline: 40px 60px"><p>${prose}</p></div>`],
    ["text a pixel short of its box", `<div style="width: 300px"><p style="display: inline-block"><i style="display: inline-block; width: 299px">a</i></p></div>`],
    ["text in a box with no layout of its own", `<div style="display: contents"><p>${prose}</p></div>`],
    ["text in a column", `<div style="display: flex; flex-direction: column"><p>${prose}</p></div>`],
    ["text whose width is set to all of its box", `<p style="width: 100%">${prose}</p>`],
  ])("marks %s", (_, html) => {
    popup.innerHTML = html;
    stop = fillWidenedText(popup);
    expect(marked()).toEqual([true]);
  });

  it.each([
    ["text shorter than its box", `<div style="width: 300px"><p style="display: inline-block"><i style="display: inline-block; width: 298px">a</i></p></div>`],
    ["short text whose inline parent has no width of its own", `<span><p style="display: inline-block">Short</p></span>`],
    ["short text whose parent has no box", `<div style="display: contents"><p style="display: inline-block">Short</p></div>`],
    ["text the app caps", `<p style="max-width: 400px">${prose}</p>`],
    ["text with a width wider than the cap", `<p style="width: 700px">${prose}</p>`],
    ["text placed over a picture", `<div style="position: relative; height: 200px"><p style="position: absolute; inset-inline: 0">${prose}</p></div>`],
    ["text fixed to the screen", `<div style="transform: translate(0)"><p style="position: fixed; inset-inline: 0">${prose}</p></div>`],
    ["text in a row", `<div style="display: flex"><p>${prose}</p></div>`],
    ["text in a reversed row", `<div style="display: flex; flex-direction: row-reverse"><p>${prose}</p></div>`],
    ["text with a margin before it", `<p style="margin-inline-start: 24px">${prose}</p>`],
    ["text with a margin after it", `<p style="margin-inline-end: 24px">${prose}</p>`],
    ["text in a hidden pane", `<div style="display: none"><p>${prose}</p></div>`],
  ])("leaves %s alone", (_, html) => {
    popup.innerHTML = html;
    stop = fillWidenedText(popup);
    expect(marked()).toEqual([false]);
  });

  it("marks nothing where the dialog sets no cap", () => {
    sheet.textContent = ".popup { width: 820px }";
    popup.innerHTML = `<p>${prose}</p>`;
    stop = fillWidenedText(popup);
    expect(marked()).toEqual([false]);
  });

  // Each change also takes the mark away, so it comes back only when the text is measured again.
  const changes: [string, (text: HTMLElement) => void][] = [
    ["a class", (text) => text.classList.add("changed")],
    ["text typed in place", (text) => ((text.firstChild as Text).data += "More.")],
    ["an element added beside it", (text) => {
        // Out of the layout, so the dialog's height does not change too.
        const added = document.createElement("div");
        added.style.position = "absolute";
        text.after(added);
      },
    ],
    ["the dialog's width", () => (sheet.textContent = cap(700))],
    ["a pane that animated", (text) => text.dispatchEvent(new Event("transitionend", { bubbles: true }))],
    ["a picture that loaded", (text) => text.dispatchEvent(new Event("load"))],
    ["the window's size", () => window.dispatchEvent(new Event("resize"))],
  ];

  it.each(changes)("measures again after a change to %s", async (_, change) => {
    popup.innerHTML = `<p>${prose}</p>`;
    stop = fillWidenedText(popup);
    await drawn();
    const text = popup.querySelector("p")!;
    text.removeAttribute("data-ouro-fill");
    change(text);
    await expect.poll(marked).toEqual([true]);
  });

  it.each(changes)("measures no more after a change to %s once it is stopped", async (_, change) => {
    popup.innerHTML = `<p>${prose}</p>`;
    const end = fillWidenedText(popup);
    await drawn();
    end();
    const text = popup.querySelector("p")!;
    text.removeAttribute("data-ouro-fill");
    change(text);
    await drawn();
    expect(marked()).toEqual([false]);
  });

  it("drops every measurement it had asked for when it is stopped", async () => {
    popup.innerHTML = `<p>${prose}</p>`;
    const end = fillWidenedText(popup);
    await drawn();
    popup.querySelector("p")!.removeAttribute("data-ouro-fill");
    window.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("resize"));
    end();
    await drawn();
    expect(marked()).toEqual([false]);
  });

  it("does not measure again because of its own marks", async () => {
    popup.innerHTML = `<p>${prose}</p>`;
    stop = fillWidenedText(popup);
    await drawn();
    const seen: MutationRecord[] = [];
    const watcher = new MutationObserver((records) => seen.push(...records));
    watcher.observe(popup, { subtree: true, attributes: true });
    popup.querySelector("p")!.setAttribute("data-ouro-fill", "");
    await drawn();
    watcher.disconnect();
    expect(seen).toHaveLength(1);
  });

  it.each([
    ["closed", "hidden"],
    ["closing", "data-closed"],
  ])("keeps a %s dialog's marks, and measures what changed once it opens", async (_, attribute) => {
    popup.innerHTML = `<p>${prose}</p>`;
    stop = fillWidenedText(popup);
    await drawn();
    popup.setAttribute(attribute, "");
    popup.insertAdjacentHTML("beforeend", `<p>${prose}</p>`);
    await drawn();
    expect(marked()).toEqual([true, false]);
    popup.removeAttribute(attribute);
    await expect.poll(marked).toEqual([true, true]);
  });
});
