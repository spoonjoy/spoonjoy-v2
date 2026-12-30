import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { audit, axeExclude, describeFindings, keptPassMiss, measureTextContrast } from "~/lib/ouro/testing/axe";

// The gate fails closed: these pages are each wrong in a way axe alone reports at a low impact or
// cannot decide, and the gate must fail every one of them, and pass the same page done right.

afterEach(() => {
  document.body.innerHTML = "";
  document.body.removeAttribute("style");
});

/** A page with a main landmark and a level-one heading, so only what a test adds can fail. */
function mountPage(content: string): HTMLElement {
  document.body.innerHTML = `<main><h1>Page</h1>${content}</main>`;
  return document.querySelector("main")!;
}

/** Where an element's text is on the screen: its first line. */
function textBox(element: Element): DOMRect {
  const range = document.createRange();
  range.selectNodeContents(element);
  return range.getClientRects()[0]!;
}

const scanPage = () => audit({ include: [document.documentElement], exclude: axeExclude.map((selector) => [selector]) });
const rules = (findings: Awaited<ReturnType<typeof scanPage>>) => findings.map((finding) => `${finding.undecided ? "undecided " : ""}${finding.rule}`);

describe("audit", () => {
  it("passes a page that is right", async () => {
    mountPage('<p style="color:#111;background:#fff">Readable text</p>');
    expect(describeFindings(await scanPage())).toBe("");
  });

  it("keeps overlapping audits from changing what either one measures", async () => {
    mountPage(
      '<style>input::placeholder { opacity: 1; color: #595959; }</style>' +
        '<label>Name <input placeholder="Your name" style="color:#111;background:#fff"></label>',
    );
    expect(await Promise.allSettled([scanPage(), scanPage()])).toEqual([
      { status: "fulfilled", value: [] },
      { status: "fulfilled", value: [] },
    ]);
  });

  it("holds the next audit until a preceding screenshot has finished", async () => {
    mountPage(
      '<style>input::placeholder { opacity: 1; color: #595959; }</style>' +
        '<label>Name <input placeholder="Your name" style="color:#111;background:#fff"></label>',
    );
    let release!: () => void;
    let entered!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const shooting = new Promise<void>((resolve) => { entered = resolve; });
    const take = page.screenshot.bind(page);
    const shots = vi.spyOn(page, "screenshot").mockImplementationOnce(async (options) => {
      entered();
      await held;
      return take(options);
    });
    const scans = vi.spyOn(axe, "run");
    const first = scanPage();
    let frames: ReturnType<typeof vi.spyOn> | undefined;
    try {
      await shooting;
      frames = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
        queueMicrotask(() => callback(performance.now()));
        return 0;
      });
      const second = scanPage();
      const checkpoint = new MessageChannel();
      await new Promise<void>((resolve) => {
        checkpoint.port1.onmessage = () => resolve();
        checkpoint.port2.postMessage(null);
      });
      checkpoint.port1.close();
      checkpoint.port2.close();
      const callsWhileHeld = scans.mock.calls.length;
      release();
      expect(await Promise.allSettled([first, second])).toEqual([
        { status: "fulfilled", value: [] },
        { status: "fulfilled", value: [] },
      ]);
      expect(callsWhileHeld).toBe(1);
    } finally {
      release();
      frames?.mockRestore();
      scans.mockRestore();
      shots.mockRestore();
    }
  });

  it("runs the next audit when the preceding audit throws", async () => {
    mountPage("<p>Readable text</p>");
    const scans = vi.spyOn(axe, "run").mockRejectedValueOnce(new Error("scan failed"));
    try {
      const [first, second] = await Promise.allSettled([scanPage(), scanPage()]);
      expect(first).toMatchObject({ status: "rejected", reason: { message: "scan failed" } });
      expect(second).toEqual({ status: "fulfilled", value: [] });
    } finally {
      scans.mockRestore();
    }
  });

  it("refuses an axe-core older than the kit's minimum, naming the version it needs and the version it found", async () => {
    mountPage("<p>Text</p>");
    const installed = axe.version;
    const scans = vi.spyOn(axe, "run");
    try {
      for (const old of ["4.11.1", "4.12.9", "4.9.0", "3.99.99", "4.13.0-canary.1", "canary"]) {
        axe.version = old;
        await expect(scanPage()).rejects.toThrow(`audit needs axe-core 4.13.0 or later, and found ${old}.`);
      }
      expect(scans).not.toHaveBeenCalled();
      for (const recent of ["4.13.0", "4.13.2", "4.100.0", "10.0.0"]) {
        axe.version = recent;
        expect(await scanPage()).toEqual([]);
      }
    } finally {
      scans.mockRestore();
      axe.version = installed;
    }
  });

  it("describes findings as one line per rule, with its impact and help, and one per node with why it fails", () => {
    const finding = { rule: "region", impact: "moderate", help: "All page content should be contained by landmarks", target: "div", summary: "Fix any of the following", undecided: false };
    expect(describeFindings([finding, { ...finding, target: "p" }, { ...finding, rule: "color-contrast", impact: "serious", help: "Contrast", target: "span", summary: "measured 2.00:1", undecided: true }])).toBe(
      "region (moderate): All page content should be contained by landmarks\n  div: Fix any of the following\n  p: Fix any of the following\nundecided color-contrast (serious): Contrast\n  span: measured 2.00:1",
    );
  });

  it("fails a violation whatever its impact: content outside every landmark is only moderate", async () => {
    mountPage("<p>In the page</p>");
    document.body.insertAdjacentHTML("beforeend", "<div>Outside every landmark</div>");
    expect(rules(await scanPage())).toEqual(["region"]);
  });

  it("fails text a tag covers, which axe cannot judge", async () => {
    mountPage('<p style="margin:0;color:#111;background:#fff;font-size:16px;line-height:24px">Covered text here</p>');
    document.querySelector("main")!.insertAdjacentHTML("beforeend", '<a href="#docs" style="position:absolute;padding:0 4px;background:#3a3a3a;color:#fff;font-size:11px;line-height:16px">tag</a>');
    const box = textBox(document.querySelector("p")!);
    // Over the middle of the line, where axe looks for what lies over text.
    Object.assign(document.querySelector<HTMLElement>("a")!.style, { left: `${box.left + box.width / 2 - 10}px`, top: `${box.top + 4}px` });
    const findings = await scanPage();
    expect(findings.map((finding) => `${finding.undecided ? "undecided " : ""}${finding.rule} ${finding.target}`)).toEqual(["undecided color-contrast p"]);
    expect(findings[0]!.summary).toMatch(/^measured \d+\.\d\d:1 against the worst pixel behind its text, needs 4\.5:1$/);
  });

  it("measures a line drawn over text as what the text is seen against, though axe never sees it", async () => {
    mountPage('<p id="crossed" style="margin:0;color:#111;background:#fff;font-size:16px;line-height:24px">Crossed text</p>');
    document.body.insertAdjacentHTML("beforeend", '<div aria-hidden="true" style="position:fixed;inset:0;pointer-events:none"><div style="position:absolute;left:0;right:0;height:2px;background:#3a3a3a"></div></div>');
    const text = document.querySelector<HTMLElement>("#crossed")!;
    const box = text.getBoundingClientRect();
    document.querySelector<HTMLElement>('[aria-hidden="true"] > div')!.style.top = `${box.top + box.height / 2}px`;
    expect(await measureTextContrast(text, 4.5)).toEqual({ pass: false, reason: expect.stringMatching(/^measured \d+\.\d\d:1/) });
    document.querySelector('[aria-hidden="true"]')!.remove();
    expect(await measureTextContrast(text, 4.5)).toEqual({ pass: true });
  });

  it("measures text the page hides from assistive technology that lets the pointer through, as decorative lettering does", async () => {
    mountPage('<p aria-hidden="true" style="margin:0;color:#bbb;background:#fff;font-size:16px;line-height:24px;pointer-events:none"><span id="decor">Decorative text</span></p>');
    expect(await measureTextContrast(document.querySelector("#decor")!, 4.5)).toEqual({ pass: false, reason: expect.stringMatching(/^measured \d+\.\d\d:1/) });
  });

  it("passes text over a gradient when every pixel behind it meets 4.5:1, and fails faint text over the same gradient", async () => {
    mountPage(
      '<p id="dark" style="margin:0;padding:8px;color:#111;background:linear-gradient(90deg,#fff,#ddd)">Dark text on a gradient</p>' +
        '<p id="faint" style="margin:0;padding:8px;color:#999;background:linear-gradient(90deg,#fff,#ddd)">Faint text on a gradient</p>',
    );
    expect(await measureTextContrast(document.querySelector("#dark")!, 4.5)).toEqual({ pass: true });
    expect(await measureTextContrast(document.querySelector("#faint")!, 4.5)).toEqual({ pass: false, reason: expect.stringMatching(/^measured \d+\.\d\d:1/) });
    const findings = await scanPage();
    expect(findings.map((finding) => `${finding.undecided ? "undecided " : ""}${finding.rule} ${finding.target}`)).toEqual(["undecided color-contrast #faint"]);
  });

  it("fails a faint placeholder, as Tailwind's base styles draw one at half the text color, and passes one that meets 4.5:1", async () => {
    // Tailwind's preflight rule for placeholders, which the Sheet story's field once had.
    const field = 'style="margin:4px;padding:4px 8px;font-size:16px;color:#111;background:#fff;border:1px solid #767676"';
    mountPage(
      "<style>#faint::placeholder { opacity: 1; color: color-mix(in oklab, currentcolor 50%, transparent); } #clear::placeholder { opacity: 1; color: #595959; }</style>" +
        `<label>Name <input id="faint" placeholder="Your name" ${field}></label><label>Email <input id="clear" placeholder="you@example.com" ${field}></label>`,
    );
    const findings = await scanPage();
    expect(findings.map((finding) => `${finding.undecided ? "undecided " : ""}${finding.rule} ${finding.target}`)).toEqual(["undecided color-contrast #faint"]);
    expect(findings[0]!.summary).toMatch(/^its placeholder measured 3\.\d\d:1 against the worst pixel behind it, needs 4\.5:1$/);
    // Once the field holds a value, the placeholder no longer shows.
    document.querySelector<HTMLInputElement>("#faint")!.value = "Ari";
    expect(describeFindings(await scanPage())).toBe("");
  });

  it("measures a placeholder against what is behind its text, not the border its field's box touches", async () => {
    // A borderless input that fills its row, as Command's search input does, flush with a grey rule.
    mountPage(
      '<div style="display:flex;width:320px;margin-top:0.5px;border-top:1px solid #999;border-bottom:1px solid #999;background:#fff">' +
        '<input aria-label="Search" placeholder="Type a command" style="flex:1;margin:0;padding:0;height:48px;border:0;outline:none;background:transparent;font-size:14px;color:#111"></div>' +
        "<style>input::placeholder { opacity: 1; color: #595959; }</style>",
    );
    expect(describeFindings(await scanPage())).toBe("");
  });

  it("leaves out a placeholder axe leaves out: aria-disabled, inert under a modal dialog, off the page or clipped away", async () => {
    const faint = 'style="padding:4px 8px;font-size:16px;color:#111;background:#fff;border:1px solid #767676"';
    mountPage(
      "<style>input::placeholder { opacity: 1; color: #bbb; }</style>" +
        `<input aria-label="Shown" id="shown" placeholder="Shown" ${faint}>` +
        `<input aria-label="Disabled" aria-disabled="true" placeholder="Disabled" ${faint}>` +
        `<input aria-label="Off the page" placeholder="Off the page" ${faint.replace('style="', 'style="position:absolute;left:-9999px;')}>` +
        `<div style="width:120px;height:0;overflow:hidden"><input aria-label="Clipped" placeholder="Clipped" ${faint}></div>`,
    );
    expect((await scanPage()).map((finding) => finding.target)).toEqual(["#shown"]);
    // A field scrolled out of a scrolling box still shows once scrolled to, as axe holds.
    document.querySelector("main")!.insertAdjacentHTML("beforeend", `<div style="height:120px;overflow:auto"><div style="height:400px"></div><input aria-label="Below" id="below" placeholder="Below" ${faint}></div>`);
    expect((await scanPage()).map((finding) => finding.target)).toEqual(["#shown", "#below"]);
    document.querySelector("#below")!.parentElement!.remove();
    // Under a modal <dialog>, the page is inert; the dialog's own field is measured.
    document.querySelector("main")!.insertAdjacentHTML("beforeend", `<dialog aria-label="Edit"><input aria-label="In the dialog" id="inside" placeholder="In the dialog" ${faint}></dialog>`);
    document.querySelector("dialog")!.showModal();
    expect((await scanPage()).filter((finding) => finding.summary.startsWith("its placeholder")).map((finding) => finding.target)).toEqual(["#inside"]);
    document.querySelector("dialog")!.close();
  });

  it("screenshots a placeholder in a popup without its container, which has no size around the fixed popup", async () => {
    mountPage("<p>Page</p>");
    document.querySelector("main")!.insertAdjacentHTML(
      "beforeend",
      '<div data-base-ui-portal=""><div role="dialog" aria-label="Search" style="position:fixed;top:40px;left:40px;width:300px;padding:8px;background:#fff">' +
        '<input aria-label="Search" id="search" placeholder="Search" style="font-size:16px;border:0;color:#111;background:#fff"></div></div>' +
        "<style>#search::placeholder { opacity: 1; color: #bbb; }</style>",
    );
    const take = page.screenshot.bind(page);
    const shots: { width: number; height: number }[] = [];
    const spy = vi.spyOn(page, "screenshot").mockImplementation((options) => {
      const box = (options as { element: Element }).element.getBoundingClientRect();
      shots.push({ width: box.width, height: box.height });
      return take(options);
    });
    try {
      expect((await scanPage()).map((finding) => finding.target)).toEqual(["#search"]);
    } finally {
      spy.mockRestore();
    }
    expect(shots.length).toBeGreaterThan(0);
    expect(shots.filter(({ width, height }) => width === 0 || height === 0)).toEqual([]);
  });

  it("names a field in a shadow root by its host, then its place in the root", async () => {
    mountPage('<div id="host"></div>');
    const root = document.querySelector("#host")!.attachShadow({ mode: "open" });
    root.innerHTML = '<style>input::placeholder { opacity: 1; color: #bbb; }</style><label>Name <input placeholder="Your name" style="font-size:16px;color:#111;background:#fff"></label>';
    expect((await scanPage()).map((finding) => finding.target)).toEqual(["#host label > input"]);
  });

  it("measures a heading's second line against the page, not the descenders of the line above", async () => {
    mountPage(
      '<h1 style="margin:0;font-size:64px;line-height:0.95;color:#111"><span style="display:block">Gyppy quip</span>' +
        '<span id="second" style="display:block;color:#666">Second line</span></h1>',
    );
    expect(await measureTextContrast(document.querySelector("#second")!, 3)).toEqual({ pass: true });
    // In a face with tall lines, as Geist's are, the descenders reach further and still do not count.
    document.head.insertAdjacentHTML(
      "beforeend",
      '<style id="tall-face">@font-face { font-family: Tall; src: local("Helvetica"), local("Arial"), local("Liberation Sans"), local("DejaVu Sans"); ascent-override: 110%; descent-override: 32%; }</style>',
    );
    document.querySelector<HTMLElement>("#second")!.parentElement!.style.fontFamily = "Tall";
    await document.fonts.load('64px "Tall"');
    expect(await measureTextContrast(document.querySelector("#second")!, 3)).toEqual({ pass: true });
    document.querySelector("#tall-face")!.remove();
  });

  it("measures text far down a long page under a sticky header as it shows once scrolled to", async () => {
    mountPage(
      '<header style="position:sticky;top:0;height:120px;background:#111;color:#fff">Header</header>' +
        '<div style="height:4000px"></div><p id="far" style="margin:0;color:#555">Far down the page</p><div style="height:4000px"></div>',
    );
    window.scrollTo(0, 0);
    expect(await measureTextContrast(document.querySelector("#far")!, 4.5)).toEqual({ pass: true });
  });

  it("measures a long list's rows from pictures of the box that scrolls them, not one picture per row", async () => {
    // The rows sit in a group taller than the screen, inside a list that scrolls and fits on it, as a
    // command palette's long list does. Each row measured alone took a screenshot of its own: Command's
    // test took nine and ran out of time on a loaded runner (ourostack/ouro-ui#1520).
    const rows = Array.from({ length: 20 }, (_, index) => `<div role="option" aria-selected="false" style="height:40px;color:#111">Row ${index + 1}</div>`).join("");
    mountPage(
      `<div id="list" role="listbox" aria-label="Rows" tabindex="0" style="height:300px;overflow:auto;background:linear-gradient(#fff,#fff)"><div role="group" aria-label="All">${rows}</div></div>`,
    );
    const take = page.screenshot.bind(page);
    const pictures: Element[] = [];
    const shots = vi.spyOn(page, "screenshot").mockImplementation((options) =>
      take(options).then((data) => {
        pictures.push((options as { element: Element }).element);
        return data;
      }),
    );
    try {
      expect(describeFindings(await scanPage())).toBe("");
    } finally {
      shots.mockRestore();
    }
    const list = document.querySelector("#list")!;
    expect(pictures.length).toBeGreaterThan(0);
    expect(pictures.filter((element) => !element.contains(list))).toEqual([]);
  });

  it("measures the separate blocks of text on a held page from one picture of the screen, and still fails the faint one", async () => {
    // Under a popup's scroll lock the picture is the screen whichever block is measured: three blocks
    // in a page taller than the screen took a picture each, and a dialog of captions and counts ran
    // a loaded runner out of time (ourostack/ouro-ui#5550).
    const gradient = "margin:0;padding:8px;background:linear-gradient(90deg,#fff,#ddd)";
    mountPage(
      `<p id="one" style="${gradient};color:#111">First block</p><p id="two" style="${gradient};color:#111">Second block</p><p id="faint" style="${gradient};color:#999">Faint block</p><div style="height:3000px"></div>`,
    );
    document.documentElement.style.overflow = "hidden";
    const take = page.screenshot.bind(page);
    const pictures: unknown[] = [];
    const shots = vi.spyOn(page, "screenshot").mockImplementation((options) =>
      take(options).then((data) => {
        pictures.push(options);
        return data;
      }),
    );
    try {
      const findings = await scanPage();
      expect(findings.map((finding) => `${finding.rule} ${finding.target}`)).toEqual(["color-contrast #faint"]);
    } finally {
      shots.mockRestore();
      document.documentElement.style.overflow = "";
    }
    // One picture of the screen for the three blocks, and one of the faint block alone to confirm its failure.
    expect(pictures).toHaveLength(2);
  });

  it("measures every label in one SVG from one screenshot of it, and fails the faint one once it is measured alone too", async () => {
    mountPage(
      '<svg role="img" aria-label="Plan" width="300" height="80"><defs><linearGradient id="paper"><stop offset="0" stop-color="#fff" /><stop offset="1" stop-color="#eee" /></linearGradient></defs>' +
        '<rect width="300" height="80" fill="url(#paper)" /><text id="dark-label" x="10" y="30" fill="#111">232 FEET</text><text id="faint-label" x="10" y="60" fill="#aaa">26 FT</text></svg>',
    );
    // The pictures the kit got: one try each, long enough on a box that holds still to wait out a
    // stall of Vitest's own process on a loaded runner.
    const take = page.screenshot.bind(page);
    const pictures: Element[] = [];
    const shots = vi.spyOn(page, "screenshot").mockImplementation((options) =>
      take(options).then((data) => {
        pictures.push((options as { element: Element }).element);
        return data;
      }),
    );
    try {
      const findings = await scanPage();
      expect(findings.map((finding) => `${finding.undecided ? "undecided " : ""}${finding.rule} ${finding.target}`)).toEqual(["undecided color-contrast #faint-label"]);
    } finally {
      shots.mockRestore();
    }
    // One picture of the SVG, and one of the faint label alone, as a sticky bar could have covered it.
    const svg = document.querySelector("svg")!;
    const faint = document.querySelector("#faint-label")!;
    expect(pictures.map((element) => (element === faint ? "the faint label" : element.contains(svg) ? "the SVG" : element.localName))).toEqual(["the SVG", "the faint label"]);
  });

  it("fails text that other text is drawn over, as a tag without a background over a line", async () => {
    mountPage(
      '<div style="position:relative"><p id="under" style="margin:0;padding:8px;color:#111;background:linear-gradient(90deg,#fff,#eee);font-size:16px;line-height:24px">Text under a tag</p>' +
        '<span id="tag" aria-hidden="true" style="position:absolute;left:8px;top:8px;color:#111;font-size:16px;line-height:24px">WWWWWWWWWW</span></div>',
    );
    expect(await measureTextContrast(document.querySelector("#under")!, 4.5)).toEqual({ pass: false, reason: expect.stringMatching(/^measured 1\.\d\d:1/) });
  });

  it("fails what axe could not decide and the kit does not measure, with axe's own message", async () => {
    // A table with a header row and no rows, as the docs' parameter tables once were.
    mountPage('<table><thead><tr><th scope="col">Parameter</th><th scope="col">Type</th></tr></thead><tbody></tbody></table>');
    const findings = await scanPage();
    expect(findings.find((finding) => finding.rule === "th-has-data-cells")).toMatchObject({ undecided: true, summary: expect.stringMatching(/data cells/i) });
  });

  it("scans the page again when a node it found leaves the page while it is measured, as a Searching… line does", async () => {
    mountPage('<p id="searching" style="margin:0;padding:8px;color:#111;background:linear-gradient(90deg,#fff,#eee)">Searching…</p>');
    const take = page.screenshot.bind(page);
    const shots = vi.spyOn(page, "screenshot").mockImplementationOnce((options) => {
      document.querySelector("#searching")?.remove();
      return take(options);
    });
    expect(await scanPage()).toEqual([]);
    shots.mockRestore();
  });

  it("fails a node that leaves the page each time it is measured, three scans running", async () => {
    mountPage('<p id="searching" style="margin:0;padding:8px;color:#111;background:linear-gradient(90deg,#fff,#eee)">Searching…</p>');
    const take = page.screenshot.bind(page);
    const shots = vi.spyOn(page, "screenshot").mockImplementation((options) => {
      const line = document.querySelector("#searching")!;
      line.replaceWith(line.cloneNode(true));
      return take(options);
    });
    const findings = await scanPage();
    shots.mockRestore();
    expect(findings).toEqual([expect.objectContaining({ rule: "color-contrast", undecided: true, summary: expect.stringMatching(/the page never held still/) })]);
  });

  it("measures text once its color transitions finish, as after a switch to dark", async () => {
    mountPage('<p id="switching" style="margin:0;padding:8px;color:#111;background:#fff;transition:color 400ms linear,background-color 400ms linear">Switching scheme</p>');
    const text = document.querySelector<HTMLElement>("#switching")!;
    // Reading the color starts the transition from it.
    void getComputedStyle(text).color;
    Object.assign(text.style, { color: "#fff", backgroundColor: "#111" });
    // Halfway, both are grey: measured then, the text would fail.
    expect(await measureTextContrast(text, 4.5)).toEqual({ pass: true });
  });

  it("scans the page as first painted: a scrolling region a resize report makes a tab stop passes, one that never becomes one fails", async () => {
    // A ResizeObserver's first report comes in the frame before the first paint, after a test's render has returned.
    const long = `<p>${"Text that runs past the bottom of its box. ".repeat(40)}</p>`;
    mountPage(`<div id="reported" role="region" aria-label="Reported" style="height:40px;overflow:auto">${long}</div><div id="never" role="region" aria-label="Never" style="height:40px;overflow:auto">${long}</div>`);
    const reported = document.querySelector<HTMLElement>("#reported")!;
    new ResizeObserver(() => (reported.tabIndex = reported.scrollHeight > reported.clientHeight ? 0 : -1)).observe(reported);
    const findings = await scanPage();
    expect(findings.map((finding) => `${finding.rule} ${finding.target}`)).toEqual(["scrollable-region-focusable #never"]);
  });

  it("fails a popup trigger whose expanded popup is missing, and passes it once the popup is there", async () => {
    mountPage('<button type="button" aria-haspopup="menu" aria-expanded="true" aria-controls="actions-menu">Actions</button>');
    expect(rules(await scanPage())).toEqual(["undecided aria-valid-attr-value"]);
    document.querySelector("main")!.insertAdjacentHTML("beforeend", '<div id="actions-menu" role="menu"><div role="menuitem" tabindex="-1">Print</div></div>');
    expect(describeFindings(await scanPage())).toBe("");
  });

  it("passes a collapsed popup trigger whose popup is not rendered yet", async () => {
    mountPage('<button type="button" aria-haspopup="menu" aria-expanded="false" aria-controls="actions-menu">Actions</button>');
    expect(describeFindings(await scanPage())).toBe("");
  });

  it("fails a control hidden from assistive technology under a modal when Tab still reaches it, and passes it when the page is inert", async () => {
    document.body.innerHTML =
      '<main aria-hidden="true"><h1>Page</h1><a href="#page">Behind the dialog</a></main>' +
      '<div role="dialog" aria-modal="true" aria-label="Edit"><button type="button">Save</button></div>';
    document.querySelector<HTMLElement>('[role="dialog"] button')!.focus();
    const findings = await scanPage();
    expect(rules(findings)).toContain("undecided aria-hidden-focus");
    expect(findings.find((finding) => finding.rule === "aria-hidden-focus")!.summary).toMatch(/^Tab reaches <a> "Behind the dialog"/);
    document.querySelector("main")!.setAttribute("inert", "");
    expect(rules(await scanPage())).not.toContain("undecided aria-hidden-focus");
  });

  it("passes text an open popup covers once the popup shuts it off from assistive technology, and measures what still shows", async () => {
    mountPage('<p id="under" style="margin:0;color:#111;background:#fff;font-size:16px;line-height:24px">Under the list</p>');
    document.body.insertAdjacentHTML("beforeend", '<div role="listbox" aria-label="Herbs" style="position:fixed;background:#222;color:#111;padding:0 4px"><div role="option" aria-selected="false">Basil</div></div>');
    const text = document.querySelector<HTMLElement>("#under")!;
    const box = textBox(text);
    const list = document.querySelector<HTMLElement>('[role="listbox"]')!;
    Object.assign(list.style, { left: `${box.left - 4}px`, top: `${box.top - 4}px`, width: `${box.width + 8}px`, height: `${box.height + 8}px` });
    // Exposed to assistive technology, the covered text is still what is there to read, and it fails.
    expect(await measureTextContrast(text, 4.5)).toEqual({ pass: false, reason: expect.stringMatching(/^measured/) });
    document.querySelector("main")!.setAttribute("aria-hidden", "true");
    expect(await measureTextContrast(text, 4.5)).toEqual({ pass: true });
    // Half uncovered, the half that shows is measured against what is behind it.
    Object.assign(list.style, { width: `${box.width / 2}px` });
    text.style.color = "#ccc";
    expect(await measureTextContrast(text, 4.5)).toEqual({ pass: false, reason: expect.stringMatching(/^measured/) });
  });

  it("passes page text a popup's layer covers, which hides it while the popup is open, and measures what still shows", async () => {
    mountPage('<p id="under" style="margin:0;color:#ccc;background:#fff;font-size:16px;line-height:24px">Under the panel</p>');
    document.body.insertAdjacentHTML("beforeend", '<div data-base-ui-portal=""><div role="group" aria-label="Recipes" style="position:fixed;background:#222;color:#ccc"><p>Panel</p></div></div>');
    const text = document.querySelector<HTMLElement>("#under")!;
    const box = textBox(text);
    const panel = document.querySelector<HTMLElement>('[role="group"]')!;
    Object.assign(panel.style, { left: `${box.left - 4}px`, top: `${box.top - 4}px`, width: `${box.width + 8}px`, height: `${box.height + 8}px` });
    expect(await measureTextContrast(text, 4.5)).toEqual({ pass: true });
    Object.assign(panel.style, { width: `${box.width / 2}px` });
    expect(await measureTextContrast(text, 4.5)).toEqual({ pass: false, reason: expect.stringMatching(/^measured/) });
  });

  it("measures letters set on a curve against what is behind each turned letter, not the box around it", async () => {
    // A light ring with a dark band along its middle, and the motto in the band: each letter turns
    // with the curve, so the box around it reaches the light ring the letter itself never touches.
    const band = (id: string, fill: string) =>
      `<text font-size="14" font-family="sans-serif" font-weight="600" letter-spacing="3" dy="5"><textPath id="${id}" href="#arc" startOffset="50%" text-anchor="middle" fill="${fill}">MOBILIS IN MOBILI</textPath></text>`;
    mountPage(
      '<svg aria-hidden="true" width="260" height="150" style="background:#fff"><path id="arc" d="M 30 140 a 100 100 0 0 1 200 0" fill="none" />' +
        '<path d="M 30 140 a 100 100 0 0 1 200 0" fill="none" stroke="#ddd" stroke-width="40" />' +
        '<path d="M 30 140 a 100 100 0 0 1 200 0" fill="none" stroke="#111" stroke-width="22" />' +
        band("light-motto", "#eee") +
        "</svg>",
    );
    expect(await measureTextContrast(document.querySelector("#light-motto")!, 4.5)).toEqual({ pass: true });
    document.querySelector("#light-motto")!.setAttribute("fill", "#555");
    expect(await measureTextContrast(document.querySelector("#light-motto")!, 4.5)).toEqual({ pass: false, reason: expect.stringMatching(/^measured \d+\.\d\d:1/) });
  });

  it("measures SVG text by its fill, as a chart's axis labels are painted", async () => {
    mountPage(
      '<svg width="200" height="60" style="background:#fff"><text id="dark" x="10" y="20" font-size="12" fill="#595959">Mon</text><text id="faint" x="10" y="50" font-size="12" fill="#999">Tue</text></svg>',
    );
    expect(await measureTextContrast(document.querySelector<HTMLElement>("#dark")!, 4.5)).toEqual({ pass: true });
    expect(await measureTextContrast(document.querySelector<HTMLElement>("#faint")!, 4.5)).toEqual({ pass: false, reason: expect.stringMatching(/^measured 2\.\d\d:1/) });
  });

  it("passes a toggle inside a <label> whose text is its name and description, and fails one whose label says more", async () => {
    mountPage(
      '<label><span role="checkbox" aria-checked="false" tabindex="0" aria-labelledby="pan-label" aria-describedby="pan-hint"></span><span id="pan-label">Heat the pan</span><span id="pan-hint">Medium-high</span></label>',
    );
    expect(describeFindings(await scanPage())).toBe("");
    document.querySelector("label")!.insertAdjacentHTML("beforeend", "<span>Ten minutes</span>");
    expect(rules(await scanPage())).toEqual(["undecided aria-toggle-field-name"]);
  });

  it("passes a field with two labels when aria-labelledby names it, and fails it when nothing settles which label names it", async () => {
    mountPage('<label id="photo-label" for="photo">Recipe photo</label><label>Drop a photo here<input id="photo" type="file" aria-labelledby="photo-label"></label>');
    expect(describeFindings(await scanPage())).toBe("");
    document.querySelector("input")!.removeAttribute("aria-labelledby");
    expect(rules(await scanPage())).toEqual(["undecided form-field-multiple-labels"]);
  });

  it("passes a modal whose focus trap sends focus back a frame after it reaches the trap's edge, as Base UI's does in WebKit", async () => {
    document.body.innerHTML =
      '<main aria-hidden="true"><h1>Page</h1><a href="#page">Behind the dialog</a></main>' +
      '<div role="dialog" aria-modal="true" aria-label="Edit"><span tabindex="0" data-guard></span><button type="button">Save</button><span tabindex="0" data-guard></span></div>';
    const save = document.querySelector<HTMLElement>('[role="dialog"] button')!;
    for (const guard of document.querySelectorAll("[data-guard]")) guard.addEventListener("focus", () => requestAnimationFrame(() => save.focus()));
    save.focus();
    expect(rules(await scanPage())).not.toContain("undecided aria-hidden-focus");
  });

  it("passes a control hidden at rest that shows itself in the event that focuses it, as a toast's dismiss button does", async () => {
    mountPage('<div id="stack" aria-hidden="true"><button type="button">Dismiss</button></div><div role="dialog" aria-modal="true" aria-label="Edit"><button type="button">Save</button></div>');
    const stack = document.querySelector<HTMLElement>("#stack")!;
    stack.addEventListener("focusin", () => stack.removeAttribute("aria-hidden"));
    stack.addEventListener("focusout", () => stack.setAttribute("aria-hidden", "true"));
    document.querySelector<HTMLElement>('[role="dialog"] button')!.focus();
    expect(rules(await scanPage())).not.toContain("undecided aria-hidden-focus");
  });

  // A page behind a modal that hides it with aria-hidden, not inert: axe cannot decide whether Tab
  // reaches its link, so audit presses Tab around the page to find out.
  const behindModal = (dialog: string) =>
    (document.body.innerHTML = `<main aria-hidden="true"><h1>Page</h1><a href="#page">Behind the dialog</a></main><div role="dialog" aria-modal="true" aria-label="Edit">${dialog}</div>`);

  it("leaves focus where its Tab walk found it: nothing focused stays so, and a focus ring shows after only if it showed before", async () => {
    behindModal('<button type="button">Save</button>');
    const save = document.querySelector<HTMLElement>('[role="dialog"] button')!;
    expect(rules(await scanPage())).toContain("undecided aria-hidden-focus");
    expect(document.activeElement).toBe(document.body);
    for (const focusVisible of [false, true]) {
      save.blur();
      const options: FocusOptions & { focusVisible?: boolean } = { focusVisible };
      save.focus(options);
      expect(save.matches(":focus-visible")).toBe(focusVisible);
      await scanPage();
      expect([document.activeElement === save, save.matches(":focus-visible")]).toEqual([true, focusVisible]);
    }
  });

  it("ends its Tab walk when focus has been all the way around, not after a press for every focusable element", async () => {
    behindModal(`<button type="button">Save</button>${Array.from({ length: 30 }, (_, i) => `<button type="button" tabindex="-1">Item ${i}</button>`).join("")}`);
    let landed = 0;
    const count = () => landed++;
    document.addEventListener("focusin", count);
    try {
      expect(rules(await scanPage())).toContain("undecided aria-hidden-focus");
    } finally {
      document.removeEventListener("focusin", count);
    }
    expect(landed).toBeGreaterThanOrEqual(2);
    expect(landed).toBeLessThan(10);
  });

  it("puts back a field's caret and selected text, which Tab into a field selects whole, and the page's selection", async () => {
    behindModal('<input aria-label="Title" value="Short ribs braised"><textarea aria-label="Notes">Low and slow</textarea><p id="words">Some words</p>');
    const title = document.querySelector("input")!;
    title.focus();
    title.setSelectionRange(3, 3);
    await scanPage();
    expect([document.activeElement === title, title.selectionStart, title.selectionEnd]).toEqual([true, 3, 3]);
    const notes = document.querySelector("textarea")!;
    notes.focus();
    notes.setSelectionRange(1, 4, "backward");
    await scanPage();
    expect([notes.selectionStart, notes.selectionEnd, notes.selectionDirection]).toEqual([1, 4, "backward"]);
    notes.blur();
    const words = document.querySelector("#words")!.firstChild!;
    document.getSelection()!.setBaseAndExtent(words, 2, words, 7);
    await scanPage();
    expect(document.getSelection()!.toString()).toBe("me wo");
  });

  it("passes a page whose content arrives during its Tab walk, as that is no change the walk made", async () => {
    behindModal('<button type="button">Save</button>');
    const dialog = document.querySelector('[role="dialog"]')!;
    setTimeout(() => dialog.insertAdjacentHTML("beforeend", '<button type="button" aria-expanded="false">More</button>'), 30);
    expect(rules(await scanPage())).toContain("undecided aria-hidden-focus");
  });

  it("fails, naming what changed, when its Tab walk closes a popup that focus leaving closes, which it cannot open again", async () => {
    behindModal('<button type="button" aria-expanded="true" aria-controls="herbs">Herbs</button><div id="herbs" role="group" aria-label="Herbs list"><button type="button">Basil</button></div>');
    const herbs = document.querySelector<HTMLElement>("[aria-expanded]")!;
    const list = document.querySelector<HTMLElement>("#herbs")!;
    // Focus leaving the trigger and its list closes the list, as a disclosure that closes on Tab does.
    document.addEventListener("focusin", (event) => {
      if (!herbs.contains(event.target as Node) && !list.contains(event.target as Node)) herbs.setAttribute("aria-expanded", "false");
    });
    herbs.focus();
    await expect(scanPage()).rejects.toThrow('audit: its Tab walk changed what is open on the page and cannot change it back: <button> "Herbs" went from expanded to collapsed.');
  });

  it("puts back every scroll position it moves to measure text, the page's and a scrolled box's", async () => {
    const gradient = "margin:0;padding:8px;color:#111;background:linear-gradient(90deg,#fff,#eee)";
    mountPage(
      `<div style="height:3000px"></div><p style="${gradient}">Far down the page</p>` +
        `<div id="box" role="region" aria-label="Notes" tabindex="0" style="height:100px;overflow:auto"><div style="height:600px"></div><p style="${gradient}">Far down the box</p></div><div style="height:3000px"></div>`,
    );
    const box = document.querySelector<HTMLElement>("#box")!;
    window.scrollTo(0, 100);
    box.scrollTop = 50;
    expect(describeFindings(await scanPage())).toBe("");
    expect([window.scrollY, box.scrollTop]).toEqual([100, 50]);
    expect(await measureTextContrast(box.querySelector("p")!, 4.5)).toEqual({ pass: true });
    expect([window.scrollY, box.scrollTop]).toEqual([100, 50]);
  });

  it("scrolls to the text at once under scroll-behavior: smooth, so it never measures a page still scrolling", async () => {
    // Under a smooth scroll the screenshot could catch the page still moving, its pixels offset from the text's cells, so
    // they would fall on what is next to the text (ourostack/ouro-ui#535).
    document.documentElement.style.scrollBehavior = "smooth";
    const seen = new Set<number>();
    const record = () => seen.add(Math.round(window.scrollY));
    try {
      mountPage('<div style="height:3000px"></div><p id="far" style="margin:0;padding:8px;color:#111;background:#fff">Far down the page</p><div style="height:3000px"></div>');
      window.scrollTo({ top: 0, behavior: "instant" });
      window.addEventListener("scroll", record);
      expect(await measureTextContrast(document.querySelector("#far")!, 4.5)).toEqual({ pass: true });
    } finally {
      window.removeEventListener("scroll", record);
      document.documentElement.style.scrollBehavior = "";
    }
    // Where it scrolled to measure, and back to the top: no place in between.
    expect(seen.size).toBeLessThanOrEqual(2);
    expect(window.scrollY).toBe(0);
  });

  it("puts back the scroll position of a scrolled box inside a shadow root", async () => {
    const gradient = "margin:0;padding:8px;color:#111;background:linear-gradient(90deg,#fff,#eee)";
    const scroller = (name: string) =>
      `<div id="box" role="region" aria-label="${name}" tabindex="0" style="height:100px;overflow:auto"><div style="height:600px"></div><p style="${gradient}">Far down ${name}</p></div>`;
    mountPage('<div id="host"></div>');
    // A box in a shadow root, and another in a shadow root inside that one.
    const outer = document.querySelector("#host")!.attachShadow({ mode: "open" });
    outer.innerHTML = `${scroller("Notes")}<div id="inner"></div>`;
    const inner = outer.querySelector("#inner")!.attachShadow({ mode: "open" });
    inner.innerHTML = scroller("Steps");
    const boxes = [outer, inner].map((root) => root.querySelector<HTMLElement>("#box")!);
    boxes[0]!.scrollTop = 50;
    boxes[1]!.scrollTop = 70;
    expect(describeFindings(await scanPage())).toBe("");
    expect(boxes.map((box) => box.scrollTop)).toEqual([50, 70]);
    for (const box of boxes) expect(await measureTextContrast(box.querySelector("p")!, 4.5)).toEqual({ pass: true });
    expect(boxes.map((box) => box.scrollTop)).toEqual([50, 70]);
  });

  it("leaves no trace on the focused field when it screenshots the page", async () => {
    mountPage('<input aria-label="Title"><p id="text" style="margin:0;padding:8px;color:#111;background:linear-gradient(90deg,#fff,#eee)">Text on a gradient</p>');
    const field = document.querySelector("input")!;
    field.focus();
    expect(await measureTextContrast(document.querySelector("#text")!, 4.5)).toEqual({ pass: true });
    expect(field.outerHTML).toBe('<input aria-label="Title">');
    expect(document.activeElement).toBe(field);
  });

  it("puts its measuring rules on the page once in a scan however many pictures it takes, holds transitions still from the first picture to the last, and takes them off after", async () => {
    // Adding a style sheet makes WebKit collect every rule on the page again, and each switch restyles the whole page: once
    // a picture, that was most of a picture's cost.
    const onGradient = "margin:0;padding:8px;color:#111;background:linear-gradient(90deg,#fff,#ddd);font-size:16px;line-height:24px";
    mountPage(`<div style="height:120px"><p style="${onGradient}">First box</p></div><div style="height:${innerHeight * 2}px"></div><div style="height:120px"><p style="${onGradient}">Last box</p></div>`);
    const before = [...document.head.children];
    let sheets = 0;
    // Playwright's own screenshot puts a style sheet of its own on the page in WebKit, so only the kit's are counted.
    const ours = (node: Node) => node instanceof HTMLStyleElement && node.textContent!.includes("data-ouro-measure");
    const count = (records: MutationRecord[]) => records.forEach((record) => (sheets += [...record.addedNodes].filter(ours).length));
    const watch = new MutationObserver(count);
    watch.observe(document.head, { childList: true });
    // Each record of the still switch going on: it was off before.
    let stills = 0;
    const switchedOn = (records: MutationRecord[]) => records.forEach((record) => (stills += Number(record.oldValue === null)));
    const switches = new MutationObserver(switchedOn);
    switches.observe(document.documentElement, { attributeFilter: ["data-ouro-measure-still"], attributeOldValue: true });
    const take = page.screenshot.bind(page);
    let shots = 0;
    const spy = vi.spyOn(page, "screenshot").mockImplementation((options) => {
      shots += 1;
      return take(options);
    });
    try {
      expect(await scanPage()).toEqual([]);
    } finally {
      spy.mockRestore();
      count(watch.takeRecords());
      watch.disconnect();
      switchedOn(switches.takeRecords());
      switches.disconnect();
    }
    expect(shots).toBeGreaterThan(1);
    expect(sheets).toBe(1);
    expect(stills).toBe(1);
    expect([...document.head.children]).toEqual(before);
    expect(document.documentElement.getAttributeNames().filter((name) => name.startsWith("data-ouro-measure"))).toEqual([]);
  });

  it("takes no second picture for a popup's layer that paints nowhere near the text it measures", async () => {
    // The second picture, with the layers hidden, tells their pixels from the page's, and only the text's pixels are read.
    const main = mountPage('<div style="height:400px"><p id="text" style="margin:0;padding:8px;color:#111;background:linear-gradient(90deg,#fff,#ddd);font-size:16px;line-height:24px">Text on a gradient</p></div>');
    const box = main.getBoundingClientRect();
    main.insertAdjacentHTML("beforeend", `<div data-base-ui-portal=""><div role="group" aria-label="Panel" style="position:fixed;left:${box.left}px;top:${box.bottom - 60}px;width:120px;height:40px;background:#222;box-shadow:0 0 16px #000"></div></div>`);
    const take = page.screenshot.bind(page);
    let shots = 0;
    const spy = vi.spyOn(page, "screenshot").mockImplementation((options) => {
      shots += 1;
      return take(options);
    });
    try {
      // The scan pictures the box around the text, which reaches the panel.
      expect(await scanPage()).toEqual([]);
    } finally {
      spy.mockRestore();
    }
    expect(shots).toBe(1);
  });

  it("asks what covers a pixel of text hidden from assistive technology only where the text would fail there", async () => {
    // A hit test a pixel cost seconds on TimeGrid's hour labels, which assistive technology reads from the grid instead.
    mountPage(
      '<div style="position:relative"><p id="hidden" aria-hidden="true" style="margin:0;padding:8px;color:#111;background:linear-gradient(90deg,#fff,#ddd);font-size:16px;line-height:24px">Hidden words</p>' +
        '<span style="position:absolute;inset:0"></span></div>',
    );
    const hits = vi.spyOn(document, "elementFromPoint");
    try {
      expect(await measureTextContrast(document.querySelector("#hidden")!, 4.5)).toEqual({ pass: true });
      expect(hits).not.toHaveBeenCalled();
    } finally {
      hits.mockRestore();
    }
  });

  it("leaves no transition running when it is done, its own text's or a link's elsewhere on the page", async () => {
    // Hiding glyphs turns colors transparent and putting them back turns them back, which would
    // ease over each element's transition and leave the next measurement waiting for it.
    mountPage(
      '<p id="text" style="margin:0;padding:8px;color:#111;background:#fff;transition:color 400ms linear">Text whose color eases</p>' +
        '<p style="margin:0;padding:8px;color:#111;background:#fff"><a href="#notes" style="color:#1d4ed8;transition:color 400ms linear,text-decoration-color 400ms linear">A link whose colors ease</a></p>',
    );
    expect(await measureTextContrast(document.querySelector("#text")!, 4.5)).toEqual({ pass: true });
    expect(document.getAnimations().map((animation) => (animation as CSSTransition).transitionProperty)).toEqual([]);
  });

  it("gives a box that shows and holds still one screenshot try long enough to wait out a stall of Vitest's own process", async () => {
    mountPage('<p id="text" style="margin:0;padding:8px;color:#111;background:linear-gradient(90deg,#fff,#eee)">Text on a gradient</p>');
    const shots = vi.spyOn(page, "screenshot");
    try {
      expect(await measureTextContrast(document.querySelector("#text")!, 4.5)).toEqual({ pass: true });
      expect(shots.mock.calls.map(([options]) => options?.timeout)).toEqual([20_000]);
    } finally {
      shots.mockRestore();
    }
  });

  it("gives a box with no area, which never shows, one short screenshot try", async () => {
    mountPage('<p id="flat" style="margin:0;height:0;color:#111;background:#fff">Text over a box with no height</p>');
    const shots = vi.spyOn(page, "screenshot").mockRejectedValue(new Error("locator.screenshot: Timeout 5000ms exceeded."));
    try {
      expect(await measureTextContrast(document.querySelector("#flat")!, 4.5)).toEqual({ pass: false, reason: expect.stringMatching(/the screenshot to measure it threw: locator\.screenshot: Timeout 5000ms exceeded\.$/) });
      expect(shots.mock.calls.map(([options]) => options?.timeout)).toEqual([5000]);
    } finally {
      shots.mockRestore();
    }
  });

  it("gives a box hidden with visibility, which Playwright never takes, one short screenshot try", async () => {
    mountPage('<p id="hidden" style="margin:0;padding:8px;visibility:hidden;color:#111;background:#fff">Text in a hidden box</p>');
    const shots = vi.spyOn(page, "screenshot").mockRejectedValue(new Error("locator.screenshot: Timeout 5000ms exceeded."));
    try {
      await measureTextContrast(document.querySelector("#hidden")!, 4.5);
      expect(shots.mock.calls.map(([options]) => options?.timeout)).toEqual([5000]);
    } finally {
      shots.mockRestore();
    }
  });

  it("settles a link in running text whose block's background axe cannot read, as under an open list, by measuring the link against the text around it", async () => {
    // Each paragraph's text is all in elements, so axe reads its background at its middle, below
    // its line, where a box lies over it.
    const paragraph = (id: string, link: string, more = "", background = "#fff") =>
      `<p style="position:relative;margin:0 0 8px;padding-bottom:48px;color:#111;background:${background};font-size:16px;line-height:24px"><span>Read </span><a id="${id}" href="#${id}" style="text-decoration:none;${link}">the notes</a><span id="${id}-after"> before you cook.</span>${more}` +
      '<span style="position:absolute;left:calc(50% - 12px);top:24px;width:24px;height:24px;background:#333"></span></p>';
    mountPage(
      // The same color as the text, on white and on a gradient; a blue that stands out; a gray that does not.
      paragraph("same", "color:inherit") +
        paragraph("graded", "color:inherit", "", "linear-gradient(90deg,#fff,#ccc)") +
        paragraph("blue", "color:#2563eb") +
        paragraph("faint", "color:#333") +
        // A background that stands out, beside a badge and a link whose dark backgrounds are not the paragraph's.
        paragraph("highlit", "color:inherit;background:#7f7f7f", ' <span style="display:inline-block;background:#000;color:#fff">New</span> <a href="#more" style="background:#000;color:#fff">more</a>') +
        // A background that does not, though a dark box covers the text after it.
        paragraph("tinted", "color:inherit;background:#eee"),
    );
    // An open modal list's invisible backdrop over the whole screen, which paints nothing.
    document.body.insertAdjacentHTML("beforeend", '<div data-base-ui-portal=""><div role="presentation" data-base-ui-inert="" style="position:fixed;inset:0"></div></div>');
    const after = textBox(document.querySelector("#tinted-after")!);
    document.querySelector("#tinted-after")!.insertAdjacentHTML("afterend", '<span id="cover" style="position:fixed;background:#000"></span>');
    Object.assign(document.querySelector<HTMLElement>("#cover")!.style, { left: `${after.left + 8}px`, top: `${after.top}px`, width: `${after.width - 8}px`, height: `${after.height}px` });
    const findings = (await scanPage()).filter((finding) => finding.rule === "link-in-text-block");
    expect(findings.map((finding) => `${finding.undecided ? "undecided " : ""}${finding.rule} ${finding.target}: ${finding.summary}`)).toEqual([
      expect.stringMatching(/^undecided link-in-text-block #faint: measured 1\.\d\d:1 between its text and its block's text, and 1\.00:1 between their backgrounds; needs 3:1 for either, or a style that does not rely on color, such as an underline$/),
      expect.stringMatching(/^undecided link-in-text-block #tinted: measured 1\.00:1 between its text and its block's text, and 1\.\d\d:1 between their backgrounds; needs 3:1/),
    ]);
  });

  it("counts a popup's shadow on the text as the popup's, as it is drawn by the open popup", async () => {
    mountPage('<p id="beside" style="margin:0;color:#555;background:#fff;font-size:16px;line-height:24px">Beside the calendar</p>');
    document.body.insertAdjacentHTML("beforeend", '<div data-base-ui-portal=""><div role="dialog" aria-label="Calendar" style="position:fixed;width:120px;height:120px;background:#fff;box-shadow:0 0 16px 16px rgba(0,0,0,0.6)"></div></div>');
    const text = document.querySelector<HTMLElement>("#beside")!;
    const box = textBox(text);
    // The popup sits just past the end of the line, so only its shadow falls on the text.
    Object.assign(document.querySelector<HTMLElement>('[role="dialog"]')!.style, { left: `${box.right + 2}px`, top: `${box.top}px` });
    expect(await measureTextContrast(text, 4.5)).toEqual({ pass: true });
  });

  // A story is scanned closed and then with each of its popups open, and the page's text was measured again each time:
  // a text keeps its measured pass while nothing painted where it is drawn changes.
  describe("a kept pass", () => {
    const keepingScan = () => audit({ include: [document.documentElement], exclude: axeExclude.map((selector) => [selector]) }, { keepPasses: true });
    const onGradient = "margin:0;padding:8px;color:#111;background:linear-gradient(90deg,#fff,#ddd);font-size:16px;line-height:24px";

    /** The screenshots taken while `work` runs. */
    async function shotsDuring(work: () => Promise<unknown>): Promise<number> {
      const take = page.screenshot.bind(page);
      let count = 0;
      const shots = vi.spyOn(page, "screenshot").mockImplementation((options) => {
        count += 1;
        return take(options);
      });
      try {
        await work();
      } finally {
        shots.mockRestore();
      }
      return count;
    }

    it("holds while a popup's layer opens over the text, so the scan takes no picture of it again", async () => {
      const main = mountPage(`<p id="kept" style="${onGradient}">Measured once</p>`);
      expect(await shotsDuring(async () => expect(await keepingScan()).toEqual([]))).toBeGreaterThan(0);
      const box = textBox(document.querySelector("#kept")!);
      main.insertAdjacentHTML("beforeend", `<div data-base-ui-portal=""><div role="group" aria-label="Panel" style="position:fixed;left:${box.left}px;top:${box.top}px;width:${box.width / 2}px;height:${box.height}px;background:#222"></div></div>`);
      expect(await shotsDuring(async () => expect(await keepingScan()).toEqual([]))).toBe(0);
    });

    it("holds while the window scrolls, which moves nothing against the page, so the scan takes no picture of it again", async () => {
      mountPage(`<p id="kept" style="${onGradient}">Measured once</p><div style="height:${innerHeight * 2}px"></div>`);
      expect(await keepingScan()).toEqual([]);
      window.scrollTo({ top: 40, behavior: "instant" });
      try {
        expect(await shotsDuring(async () => expect(await keepingScan()).toEqual([]))).toBe(0);
      } finally {
        window.scrollTo({ top: 0, behavior: "instant" });
      }
    });

    it("is measured again once a scroll of the window brings a fixed or sticky bar over the text, which moves against the page", async () => {
      for (const position of ["fixed", "sticky"]) {
        // The bar starts clear of the page's heading and the text; the scroll brings the text up under it.
        document.body.style.paddingTop = "150px";
        mountPage(
          `<div aria-hidden="true" style="position:${position};left:0;top:0;width:100%;height:120px;background:#222;z-index:1"></div><div style="height:200px"></div>` +
            `<p id="kept" style="${onGradient}">Measured once</p><div style="height:${innerHeight * 2}px"></div>`,
        );
        expect(await keepingScan()).toEqual([]);
        expect(await shotsDuring(async () => expect(await keepingScan()).toEqual([]))).toBe(0);
        window.scrollTo({ top: textBox(document.querySelector("#kept")!).top + scrollY - 40, behavior: "instant" });
        try {
          expect(await shotsDuring(async () => expect(await keepingScan()).toEqual([])), position).toBeGreaterThan(0);
        } finally {
          window.scrollTo({ top: 0, behavior: "instant" });
        }
      }
    });

    it("holds while a box beside it scrolls, whose content paints nothing outside the box, what it places out of the flow included", async () => {
      // As a calendar's hour lines lie over its scrolling day, placed against it.
      mountPage(
        `<div tabindex="0" role="region" aria-label="List" id="list" style="height:60px;overflow:auto"><div style="position:relative;height:600px">` +
          '<div aria-hidden="true" style="position:absolute;inset:0;background:repeating-linear-gradient(#fff 0 20px,#eee 20px 21px)"></div></div></div>' +
          `<p id="kept" style="${onGradient}">Measured once</p>`,
      );
      expect(await keepingScan()).toEqual([]);
      document.querySelector("#list")!.scrollTop = 100;
      expect(await shotsDuring(async () => expect(await keepingScan()).toEqual([]))).toBe(0);
    });

    /** #kept far down a list that scrolls, out of its sight, inside `behind`'s box, with #below under the list where #kept would be unclipped. */
    const hiddenInList = (behind: string) =>
      `<div tabindex="0" role="region" aria-label="List" id="list" style="height:60px;overflow:auto"><div style="height:200px"></div>` +
      `<div id="behind" style="${behind}"><p id="kept" style="${onGradient}">Measured once</p></div><div style="height:100px"></div></div>` +
      '<div id="below" aria-hidden="true" style="height:400px;background:#fff"></div>';

    it("holds while what changes lies outside the list that hides the text, where the list draws none of it", async () => {
      // As a calendar's later hours, far down its own scrolling day, lie where another calendar below it changes.
      mountPage(hiddenInList(""));
      expect(await keepingScan()).toEqual([]);
      document.querySelector<HTMLElement>("#below")!.style.backgroundColor = "#eee";
      const kept = document.querySelector("#kept")!;
      expect(await shotsDuring(async () => expect(await keepingScan()).toEqual([])), keptPassMiss(kept)).toBe(0);
      expect(keptPassMiss(kept)).toBeUndefined();
    });

    it("says why a scan measured the text again, whether or not that scan kept the new pass", async () => {
      const main = mountPage(`<div id="behind"><p id="kept" style="${onGradient}">Measured once</p></div>`);
      const kept = document.querySelector("#kept")!;
      const behind = document.querySelector<HTMLElement>("#behind")!;
      /** A scan during whose measuring `change` runs, so the scan keeps no pass. */
      const scanChanging = async (change: () => void) => {
        const take = page.screenshot.bind(page);
        const shots = vi.spyOn(page, "screenshot").mockImplementation((options) => {
          change();
          return take(options);
        });
        try {
          expect(await keepingScan()).toEqual([]);
          expect(shots).toHaveBeenCalled();
        } finally {
          shots.mockRestore();
        }
      };
      await scanChanging(() => void (behind.style.backgroundColor = "#fff"));
      // This scan keeps no pass either, for another reason: it was made to measure by the first change, not its own.
      await scanChanging(() => void (behind.style.opacity = "0.99"));
      expect(keptPassMiss(kept)).toMatch(/^keepPasses: .*background-color/);
      expect(await keepingScan()).toEqual([]);
      expect(keptPassMiss(kept)).toMatch(/^keepPasses: .*opacity/);
      // A kept pass that no longer holds says what changed, though this scan keeps the new one.
      behind.style.backgroundColor = "#fefefe";
      expect(await keepingScan()).toEqual([]);
      expect(keptPassMiss(kept)).toMatch(/^stillPasses: .*background-color/);
      expect(await shotsDuring(async () => expect(await keepingScan()).toEqual([])), keptPassMiss(kept)).toBe(0);
      expect(keptPassMiss(kept)).toBeUndefined();
      // An older kept pass stays when a later scan keeps none: the next one gives that scan's reason, not only what changed since the older one.
      behind.style.backgroundColor = "#fff";
      await scanChanging(() => void (behind.style.opacity = "0.98"));
      expect(await keepingScan()).toEqual([]);
      expect(keptPassMiss(kept)).toMatch(/^keepPasses: .*opacity.*; against the older kept pass, stillPasses: .*background-color/);
      // A text first scanned with a popup open is kept by no scan, and the next one says so.
      main.insertAdjacentHTML("beforeend", `<p id="late" style="${onGradient}">Measured late</p><div data-base-ui-portal=""><div role="group" aria-label="Panel" style="position:fixed;right:0;bottom:0;width:20px;height:20px;background:#222"></div></div>`);
      expect(await keepingScan()).toEqual([]);
      main.querySelector("[data-base-ui-portal]")!.remove();
      expect(await keepingScan()).toEqual([]);
      expect(keptPassMiss(document.querySelector("#late")!)).toBe("auditOnce: a popup or a held page left no pass to keep");
    });

    it("keeps the reason a scan first gave when the page changes partway and the scan starts over", async () => {
      // Too far apart to share a picture, so #kept is measured and passes before #gone leaves the page.
      mountPage(
        `<div style="height:120px"><p id="kept" style="${onGradient}">Measured once</p></div><div style="height:${innerHeight * 2}px"></div>` +
          `<div style="height:120px"><p id="gone" style="${onGradient}">Searching…</p></div>`,
      );
      const kept = document.querySelector("#kept")!;
      const gone = document.querySelector("#gone")!;
      expect(await keepingScan()).toEqual([]);
      kept.parentElement!.style.backgroundColor = "#fefefe";
      gone.parentElement!.style.backgroundColor = "#fefefe";
      const take = page.screenshot.bind(page);
      let measuredFirst = false;
      const shots = vi.spyOn(page, "screenshot").mockImplementation((options) => {
        const { element } = options as { element: Element };
        if (element.contains(kept)) measuredFirst ||= gone.isConnected;
        if (element.contains(gone)) gone.remove();
        return take(options);
      });
      try {
        expect(await keepingScan()).toEqual([]);
      } finally {
        shots.mockRestore();
      }
      expect([measuredFirst, gone.isConnected]).toEqual([true, false]);
      expect(keptPassMiss(kept)).toMatch(/^stillPasses: .*background-color/);
    });

    it("holds when a web font is still loading as the first scan starts, waiting for it before snapshotting", async () => {
      mountPage(`<p id="kept" style="${onGradient}">Measured once</p>`);
      const fakeFace = { status: "loading" };
      const realFonts = document.fonts;
      const faces = [...realFonts, fakeFace];
      const proxyFonts = {
        get ready() {
          return new Promise<FontFaceSet>((resolve) =>
            requestAnimationFrame(() => {
              fakeFace.status = "loaded";
              resolve(realFonts);
            }),
          );
        },
        [Symbol.iterator]: () => faces[Symbol.iterator](),
      };
      const fontsSpy = vi.spyOn(document, "fonts", "get").mockReturnValue(proxyFonts as unknown as FontFaceSet);
      // If audit did not await document.fonts.ready before snapshotting, the pending font finishes loading during the
      // screenshot so keepPasses sees the loaded-font count change and drops the kept pass.
      const take = page.screenshot.bind(page);
      const shotSpy = vi.spyOn(page, "screenshot").mockImplementation((options) => {
        fakeFace.status = "loaded";
        return take(options);
      });
      try {
        expect(await keepingScan()).toEqual([]);
        shotSpy.mockRestore();
        const kept = document.querySelector("#kept")!;
        expect(await shotsDuring(async () => expect(await keepingScan()).toEqual([])), keptPassMiss(kept)).toBe(0);
      } finally {
        shotSpy.mockRestore();
        fontsSpy.mockRestore();
      }
    });

    it("is measured again once what changes lies behind the text in the list that hides them both, as scrolling the list to the text shows them together", async () => {
      mountPage(hiddenInList("background:#fff"));
      expect(await keepingScan()).toEqual([]);
      document.querySelector<HTMLElement>("#behind")!.style.backgroundColor = "#eee";
      expect(await shotsDuring(async () => keepingScan())).toBeGreaterThan(0);
    });

    it("is measured again once what changes lies under the frosted bar it is drawn on, beside the text, as the bar's blur draws it", async () => {
      mountPage(
        '<div style="position:relative;height:80px"><div id="under" aria-hidden="true" style="position:absolute;left:200px;top:0;width:40px;height:80px;background:#fff"></div>' +
          '<div style="position:absolute;inset:0;backdrop-filter:blur(8px);background:linear-gradient(90deg,rgb(255 255 255 / 0.6),rgb(230 230 230 / 0.6))">' +
          '<p id="kept" style="display:inline-block;margin:0;padding:8px;color:#111;font-size:16px;line-height:24px">Measured once</p></div></div>',
      );
      expect(await keepingScan()).toEqual([]);
      document.querySelector<HTMLElement>("#under")!.style.backgroundColor = "#000";
      expect(await shotsDuring(async () => keepingScan())).toBeGreaterThan(0);
    });

    /** A box that scrolls, `box` its own style, with a sticky bar at its top and #kept far enough down to scroll. */
    const scrollingBox = (box: string, over = "") =>
      `<div style="position:relative">${over}<div tabindex="0" role="region" aria-label="List" id="list" style="height:160px;overflow:auto;${box}">` +
      '<div aria-hidden="true" style="position:sticky;top:0;height:40px;background:#222"></div>' +
      `<div style="height:80px"></div><div style="padding:0 32px"><p id="kept" style="${onGradient}">Measured once</p></div><div style="height:400px"></div></div></div>`;

    it("holds while the box that scrolls it moves the text with everything behind it, so the scan takes no picture of it again", async () => {
      // A frosted bar elsewhere on the page, as another calendar's sticky header is, paints only inside its own box.
      mountPage(scrollingBox("background:#fff") + '<div aria-hidden="true" style="height:40px;background:rgb(255 255 255 / 0.8);backdrop-filter:blur(8px)"></div>');
      expect(await keepingScan()).toEqual([]);
      document.querySelector("#list")!.scrollTop = 20;
      expect(await shotsDuring(async () => expect(await keepingScan()).toEqual([]))).toBe(0);
    });

    it("is measured again once the box that scrolls it moves it over what stays put: a background image, a sticky bar, a layer beside", async () => {
      const overlay = '<div aria-hidden="true" style="position:absolute;left:0;top:40px;width:100%;height:40px;background:rgba(0,0,0,0.5);z-index:1"></div>';
      for (const [name, page, top] of [
        ["background image", scrollingBox("background:#fff linear-gradient(#fff,#ccc)"), 20],
        ["sticky bar", scrollingBox("background:#fff"), 100],
        ["layer beside", scrollingBox("background:#fff", overlay), 70],
      ] as const) {
        mountPage(page);
        expect(await keepingScan(), name).toEqual([]);
        document.querySelector("#list")!.scrollTop = top;
        expect(await shotsDuring(async () => keepingScan()), name).toBeGreaterThan(0);
      }
    });

    it("is measured again once a shadow from beside the text reaches it", async () => {
      mountPage(
        `<div style="position:relative"><p id="kept" style="${onGradient}">Measured once</p>` +
          '<span id="beside" aria-hidden="true" style="position:absolute;left:0;top:-40px;width:20px;height:10px"></span></div>',
      );
      expect(await keepingScan()).toEqual([]);
      document.querySelector<HTMLElement>("#beside")!.style.boxShadow = "0 40px 0 60px #222";
      expect((await keepingScan()).map((finding) => `${finding.undecided ? "undecided " : ""}${finding.rule} ${finding.target}`)).toEqual(["undecided color-contrast #kept"]);
    });

    it("keeps a pass when a nearby element's downward or inset box-shadow stays clear of the text, and re-measures when an upward shadow reaches it", async () => {
      mountPage(
        `<div style="position:relative"><p id="kept" style="${onGradient};padding:0">Measured once</p>` +
          '<div id="below" aria-hidden="true" style="margin-top:4px;height:32px;background:#fff"></div></div>',
      );
      expect(await keepingScan()).toEqual([]);
      // Two downward layers (real upward reach 2px < 4px gap) plus an inset layer: naive summing would exceed 4px.
      document.querySelector<HTMLElement>("#below")!.style.boxShadow = "0 1px 3px 0 rgba(0,0,0,0.1), 0 1px 2px -1px rgba(0,0,0,0.1), inset 0 0 20px 20px rgba(0,0,0,0.2)";
      expect(await shotsDuring(async () => expect(await keepingScan()).toEqual([]))).toBe(0);
      // An upward shadow crossing into #kept's text glyphs triggers a fresh measurement and fails contrast.
      document.querySelector<HTMLElement>("#below")!.style.boxShadow = "0 -12px 0 0 #222";
      expect((await keepingScan()).map((finding) => `${finding.undecided ? "undecided " : ""}${finding.rule} ${finding.target}`)).toEqual(["undecided color-contrast #kept"]);
    });

    it("keeps passes when a scroller's scrollend listener restores a thumb after keepingScroll", async () => {
      mountPage(
        '<div style="position:relative">' +
          '<div id="list" tabindex="0" role="region" aria-label="List" style="height:120px;overflow:auto;background:#fff">' +
          '<div style="height:200px"></div>' +
          `<div style="padding:0 16px"><p id="kept" style="${onGradient}">Scrolled into view</p></div>` +
          '<div style="height:200px"></div></div>' +
          '<span id="thumb" aria-hidden="true" style="position:absolute;left:0;top:16px;width:4px;height:40px;background:#222"></span></div>',
      );
      const list = document.querySelector<HTMLElement>("#list")!;
      const thumb = document.querySelector<HTMLElement>("#thumb")!;
      list.scrollTop = 260;
      const baseTop = 16;
      const onScroll = () => {
        thumb.style.translate = `0 ${Math.round((list.scrollTop - 260) / 4)}px`;
      };
      const onEnd = () => {
        thumb.style.top = `${baseTop + Math.round((list.scrollTop - 260) / 4)}px`;
        thumb.style.translate = "";
      };
      list.addEventListener("scroll", onScroll);
      list.addEventListener("scrollend", onEnd);
      try {
        expect(await keepingScan()).toEqual([]);
        expect(await shotsDuring(async () => expect(await keepingScan()).toEqual([]))).toBe(0);
      } finally {
        list.removeEventListener("scroll", onScroll);
        list.removeEventListener("scrollend", onEnd);
      }
    });

    it("batches overflow-hidden clamped text with neighbouring visible items without extra part screenshots", async () => {
      mountPage(
        '<div id="list" tabindex="0" role="region" aria-label="List" style="height:180px;overflow:auto;background:#fff">' +
          '<div style="height:260px"></div>' +
          `<p id="neighbor" style="margin:0;${onGradient}">6 PM</p>` +
          `<div style="width:48px;height:28px;overflow:hidden"><span id="clamped" style="display:block;font-size:12px;line-height:14px;${onGradient}">Call with the Sydney office tomorrow evening</span></div>` +
          '<div style="height:200px"></div></div>',
      );
      // Both #neighbor and #clamped's visible lines sit in the same scroll frame and share one screenshot (no extra batch or measureParts shot for clipped lines).
      expect(await shotsDuring(async () => expect(await keepingScan()).toEqual([]))).toBe(1);
    });

    it("is measured again once a pseudo-element, which paints past its element's box, appears over the text", async () => {
      mountPage(
        '<style>#tag.shown::after { content: ""; position: absolute; left: 0; top: 0; width: 300px; height: 40px; background: #222; }</style>' +
          `<div style="position:relative"><span id="tag" aria-hidden="true"></span><p id="kept" style="${onGradient}">Measured once</p></div>`,
      );
      expect(await keepingScan()).toEqual([]);
      document.querySelector("#tag")!.classList.add("shown");
      expect((await keepingScan()).map((finding) => `${finding.undecided ? "undecided " : ""}${finding.rule} ${finding.target}`)).toEqual(["undecided color-contrast #kept"]);
    });

    it("is not kept from a scan with a popup over the text, which left the covered part out: it fails once the popup closes", async () => {
      const main = mountPage('<p id="faint" style="margin:0;padding:8px;color:#bbb;background:linear-gradient(90deg,#fff,#eee);font-size:16px;line-height:24px">Under the panel</p>');
      const box = textBox(document.querySelector("#faint")!);
      main.insertAdjacentHTML("beforeend", `<div data-base-ui-portal=""><div role="group" aria-label="Panel" style="position:fixed;left:${box.left - 4}px;top:${box.top - 4}px;width:${box.width + 8}px;height:${box.height + 8}px;background:#222"></div></div>`);
      expect(await keepingScan()).toEqual([]);
      main.querySelector("[data-base-ui-portal]")!.remove();
      expect((await keepingScan()).map((finding) => `${finding.undecided ? "undecided " : ""}${finding.rule} ${finding.target}`)).toEqual(["undecided color-contrast #faint"]);
    });

    // Each case below keeps #kept's pass, proves it is kept (a scan with nothing changed takes no picture), changes one
    // thing under or over the text, and expects the next scan to measure it again and fail it.
    const root = document.documentElement;
    const rootClass = root.className;
    afterEach(() => {
      root.className = rootClass;
      root.style.removeProperty("--kept-ink");
      root.style.removeProperty("--made-up-ink");
    });
    const text = 'id="kept" style="margin:0;color:#111;font-size:16px;line-height:24px"';
    // A white surface under a light gradient, so axe leaves the text's contrast to the measurement.
    const surface = "padding:8px;background:#fff linear-gradient(90deg,rgba(255,255,255,0),rgba(255,255,255,0.4))";

    /** Mounts `content`, keeps #kept's pass, makes `change`, and returns the next scan's findings as `undecided rule target`. */
    async function afterKeeping(content: string, change: (main: HTMLElement) => void): Promise<string[]> {
      const main = mountPage(content);
      expect(await keepingScan()).toEqual([]);
      const shots = await shotsDuring(async () => expect(await keepingScan()).toEqual([]));
      expect(shots, keptPassMiss(document.querySelector("#kept")!)).toBe(0);
      change(main);
      return (await keepingScan()).map((finding) => `${finding.undecided ? "undecided " : ""}${finding.rule} ${finding.target}`);
    }

    it("is measured again once an ancestor's background colour turns dark", async () => {
      const found = await afterKeeping(`<div id="ancestor" style="${surface}"><p ${text}>Measured once</p></div>`, (main) => {
        main.querySelector<HTMLElement>("#ancestor")!.style.backgroundColor = "#333";
      });
      expect(found).toEqual(["undecided color-contrast #kept"]);
    });

    it("is measured again once an ancestor fades the text", async () => {
      const found = await afterKeeping(`<div id="ancestor" style="${surface}"><p ${text}>Measured once</p></div>`, (main) => {
        main.querySelector<HTMLElement>("#ancestor")!.style.opacity = "0.25";
      });
      expect(found).toEqual(["undecided color-contrast #kept"]);
    });

    it("is measured again once an ancestor's opacity shows a child it draws outside its own box, over the text", async () => {
      const found = await afterKeeping(
        `<div style="position:relative"><p ${text.replace('style="', `style="${surface};`)}>Measured once</p>` +
          '<div id="holder" style="position:absolute;left:0;top:0;width:0;height:0;opacity:0"><div aria-hidden="true" style="position:absolute;left:0;top:0;width:320px;height:40px;background:#222"></div></div></div>',
        (main) => {
          main.querySelector<HTMLElement>("#holder")!.style.opacity = "1";
        },
      );
      expect(found).toEqual(["undecided color-contrast #kept"]);
    });

    it("is measured again once a custom property on <html> that the text's colour inherits from changes", async () => {
      const found = await afterKeeping(`<div style="color:var(--kept-ink,#111)"><p id="kept" style="margin:0;${surface};font-size:16px;line-height:24px">Measured once</p></div>`, () => {
        root.style.setProperty("--kept-ink", "#bbb");
      });
      expect(found).toEqual(["undecided color-contrast #kept"]);
    });

    it("is measured again once a theme class on <html> flips the surface behind the text through a custom property", async () => {
      const found = await afterKeeping(
        "<style>:root { --kept-surface: #fff; } .dark { --kept-surface: #2a2a2a; }</style>" +
          `<div style="padding:8px;background:var(--kept-surface) linear-gradient(90deg,rgba(255,255,255,0),rgba(255,255,255,0.2))"><p ${text}>Measured once</p></div>`,
        () => {
          root.classList.add("dark");
        },
      );
      expect(found).toContain("undecided color-contrast #kept");
    });

    it("is measured again once a new element is drawn over the text, as a scrim of the page's own", async () => {
      const found = await afterKeeping(`<div id="frame" style="position:relative"><p ${text.replace('style="', `style="${surface};`)}>Measured once</p></div>`, (main) => {
        main.querySelector("#frame")!.insertAdjacentHTML("beforeend", '<div aria-hidden="true" style="position:absolute;inset:0;background:rgba(0,0,0,0.7)"></div>');
      });
      expect(found).toEqual(["undecided color-contrast #kept"]);
    });

    it("is measured again once a layer hidden from assistive technology covers the text, which the measuring counts as page", async () => {
      const found = await afterKeeping(`<p ${text.replace('style="', `style="${surface};`)}>Measured once</p>`, (main) => {
        const box = textBox(main.querySelector("#kept")!);
        main.insertAdjacentHTML("beforeend", `<div data-base-ui-portal="" aria-hidden="true"><div style="position:fixed;left:${box.left - 4}px;top:${box.top - 4}px;width:${box.width + 8}px;height:${box.height + 8}px;background:rgba(0,0,0,0.7)"></div></div>`);
      });
      expect(found).toEqual(["undecided color-contrast #kept"]);
    });

    it("is measured again once a dark gradient appears behind the text", async () => {
      const found = await afterKeeping(
        `<div id="behind" style="padding:8px;background-color:#fff"><p id="kept" style="margin:0;color:#111;background:linear-gradient(90deg,rgba(255,255,255,0),rgba(255,255,255,0.1));font-size:16px;line-height:24px">Measured once</p></div>`,
        (main) => {
          main.querySelector<HTMLElement>("#behind")!.style.backgroundImage = "linear-gradient(#333,#444)";
        },
      );
      expect(found).toEqual(["undecided color-contrast #kept"]);
    });

    it("is measured again once an ancestor's filter darkens what is behind the text", async () => {
      const found = await afterKeeping(`<div id="ancestor" style="${surface}"><p ${text}>Measured once</p></div>`, (main) => {
        main.querySelector<HTMLElement>("#ancestor")!.style.filter = "brightness(0.3)";
      });
      expect(found).toEqual(["undecided color-contrast #kept"]);
    });

    it("is measured again once a made-up custom property on <html> that the text's colour reads through var() changes", async () => {
      const found = await afterKeeping(`<p id="kept" style="margin:0;${surface};color:var(--made-up-ink,#111);font-size:16px;line-height:24px">Measured once</p>`, () => {
        root.style.setProperty("--made-up-ink", "#bbb");
      });
      expect(found).toEqual(["undecided color-contrast #kept"]);
    });

    it("is measured again once text-transform, which no list of colour or box properties names, widens the text onto a dark part", async () => {
      // Twenty lowercase l's end well inside the white part in any sans-serif face; as capitals they run past it.
      const found = await afterKeeping(
        `<div style="width:400px;padding:8px;background:linear-gradient(90deg,#fff 0 130px,#222 130px)"><p ${text}>llllllllllllllllllll</p></div>`,
        (main) => {
          main.querySelector<HTMLElement>("#kept")!.style.textTransform = "uppercase";
        },
      );
      expect(found).toEqual(["undecided color-contrast #kept"]);
    });

    it("is never kept by a plain audit, which measures the text again each time", async () => {
      mountPage(`<p ${text.replace('style="', `style="${surface};`)}>Measured once</p>`);
      expect(await shotsDuring(async () => expect(await scanPage()).toEqual([]))).toBeGreaterThan(0);
      expect(await shotsDuring(async () => expect(await scanPage()).toEqual([]))).toBeGreaterThan(0);
    });

    it("is measured again once an element far from the text moves over it", async () => {
      const found = await afterKeeping(
        `<div style="position:relative"><p ${text.replace('style="', `style="${surface};`)}>Measured once</p>` +
          '<div id="far" aria-hidden="true" style="position:absolute;left:0;top:600px;width:320px;height:40px;background:#222"></div></div>',
        (main) => {
          main.querySelector<HTMLElement>("#far")!.style.top = "0px";
        },
      );
      expect(found).toEqual(["undecided color-contrast #kept"]);
    });

    it("is measured again once an element inside a scrolling box, but placed out of its flow, moves over the text", async () => {
      const found = await afterKeeping(
        `<div style="position:relative"><div tabindex="0" role="region" aria-label="List" style="height:60px;overflow:auto"><div style="height:600px"></div>` +
          '<div id="out" aria-hidden="true" style="position:absolute;left:0;top:600px;width:320px;height:40px;background:#222"></div></div>' +
          `<p ${text.replace('style="', `style="${surface};`)}>Measured once</p></div>`,
        (main) => {
          main.querySelector<HTMLElement>("#out")!.style.top = "60px";
        },
      );
      expect(found).toEqual(["undecided color-contrast #kept"]);
    });

    it("is measured again once an overlay with no box (display: none) shows over the text", async () => {
      const found = await afterKeeping(
        `<div style="position:relative"><p ${text.replace('style="', `style="${surface};`)}>Measured once</p>` +
          '<div id="overlay" aria-hidden="true" style="display:none;position:absolute;inset:0;background:rgba(0,0,0,0.7)"></div></div>',
        (main) => {
          main.querySelector<HTMLElement>("#overlay")!.style.display = "block";
        },
      );
      expect(found).toEqual(["undecided color-contrast #kept"]);
    });

    it("is measured again once an ancestor blends with a dark surface behind it", async () => {
      const found = await afterKeeping(`<div style="padding:4px;background:#222"><div id="ancestor" style="${surface}"><p ${text}>Measured once</p></div></div>`, (main) => {
        main.querySelector<HTMLElement>("#ancestor")!.style.mixBlendMode = "multiply";
      });
      expect(found).toEqual(["undecided color-contrast #kept"]);
    });
  });

  // A page held still where it is, as a popup's scroll lock can hold it: its body is fixed, so
  // nothing scrolls the text below the fold onto the screen. Returns the way back.
  function holdStill(): () => void {
    const { style } = document.body;
    const saved = { position: style.position, top: style.top, width: style.width };
    Object.assign(style, { position: "fixed", top: "0px", width: "100%" });
    return () => Object.assign(style, saved);
  }

  it("leaves out text below the fold that a page held still cannot scroll onto the screen, rather than measuring it against the pixels there", async () => {
    const size = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(390, 844);
    mountPage(
      '<div style="height:900px"></div><p id="low" style="margin:0;padding:8px;color:#767676;background:linear-gradient(90deg,#fff,#eee);font-size:16px;line-height:24px">Axis label</p><div style="height:400px"></div>',
    );
    const release = holdStill();
    try {
      // The text is 4.39:1 against its worst pixel where it shows: a measurement there would read the pixels beside it.
      expect(await measureTextContrast(document.querySelector("#low")!, 4.5)).toEqual({ pass: true });
    } finally {
      release();
      await page.viewport(size.width, size.height);
    }
  });

  it("leaves out text below the fold under a page held still that shares a box with text on the screen, rather than measuring it against pixels the screen does not show", async () => {
    const size = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(390, 844);
    // One box, as a chart holds its axis labels: a dark label on the screen, a faint one below the fold.
    mountPage(
      '<div id="box" style="background:linear-gradient(90deg,#fff,#eee)"><p id="top" style="margin:0;padding:8px;color:#111;font-size:16px;line-height:24px">Top label</p>' +
        '<div style="height:900px"></div><p id="low" style="margin:0;padding:8px;color:#999;font-size:16px;line-height:24px">Low label</p></div>',
    );
    // Held as a phone menu holds it: the body's overflow hidden, which axe still counts as a page it can scroll, and a
    // scroll put back once it lands, so a scroll by script shows for a moment and the picture after it shows the top.
    document.body.style.overflow = "hidden";
    const back = () => window.scrollTo(0, 0);
    window.addEventListener("scroll", back);
    const release = () => {
      window.removeEventListener("scroll", back);
      document.body.style.removeProperty("overflow");
    };
    try {
      // Measured, #low is 2.8:1: what the scan reports for it is no picture of the screen, so it is left out.
      expect(describeFindings(await audit({ include: [document.querySelector("#box")!] }))).toBe("");
    } finally {
      release();
      await page.viewport(size.width, size.height);
    }
  });

  it("measures only the part of a line the fold of a held page leaves on the screen", async () => {
    const size = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(390, 844);
    // White on near-black passes; below the fold of a held page there are no pixels to measure it against.
    mountPage('<div style="height:810px"></div><p id="cut" style="margin:0;padding:0;color:#fff;background:linear-gradient(90deg,#000,#111);font-size:16px;line-height:24px">Axis label</p><div style="height:900px"></div>');
    document.body.style.overflow = "hidden";
    const back = () => window.scrollTo(0, 0);
    window.addEventListener("scroll", back);
    try {
      const cut = document.querySelector("#cut")!;
      expect(cut.getBoundingClientRect().top).toBeLessThan(844);
      expect(cut.getBoundingClientRect().bottom).toBeGreaterThan(844);
      expect(await measureTextContrast(cut, 4.5)).toEqual({ pass: true });
    } finally {
      window.removeEventListener("scroll", back);
      document.body.style.removeProperty("overflow");
      await page.viewport(size.width, size.height);
    }
  });

  // Holds the page still as a phone menu holds it, with SVG text (a chart's axis label, measured
  // letter by letter) moved so its letters start 0.4px above the fold, short of any pixel's centre.
  function sliverAtFold(): () => void {
    const sliver = document.querySelector("#sliver")!;
    const spacer = document.querySelector<HTMLElement>("#spacer")!;
    spacer.style.height = `${spacer.offsetHeight + 843.6 - sliver.getBoundingClientRect().top}px`;
    expect(844 - sliver.getBoundingClientRect().top).toBeCloseTo(0.4, 1);
    document.body.style.overflow = "hidden";
    const back = () => window.scrollTo(0, 0);
    window.addEventListener("scroll", back);
    return () => {
      window.removeEventListener("scroll", back);
      document.body.style.removeProperty("overflow");
    };
  }
  const svgLabel = '<svg width="200" height="40" style="display:block"><text id="sliver" x="10" y="20" fill="#111" font-size="16">Axis label</text></svg>';

  it("leaves out an axis label whose sliver above the fold of a held page covers no pixel's centre", async () => {
    const size = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(390, 844);
    mountPage(`<div style="position:absolute;inset:0 0 auto"><div id="spacer" style="height:800px"></div>${svgLabel}<div style="height:900px"></div></div>`);
    let release: (() => void) | undefined;
    try {
      release = sliverAtFold();
      expect(await measureTextContrast(document.querySelector("#sliver")!, 4.5)).toEqual({ pass: true });
    } finally {
      release?.();
      await page.viewport(size.width, size.height);
    }
  });

  it("leaves out an axis label in a shared picture whose sliver above the fold of a held page covers no pixel's centre", async () => {
    const size = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(390, 844);
    // A label on the screen first, so the sliver is measured in its picture.
    mountPage(
      '<div id="box" style="position:absolute;inset:0 0 auto;background:linear-gradient(90deg,#fff,#eee)"><p style="margin:0;padding:8px;color:#111;font-size:16px;line-height:24px">Top label</p>' +
        `<div id="spacer" style="height:760px"></div>${svgLabel}<div style="height:900px"></div></div>`,
    );
    let release: (() => void) | undefined;
    try {
      release = sliverAtFold();
      expect(describeFindings(await audit({ include: [document.querySelector("#box")!] }))).toBe("");
    } finally {
      release?.();
      await page.viewport(size.width, size.height);
    }
  });

  it("maps a held page's picture from where its frame is, when the page moves fixed boxes off the window's corner", async () => {
    const size = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(390, 844);
    // A transformed body places fixed boxes inside itself, 60px in: white text on a dark strip, white beside it.
    mountPage(
      '<div style="width:100px;padding:8px 0;background:linear-gradient(#000,#111)"><p id="strip" style="margin:0;padding:0 8px;color:#fff;font-size:16px;line-height:24px">White text</p></div>',
    );
    document.documentElement.style.paddingLeft = "60px";
    Object.assign(document.body.style, { margin: "0", height: "844px", overflow: "hidden", transform: "translateZ(0)" });
    try {
      expect(await measureTextContrast(document.querySelector("#strip")!, 4.5)).toEqual({ pass: true });
    } finally {
      document.documentElement.style.removeProperty("padding-left");
      await page.viewport(size.width, size.height);
    }
  });

  it("measures text on the screen under a page held still as it shows", async () => {
    const size = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(390, 844);
    mountPage(
      '<p id="faint" style="margin:0;padding:8px;color:#767676;background:linear-gradient(90deg,#fff,#eee);font-size:16px;line-height:24px">Axis label</p>' +
        '<p id="dark" style="margin:0;padding:8px;color:#111;background:linear-gradient(90deg,#fff,#eee);font-size:16px;line-height:24px">Dark label</p><div style="height:1200px"></div>',
    );
    const release = holdStill();
    try {
      expect(await measureTextContrast(document.querySelector("#faint")!, 4.5)).toEqual({ pass: false, reason: expect.stringMatching(/^measured 4\.\d\d:1 against the worst pixel behind its text, needs 4\.5:1$/) });
      expect(await measureTextContrast(document.querySelector("#dark")!, 4.5)).toEqual({ pass: true });
    } finally {
      release();
      await page.viewport(size.width, size.height);
    }
  });

  // Runs `check` at a phone's screen, 390 by 844, and puts the test frame's size back after.
  async function atPhone<T>(check: () => Promise<T>): Promise<T> {
    const size = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(390, 844);
    try {
      return await check();
    } finally {
      await page.viewport(size.width, size.height);
    }
  }

  // A paragraph 1488px tall at a phone's width, dark text (#767676) over `background`: 62 short lines that each break
  // where the fixture says, at 24px each, so its height does not hang on how wide the host app's font sets the text
  // (spoonjoy-v2#760: 1104px tall when it wrapped one long run of text).
  const tallParagraph = (background: string, id = "tall") =>
    `<p id="${id}" style="margin:0;color:#767676;background:${background};font-size:16px;line-height:24px;white-space:nowrap">${"Every line of it is text.<br>".repeat(62)}</p>`;
  const darkBelowTheFold = "linear-gradient(#fff 85%,#555)";

  it("measures a tall paragraph below a sticky header where its text can be read", async () => {
    await atPhone(async () => {
      mountPage(
        '<header style="position:sticky;top:0;height:80px;background:#111;color:#fff">Header</header>' +
          `<div style="height:1200px"></div>${tallParagraph("#fff")}<div style="height:1200px"></div>`,
      );
      window.scrollTo({ top: 200, behavior: "instant" });
      expect(await measureTextContrast(document.querySelector("#tall")!, 4.5)).toEqual({ pass: true });
      expect(window.scrollY).toBe(200);
    });
  });

  it("still fails a line drawn over a tall paragraph below a sticky header", async () => {
    await atPhone(async () => {
      mountPage(
        '<header style="position:sticky;top:0;height:80px;background:#111;color:#fff">Header</header>' +
          `<div style="height:1200px"></div><div style="position:relative">${tallParagraph("#fff")}` +
          '<div aria-hidden="true" style="position:absolute;top:960px;left:0;width:300px;height:24px;background:#767676"></div></div>' +
          '<div style="height:1200px"></div>',
      );
      expect(await measureTextContrast(document.querySelector("#tall")!, 4.5)).toEqual({ pass: false, reason: expect.stringMatching(/^measured/) });
    });
  });

  it("fails a tall paragraph whose gradient darkens below the fold, and names the part below the fold that fails", async () => {
    await atPhone(async () => {
      mountPage(tallParagraph(darkBelowTheFold));
      const paragraph = document.querySelector<HTMLElement>("#tall")!;
      expect(paragraph.getBoundingClientRect().height).toBeGreaterThan(1400);
      const verdict = await measureTextContrast(paragraph, 4.5);
      expect(verdict).toEqual({ pass: false, reason: expect.stringMatching(/^measured \d\.\d\d:1 against the worst pixel behind its text, needs 4\.5:1, in the part of its text centred \d+px below its top, scrolled onto the screen$/) });
      // The first picture is centred on the paragraph's middle; the part that fails is scrolled onto the screen from below it.
      const { reason } = verdict as { reason: string };
      expect(Number(/centred (\d+)px/.exec(reason)![1])).toBeGreaterThan(paragraph.getBoundingClientRect().height / 2);
      expect(describeFindings(await scanPage())).toMatch(/^undecided color-contrast \(serious\): .*\n {2}#tall: measured \d\.\d\d:1 against the worst pixel behind its text, needs 4\.5:1, in the part of its text centred \d+px below its top/);
    });
  });

  it("keeps the tall paragraph taller than the screen in an app whose font sets text narrow", async () => {
    await atPhone(async () => {
      document.documentElement.style.setProperty("letter-spacing", "-3px");
      try {
        mountPage(tallParagraph("#fff"));
        expect(document.querySelector("#tall")!.getBoundingClientRect().height).toBeGreaterThan(1400);
      } finally {
        document.documentElement.style.removeProperty("letter-spacing");
      }
    });
  });

  it("passes the same tall paragraph over plain white, as every part of its text meets 4.5:1", async () => {
    await atPhone(async () => {
      mountPage(tallParagraph("#fff"));
      expect(await measureTextContrast(document.querySelector("#tall")!, 4.5)).toEqual({ pass: true });
    });
  });

  it("measures a tall paragraph in a picture per screenful, not one per line, as a line once measured is not scrolled back to", async () => {
    await atPhone(async () => {
      mountPage(tallParagraph("#fff"));
      const shots = vi.spyOn(page, "screenshot");
      try {
        expect(await measureTextContrast(document.querySelector("#tall")!, 4.5)).toEqual({ pass: true });
        // The middle, then the top and the bottom: about 1500px of text on an 844px screen.
        expect(shots.mock.calls.length).toBeLessThanOrEqual(4);
      } finally {
        shots.mockRestore();
      }
    });
  });

  it("puts back the page's and a scrolled box's scroll positions after it measures a tall paragraph's parts", async () => {
    await atPhone(async () => {
      mountPage(`<div style="height:1000px"></div>${tallParagraph(darkBelowTheFold)}<div style="height:1000px"></div>`);
      window.scrollTo({ top: 300, behavior: "instant" });
      expect((await measureTextContrast(document.querySelector("#tall")!, 4.5)).pass).toBe(false);
      expect(window.scrollY).toBe(300);
    });
    await atPhone(async () => {
      mountPage(`<div id="box" role="region" aria-label="Notes" tabindex="0" style="height:300px;overflow:auto">${tallParagraph(darkBelowTheFold, "inbox")}</div>`);
      const box = document.querySelector<HTMLElement>("#box")!;
      box.scrollTop = 40;
      expect((await measureTextContrast(document.querySelector("#inbox")!, 4.5)).pass).toBe(false);
      expect([window.scrollY, box.scrollTop]).toEqual([0, 40]);
    });
  });

  it("leaves out the part of a tall paragraph that no scroll brings onto the screen, as a fixed box's below the fold", async () => {
    await atPhone(async () => {
      mountPage(`<div style="position:fixed;top:0;left:0;width:100%">${tallParagraph(darkBelowTheFold)}</div>`);
      expect(await measureTextContrast(document.querySelector("#tall")!, 4.5)).toEqual({ pass: true });
    });
  });
});
