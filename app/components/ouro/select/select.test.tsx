import { createRef, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { Button } from "~/components/ouro/button/button";
import { Form, type FormErrors } from "~/components/ouro/form/form";
import { TextField } from "~/components/ouro/text-field/text-field";
import { Select, type SelectProps } from "~/components/ouro/select/select";
import { SelectGroup, SelectItem } from "~/components/ouro/select/select-parts";
import { focusOptionFromPopup } from "~/components/ouro/select/select-styles";
import { act } from "~/lib/ouro/testing/act";
import { drawn, expectFirstFramesInPlace, placeFarBelow, recordPopupFrames } from "~/lib/ouro/testing/popup-frames";
import { settled as settledBox } from "~/lib/ouro/testing/settled";
import { pressAndLetGo, pressDuringScroll } from "~/lib/ouro/testing/press";
import { pressTab } from "~/lib/ouro/testing/tab";

/** The colour behind an element: the nearest background around it that is not transparent. */
function behind(element: Element): string {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const color = getComputedStyle(node).backgroundColor;
    if (color !== "transparent" && !/rgba\(.*,\s*0\)$/.test(color)) return color;
  }
  return "rgb(255, 255, 255)";
}


const roots: Root[] = [];
let mounted: Element[] = [];

async function render(node: ReactNode) {
  const host = document.createElement("div");
  host.style.padding = "24px";
  host.style.maxWidth = "420px";
  document.body.append(host);
  mounted.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return {
    host,
    rerender: (next: ReactNode) => act(async () => root.render(next)),
    get root() {
      return host.querySelector<HTMLElement>('[data-ouro="select"]')!;
    },
    get trigger() {
      return host.querySelector<HTMLButtonElement>('[role="combobox"]')!;
    },
    get label() {
      return host.querySelector<HTMLElement>('[data-ouro="select"] > [data-ouro-label] > div')!;
    },
    hidden(name: string) {
      return [...host.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)].map((input) => input.value);
    },
  };
}

const courses = [
  { value: "starter", label: "Starter" },
  { value: "main", label: "Main" },
  { value: "dessert", label: "Dessert", disabled: true },
];

/** The ids an element's `aria-describedby` lists. */
const describedBy = (element: Element) => (element.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
/** The text of the elements an element's `aria-describedby` names. */
const description = (element: Element) => describedBy(element).map((id) => element.ownerDocument.getElementById(id)?.textContent ?? "");

const popup = () => document.querySelector<HTMLElement>('[data-ouro="select-popup"]');
const option = (name: string) => page.getByRole("option", { name });

/**
 * A bare list frame that the Enter key focuses, the way a keyboard open focuses a list, so the
 * fallbacks in `focusOptionFromPopup` run with no option highlighted by Base UI.
 */
function FrameHarness({ children, style }: { children?: ReactNode; style?: CSSProperties }) {
  const frame = useRef<HTMLDivElement>(null);
  return (
    <>
      <button
        type="button"
        onKeyDown={(event) => {
          // As Base UI focuses a popup's own frame: without scrolling, so WebKit has no scroll left to apply to the option
          // the frame then hands focus to (#1285).
          if (event.key === "Enter") frame.current?.focus({ preventScroll: true });
        }}
      >
        Open
      </button>
      <div ref={frame} role="presentation" tabIndex={-1} onFocus={focusOptionFromPopup} style={style}>
        {children}
      </div>
    </>
  );
}

/**
 * Presses Enter on the harness's button, as a keyboard user opens a list. The button is focused without scrolling:
 * WebKit defers a plain focus's scroll to the next layout and then reveals whatever has focus, so on a loaded runner,
 * where Enter arrives before that layout, it scrolled the option the frame had handed focus to (#1438).
 */
async function enterFrame(host: HTMLElement) {
  host.querySelector<HTMLButtonElement>("button")!.focus({ preventScroll: true });
  await userEvent.keyboard("{Enter}");
}

/** Opens the list and waits for it. */
async function open(trigger: HTMLElement) {
  await userEvent.click(trigger);
  await expect.poll(() => popup()?.hasAttribute("data-open")).toBe(true);
}

/**
 * Resizes the test frame and waits for the frame's resize event at that size. An open list
 * that lines its item up with the trigger closes on any window resize, and WebKit can deliver
 * the event well after the resize, into a later step or the next test.
 */
async function resizeTo(width: number, height: number) {
  if (innerWidth === width && innerHeight === height) return;
  const arrived = new Promise<void>((resolve) => {
    const onResize = () => {
      if (innerWidth !== width || innerHeight !== height) return;
      removeEventListener("resize", onResize);
      resolve();
    };
    addEventListener("resize", onResize);
  });
  await page.viewport(width, height);
  await arrived;
}

// On a fresh page, WebKit can deliver the resize from the runner's first viewport setting
// after the first test has opened a list, closing it. Resizing away and back here consumes it.
beforeAll(async () => {
  await resizeTo(innerWidth + 1, innerHeight);
  await resizeTo(innerWidth - 1, innerHeight);
});

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  for (const node of mounted) node.remove();
  mounted = [];
});

// First in this file's fresh page, before any focus key or pointer press.
it("keeps an Enter-opened listbox highlighted before a focus key and rings the next control on the first Tab", async () => {
  expect(document.documentElement.hasAttribute("data-ouro-input-seen")).toBe(false);
  const { trigger, host } = await render(<><Select label="Course" options={courses} /><Button>Next</Button></>);
  trigger.focus();
  await userEvent.keyboard("{Enter}");
  const starter = option("Starter");
  await expect.element(starter).toHaveAttribute("data-highlighted");
  await expect.poll(() => document.activeElement).toBe(starter.element());
  expect(starter.element().hasAttribute("data-ouro-pressed-focus")).toBe(false);
  expect(getComputedStyle(starter.element()).outlineStyle).toBe("none");
  expect(getComputedStyle(starter.element()).backgroundColor).not.toBe(behind(starter.element()));
  await userEvent.keyboard("{ArrowDown}");
  const main = option("Main");
  await expect.element(main).toHaveAttribute("data-highlighted");
  await expect.poll(() => document.activeElement).toBe(main.element());
  expect(main.element().hasAttribute("data-ouro-pressed-focus")).toBe(false);
  expect(getComputedStyle(main.element()).backgroundColor).not.toBe(behind(main.element()));
  await pressTab();
  const next = host.querySelector<HTMLElement>('[data-ouro="button"]')!;
  expect(document.activeElement).toBe(next);
  expect(getComputedStyle(next).outlineStyle).toBe("solid");
  expect(getComputedStyle(next).outlineWidth).toBe("2px");
});

describe("Select", () => {
  it("is a labeled combobox built on the Field contract", async () => {
    const { root, trigger, label } = await render(<Select label="Course" name="course" options={courses} />);
    expect(root.getAttribute("data-ouro")).toBe("select");
    expect(label.tagName).toBe("DIV");
    expect(trigger.getAttribute("aria-labelledby")).toBe(label.id);
    await expect.element(page.getByRole("combobox", { name: "Course" })).toBeVisible();
    expect(trigger.getAttribute("aria-haspopup")).toBe("listbox");
  });

  it("shows the highlighted option in the system's highlight colours under forced colours, where its fill is dropped", async () => {
    const { trigger } = await render(<Select label="Course" name="course" options={courses} />);
    // The keyboard, not a hover: WebKit can miss a hover over a list that is still opening.
    trigger.focus();
    await userEvent.keyboard("{ArrowDown}");
    const highlighted = () => popup()!.querySelector("[data-highlighted]")?.textContent;
    const ready = () =>
      popup()?.hasAttribute("data-open") && !popup()!.hasAttribute("data-ending-style") && popup()!.contains(document.activeElement) && highlighted();
    await expect.poll(ready).toBe("Starter");
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(highlighted).toBe("Main");
    await commands.emulateMedia({ forcedColors: "active" });
    try {
      const main = option("Main").element();
      expect(getComputedStyle(main).backgroundColor).not.toBe(behind(main));
    } finally {
      await commands.emulateMedia({ forcedColors: "none" });
    }
  });

  it("chooses an option, shows its label and submits its value", async () => {

    const onValueChange = vi.fn();
    const { trigger, hidden } = await render(<Select label="Course" name="course" options={courses} onValueChange={onValueChange} />);
    await open(trigger);
    await userEvent.click(option("Main"));
    expect(onValueChange).toHaveBeenCalledWith("main");
    await expect.poll(() => popup()?.hasAttribute("data-open") ?? false).toBe(false);
    expect(trigger.textContent).toBe("Main");
    expect(hidden("course")).toEqual(["main"]);
    // Focus goes back to the trigger.
    await expect.poll(() => document.activeElement).toBe(trigger);
  });

  it("shows the placeholder, muted, until an option is chosen", async () => {
    const { trigger } = await render(<Select label="Course" options={courses} placeholder="Choose a course" />);
    const value = trigger.querySelector<HTMLElement>("[data-placeholder]")!;
    expect(value.textContent).toBe("Choose a course");
    const muted = getComputedStyle(document.documentElement).getPropertyValue("--muted-foreground");
    expect(muted).not.toBe("");
    const probe = document.createElement("span");
    probe.style.color = "var(--muted-foreground)";
    document.body.append(probe);
    expect(getComputedStyle(value).color).toBe(getComputedStyle(probe).color);
    probe.remove();
  });

  it("keeps a disabled option from being chosen", async () => {
    const { trigger } = await render(<Select label="Course" options={courses} defaultValue="starter" />);
    await open(trigger);
    expect(option("Dessert").element().hasAttribute("data-disabled")).toBe(true);
    await userEvent.click(option("Dessert"), { force: true });
    expect(trigger.textContent).toBe("Starter");
  });

  it("renders groups from options, each named by its heading", async () => {
    const { trigger } = await render(
      <Select
        label="Produce"
        options={[
          { label: "Fruit", options: [{ value: "apple", label: "Apple" }] },
          { label: "Vegetables", options: [{ value: "leek", label: "Leek" }] },
          { value: "other", label: "Other" },
        ]}
      />,
    );
    await open(trigger);
    await expect.element(page.getByRole("group", { name: "Fruit" })).toBeVisible();
    await expect.element(page.getByRole("group", { name: "Vegetables" }).getByRole("option", { name: "Leek" })).toBeVisible();
    await expect.element(option("Other")).toBeVisible();
  });

  it("takes SelectItem and SelectGroup children, and shows a child's label in the trigger", async () => {
    const { trigger } = await render(
      <Select label="Produce" name="produce" defaultValue="leek">
        <>
          <SelectItem value="none">None</SelectItem>
        </>
        <SelectGroup label="Vegetables">
          <SelectItem value="leek" label="Leek">
            <span aria-hidden="true">🥬</span> Leek
          </SelectItem>
        </SelectGroup>
        {false}
        text
      </Select>,
    );
    expect(trigger.textContent).toContain("Leek");
    await open(trigger);
    await expect.element(page.getByRole("group", { name: "Vegetables" })).toBeVisible();
    await userEvent.click(option("None"));
    expect(trigger.textContent).toBe("None");
  });

  it("picks several values with multiple, as a string array", async () => {
    const onValueChange = vi.fn<(value: string[]) => void>();
    const { trigger, hidden } = await render(
      <Select label="Courses" name="courses" multiple defaultValue={["starter"]} options={courses} onValueChange={onValueChange} />,
    );
    expect(trigger.textContent).toBe("Starter");
    await open(trigger);
    await userEvent.click(option("Main"));
    expect(onValueChange).toHaveBeenLastCalledWith(["starter", "main"]);
    // The list stays open while the user picks.
    expect(popup()?.hasAttribute("data-open")).toBe(true);
    expect(trigger.textContent).toBe("Starter, Main");
    expect(hidden("courses")).toEqual(["starter", "main"]);
  });

  it("posts one entry per chosen value under its name with multiple, for formData.getAll", async () => {
    const { host, trigger } = await render(
      <form>
        <Select label="Courses" name="courses" multiple options={courses} />
      </form>,
    );
    const posted = () => new FormData(host.querySelector("form")!).getAll("courses");
    // Nothing chosen posts no entry, so the server reads an empty list.
    expect(posted()).toEqual([]);
    await open(trigger);
    await userEvent.click(option("Main"));
    await userEvent.click(option("Starter"));
    expect(posted()).toEqual(["main", "starter"]);
  });

  it("follows a controlled value", async () => {
    function Controlled() {
      const [value, setValue] = useState<string | null>("main");
      return (
        <>
          <Select label="Course" options={courses} value={value} onValueChange={setValue} />
          <button type="button" onClick={() => setValue(null)}>
            Reset
          </button>
          <output>{String(value)}</output>
        </>
      );
    }
    const { host, trigger } = await render(<Controlled />);
    expect(trigger.textContent).toBe("Main");
    await open(trigger);
    await userEvent.click(option("Starter"));
    expect(host.querySelector("output")!.textContent).toBe("starter");
    await userEvent.click(page.getByRole("button", { name: "Reset" }));
    expect(trigger.textContent).toBe("");
  });

  it("opens and chooses with the keyboard", async () => {
    const { trigger } = await render(<Select label="Course" options={courses} />);
    trigger.focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(() => popup()?.hasAttribute("data-open")).toBe(true);
    // The list takes focus a moment after it opens. A key sent before that goes to the
    // trigger, which does not move the highlight. A closing list keeps focus and its highlight
    // while it fades, so check that it is still open, not ending.
    const highlighted = () => popup()!.querySelector("[data-highlighted]")?.textContent;
    const ready = () =>
      popup()!.hasAttribute("data-open") && !popup()!.hasAttribute("data-ending-style") && popup()!.contains(document.activeElement) && highlighted();
    await expect.poll(ready).toBe("Starter");
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(highlighted).toBe("Main");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => trigger.textContent).toBe("Main");
  });

  it("closes on Escape and returns focus to the trigger", async () => {
    const { trigger } = await render(<Select label="Course" options={courses} />);
    trigger.focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(() => popup()?.contains(document.activeElement)).toBe(true);
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.activeElement === trigger).toBe(true);
    await expect.poll(() => {
      const open = popup();
      return !open || open.hasAttribute("data-closed");
    }).toBe(true);
  });

  it("moves focus from the list's frame to the chosen option after a keyboard open, where Base UI's own move can lose", async () => {
    const { trigger } = await render(<Select label="Course" options={courses} defaultValue="starter" />);
    trigger.focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => document.activeElement?.getAttribute("role")).toBe("option");
    popup()!.focus();
    await expect.poll(() => document.activeElement?.textContent).toBe("Starter");
    expect(document.activeElement?.getAttribute("role")).toBe("option");
  });

  it("highlights the option that focus moves to from the list's frame, so the arrow keys go on from it", async () => {
    const meals = [...courses.slice(0, 2), { value: "sweet", label: "Sweet" }];
    const { trigger } = await render(<Select label="Course" options={meals} defaultValue="starter" />);
    trigger.focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => document.activeElement?.getAttribute("role")).toBe("option");
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(() => document.activeElement?.textContent).toBe("Main");
    popup()!.focus();
    await expect.poll(() => document.activeElement?.textContent).toBe("Main");
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(() => document.activeElement?.textContent).toBe("Sweet");
    expect(popup()!.querySelector("[data-highlighted]")?.textContent).toBe("Sweet");
  });

  it("leaves focus on an option that is focused directly, rather than moving it to the highlighted one", async () => {
    const { trigger } = await render(<Select label="Course" options={courses} defaultValue="starter" />);
    trigger.focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => document.activeElement?.textContent).toBe("Starter");
    (option("Main").element() as HTMLElement).focus();
    expect(document.activeElement?.textContent).toBe("Main");
  });

  it("does not move a pointer open's focus off the list's frame", async () => {
    const { trigger } = await render(<Select label="Course" options={courses} />);
    await open(trigger);
    await expect.poll(() => document.activeElement?.getAttribute("role")).toBe("option");
    popup()!.focus();
    expect(document.activeElement).toBe(popup());
  });

  it("moves focus from a list's frame to the option the list has chosen, when it highlights none", async () => {
    const { host } = await render(
      <FrameHarness>
        <div role="option" tabIndex={-1} aria-selected="false">
          Starter
        </div>
        <div role="option" tabIndex={-1} aria-selected="true">
          Main
        </div>
      </FrameHarness>,
    );
    await enterFrame(host);
    await expect.poll(() => document.activeElement?.textContent).toBe("Main");
  });

  it("moves focus from a list's frame to its first enabled option, when none is highlighted or chosen", async () => {
    const { host } = await render(
      <FrameHarness>
        <div role="option" tabIndex={-1} data-disabled="">
          Starter
        </div>
        <div role="option" tabIndex={-1} aria-selected="false">
          Main
        </div>
      </FrameHarness>,
    );
    await enterFrame(host);
    await expect.poll(() => document.activeElement?.textContent).toBe("Main");
  });

  it("moves focus from a list's frame to an option without scrolling the list, which Base UI scrolls itself", async () => {
    const { host } = await render(
      <FrameHarness style={{ height: 40, overflowY: "auto" }}>
        <div style={{ height: 400 }} />
        <div role="option" tabIndex={-1} aria-selected="false">
          Dessert
        </div>
      </FrameHarness>,
    );
    await enterFrame(host);
    await expect.poll(() => document.activeElement?.textContent).toBe("Dessert");
    expect(host.querySelector('[role="presentation"]')!.scrollTop).toBe(0);
  });

  it("leaves focus on a list's frame that has no option to move to", async () => {
    const { host } = await render(<FrameHarness />);
    await enterFrame(host);
    expect(document.activeElement).toBe(host.querySelector('[role="presentation"]'));
  });

  it("shows an error, linked and marked invalid, after the description", async () => {
    const { trigger } = await render(
      <Select label="Course" options={courses} description="What you are cooking." error="Choose a course." required />,
    );
    expect(trigger.getAttribute("aria-invalid")).toBe("true");
    expect(trigger.getAttribute("aria-required")).toBe("true");
    expect(description(trigger)).toEqual(["What you are cooking.", "Choose a course."]);
  });

  it("is disabled and read-only on request", async () => {
    // The same defaultValue in both renders: changing it on an uncontrolled Select makes Base UI
    // log a development message, and test output stays clean.
    const { trigger, rerender } = await render(<Select label="Course" options={courses} disabled defaultValue="main" />);
    expect(trigger.hasAttribute("data-disabled")).toBe(true);
    await userEvent.click(trigger, { force: true });
    expect(popup()?.hasAttribute("data-open") ?? false).toBe(false);
    await rerender(<Select label="Course" options={courses} readOnly defaultValue="main" />);
    expect(trigger.hasAttribute("data-readonly")).toBe(true);
  });

  it("forwards a ref to the trigger and lets layout classes win", async () => {
    const ref = createRef<HTMLButtonElement>();
    const { root, trigger } = await render(<Select label="Course" options={courses} ref={ref} className="mt-4 w-40" />);
    expect(ref.current).toBe(trigger);
    expect(getComputedStyle(root).marginTop).toBe("16px");
    expect(getComputedStyle(root).width).toBe("160px");
  });

  it("keeps its fixed sizes at a compact --spacing: a 16px chevron and check mark, and a fine pointer's trigger at least 20px tall", async () => {
    await resizeTo(1024, 768);
    const { host, trigger } = await render(<Select label="Course" options={courses} defaultValue="starter" />);
    const chevron = () => parseFloat(getComputedStyle(trigger.querySelector("svg")!).width);
    expect(chevron()).toBeCloseTo(16);
    expect(trigger.getBoundingClientRect().height).toBeCloseTo(36);
    host.style.setProperty("--spacing", "0.05rem");
    expect(chevron()).toBeCloseTo(16);
    expect(trigger.getBoundingClientRect().height).toBeCloseTo(20);
    await open(trigger);
    const check = () => parseFloat(getComputedStyle(popup()!.querySelector('[role="option"] svg')!).width);
    expect(check()).toBeCloseTo(16);
    popup()!.style.setProperty("--spacing", "0.2rem");
    expect(check()).toBeCloseTo(16);
  });

  it("is 36px tall with a fine pointer from sm up, with 32px options", async () => {
    await resizeTo(1024, 768);
    const { trigger } = await render(<Select label="Course" options={courses} />);
    expect(trigger.getBoundingClientRect().height).toBe(36);
    await open(trigger);
    expect(option("Main").element().getBoundingClientRect().height).toBeGreaterThanOrEqual(32);
    expect(option("Main").element().getBoundingClientRect().height).toBeLessThan(44);
    // A mouse gets the list next to the trigger, not a sheet.
    expect(popup()!.hasAttribute("data-ouro-presentation")).toBe(false);
    expect(document.querySelector('[data-ouro="select-backdrop"]')).toBeNull();
  });

  it.each(["0.375rem", "1rem"])("keeps an option inside the popup's corner with a %s theme radius", async (radius) => {
    const rootStyle = document.documentElement.style;
    const previousRadius = rootStyle.getPropertyValue("--radius");
    rootStyle.setProperty("--radius", radius);
    try {
      const { trigger } = await render(<Select label="Course" options={courses} />);
      await open(trigger);
      const [item, list] = [option("Main").element() as HTMLElement, popup()!];
      // Layout widths, which the popup's opening scale leaves alone.
      const inset = (list.offsetWidth - item.offsetWidth) / 2;
      const outer = parseFloat(getComputedStyle(list).borderTopLeftRadius);
      const inner = parseFloat(getComputedStyle(item).borderTopLeftRadius);
      expect(inset).toBeGreaterThan(0);
      expect(inner).toBeCloseTo(Math.max(0, outer - inset), 1);
    } finally {
      if (previousRadius) rootStyle.setProperty("--radius", previousRadius);
      else rootStyle.removeProperty("--radius");
    }
  });

  it("stops a form submit while required and empty, and focuses the trigger", async () => {
    const submitted = vi.fn((event: FormEvent) => event.preventDefault());
    const { trigger } = await render(
      <Form onSubmit={submitted}>
        <Select label="Course" name="course" options={courses} required />
        <button type="submit">Save</button>
      </Form>,
    );
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    expect(submitted).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute("aria-invalid")).toBe("true");
  });

  it("shows a Form error for its name and drops it once a value is chosen", async () => {
    const { trigger } = await render(
      <Form errors={{ course: "That course is full." }}>
        <Select label="Course" name="course" options={courses} />
      </Form>,
    );
    expect(trigger.getAttribute("aria-invalid")).toBe("true");
    expect(description(trigger)).toEqual(["That course is full."]);
    await open(trigger);
    await userEvent.click(option("Starter"));
    await expect.poll(() => trigger.getAttribute("aria-invalid")).toBeNull();
    expect(describedBy(trigger)).toEqual([]);
  });

  it("chooses without a name or a form", async () => {
    const { trigger } = await render(<Select label="Course" options={courses} />);
    await open(trigger);
    await userEvent.click(option("Starter"));
    expect(trigger.textContent).toBe("Starter");
  });
});

describe("Select popup motion", () => {
  const timing = (element: HTMLElement) => {
    const style = getComputedStyle(element);
    const split = (value: string) => value.split(/,\s(?![^(]*\))/);
    return { duration: split(style.transitionDuration), easing: split(style.transitionTimingFunction)[0], property: style.transitionProperty };
  };

  it("grows from the point Base UI computes, in 200ms on the ease-out token, and leaves in 150ms", async () => {
    const { trigger } = await render(<Select label="Course" options={courses} />);
    await open(trigger);
    const element = popup()!;
    // Base UI holds transitions off for the first frame.
    await expect.poll(() => getComputedStyle(element).transitionProperty).not.toBe("none");
    await expect.poll(() => element.getAnimations().length).toBe(0);
    element.style.setProperty("--transform-origin", "7px 3px");
    expect(getComputedStyle(element).transformOrigin).toBe("7px 3px");
    expect(timing(element)).toEqual({ duration: ["0.2s", "0.2s"], easing: "cubic-bezier(0.23, 1, 0.32, 1)", property: "opacity, scale" });
    element.setAttribute("data-ending-style", "");
    expect(getComputedStyle(element).transitionDuration).toBe("0.15s");
    element.removeAttribute("data-ending-style");
  });
});

describe("Select list frame", () => {
  it("pads the list rather than the popup, so the scroll area meets the popup's edge", async () => {
    const { trigger } = await render(<Select label="Course" options={courses} />);
    await open(trigger);
    const list = document.querySelector<HTMLElement>('[data-slot="select-list"]')!;
    expect(getComputedStyle(popup()!).paddingTop).toBe("0px");
    expect(parseFloat(getComputedStyle(list).paddingTop)).toBeGreaterThan(0);
  });
});

describe("Select in a Form with server errors (review fix round 1, finding 7)", () => {
  it("gets focus when the errors arrive, and drops its error once the user picks another option", async () => {
    function Page() {
      const [errors, setErrors] = useState<FormErrors | undefined>();
      return (
        <Form
          errors={errors}
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            setTimeout(() => setErrors({ name: "Too short.", course: "That course is full." }));
          }}
        >
          <Select label="Course" name="course" defaultValue="main" options={[{ value: "main", label: "Main" }, { value: "side", label: "Side" }]} />
          <TextField label="Name" name="name" defaultValue="x" />
          <button type="submit">Save</button>
        </Form>
      );
    }
    await render(<Page />);
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    const trigger = document.querySelector<HTMLElement>('[role="combobox"]')!;
    // The Select comes first in the page, so it gets focus though the action listed Name first.
    await expect.poll(() => document.activeElement).toBe(trigger);
    expect(trigger.getAttribute("aria-invalid")).toBe("true");
    await userEvent.click(page.getByRole("combobox", { name: "Course" }));
    await userEvent.click(page.getByRole("option", { name: "Side" }));
    await expect.poll(() => trigger.getAttribute("aria-invalid")).toBeNull();
  });
});

describe("Select development messages", () => {
  it.each([
    ["onChange", { onChange: () => {} }, "onChange is not a prop; Select calls onValueChange with the value", "<Select onValueChange={(value) => setValue(value)}>"],
    ["isMulti", { isMulti: true }, "isMulti is not a prop", "<Select multiple>"],
    ["items", { items: courses }, "items is not a prop", '<Select options={[{ value: "main", label: "Main" }]}>'],
    ["errorMessage", { errorMessage: "Required." }, "errorMessage is not a prop", '<Select error="Required.">'],
    ["isRequired", { isRequired: true }, "isRequired is not a prop", "<Select required>"],
  ])("warns for %s with the fix", async (_name, extra, problem, fix) => {
    const props = { label: "Course", options: courses, ...extra } as unknown as SelectProps;
    const { trigger } = await render(<Select {...props} />);
    expect(warn).toHaveBeenCalledWith(`[ouro-ui] Select: ${problem}. Fix: ${fix}.`);
    expect(trigger.hasAttribute(Object.keys(extra)[0]!.toLowerCase())).toBe(false);
  });

  it("warns when both options and children are set", async () => {
    await render(
      <Select label="Course" options={courses}>
        <SelectItem value="x">X</SelectItem>
      </Select>,
    );
    expect(warn).toHaveBeenCalledWith(
      '[ouro-ui] Select: options and children are both set, so the children are ignored. Fix: <Select label="Course" options={options} />.',
    );
  });

  it("warns when there is nothing to choose", async () => {
    await render(<Select label="Course" />);
    expect(warn).toHaveBeenCalledWith(
      '[ouro-ui] Select: there are no options to choose from. Fix: <Select label="Course" options={[{ value: "main", label: "Main" }]} />.',
    );
  });

  it("warns for an appearance class and an empty label", async () => {
    await render(<Select label="" options={courses} className="bg-red-500" />);
    expect(warn).toHaveBeenCalledWith('[ouro-ui] Select: "bg-red-500" sets appearance, and className is for layout only. Fix: <Select error="What is wrong">.');
    expect(warn).toHaveBeenCalledWith('[ouro-ui] Select: label is empty, so the control has no name. Fix: <Select label="Email" hideLabel> to hide a label you still need.');
    // The label is connected through aria-labelledby, so that check passes.
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("throws with the JSX shape when a part is outside Select", () => {
    expect(() => renderToString(<SelectItem value="x">X</SelectItem>)).toThrow(
      '[ouro-ui] SelectItem: must be rendered inside <Select>. Fix: <Select label="Fruit"><SelectItem value="apple">Apple</SelectItem></Select>.',
    );
    expect(() => renderToString(<SelectGroup label="Fruit">X</SelectGroup>)).toThrow("[ouro-ui] SelectGroup: must be rendered inside <Select>.");
  });
});

describe("Select server rendering", () => {
  it("names, describes and marks the trigger in the server HTML", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = renderToString(
      <Form errors={{ course: "That course is full." }}>
        <Select label="Course" name="course" description="What you are cooking." options={courses} required />
      </Form>,
    );
    const doc = new DOMParser().parseFromString(html, "text/html");
    const trigger = doc.querySelector('[role="combobox"]')!;
    expect(doc.getElementById(trigger.getAttribute("aria-labelledby")!)!.textContent).toBe("Course");
    expect(description(trigger)).toEqual(["What you are cooking.", "That course is full."]);
    expect(trigger.getAttribute("aria-invalid")).toBe("true");
    expect(trigger.getAttribute("aria-required")).toBe("true");
    expect(error).not.toHaveBeenCalled();
  });

  it("hydrates with the same ids and no hydration warning", async () => {
    const node = <Select label="Course" name="course" description="What you are cooking." options={courses} defaultValue="main" error="Full." />;
    const host = document.createElement("div");
    host.innerHTML = renderToString(node);
    document.body.append(host);
    mounted.push(host);
    const snapshot = () =>
      [...host.querySelectorAll("button, div, p")].map((el) => [el.id, el.getAttribute("aria-labelledby"), el.getAttribute("aria-describedby")]);
    const before = snapshot();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const recoverable = vi.fn();
    let root!: Root;
    await act(async () => {
      root = hydrateRoot(host, node, { onRecoverableError: recoverable });
    });
    roots.push(root);
    expect(snapshot()).toEqual(before);
    expect(host.querySelector('[role="combobox"]')!.textContent).toBe("Main");
    expect(recoverable).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});

describe("Select under a parent's spacing", () => {
  it("keeps the 16px that space-y-4 puts between the Select and the button below it", async () => {
    // The parent's rule has zero specificity, so a margin class on the root would beat it.
    const { host } = await render(
      <div className="space-y-4">
        <Select label="Course" options={[{ value: "main", label: "Main" }]} />
        <Button>Save</Button>
      </div>,
    );
    const root = host.querySelector<HTMLElement>('[data-ouro="select"]')!;
    const button = host.querySelector<HTMLElement>('[data-ouro="button"]')!;
    expect(getComputedStyle(root).marginBottom).toBe("16px");
    expect(Math.abs(button.getBoundingClientRect().top - root.getBoundingClientRect().bottom - 16)).toBeLessThanOrEqual(1);
  });
});

describe("Select and the page's scroll", () => {
  // A long page with smooth scrolling and a scroll padding under its sticky header (a docs site's,
  // say), scrolled to 2000px, with the trigger in that header. Opening focuses and scrolls to what
  // the popup holds, which the browser did for the page too, as far as its end.
  const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  beforeEach(async () => {
    await resizeTo(1280, 800);
  });
  afterEach(() => {
    document.documentElement.removeAttribute("style");
    window.scrollTo({ top: 0, behavior: "instant" });
  });

  for (const reduced of [false, true]) {
    for (const input of ["pointer", "keyboard"] as const) {
      it(`leaves the page where it is as it opens and closes, by ${input}${reduced ? ", with reduced motion" : ""}`, async () => {
        if (reduced) await commands.emulateMedia({ reducedMotion: "reduce" });
        await render(
          <div style={{ height: 5000 }}>
            <header style={{ position: "sticky", top: 0, height: 100 }}>
              <Select label="Course" options={courses} />
            </header>
          </div>,
        );
        window.scrollTo({ top: 2000, behavior: "instant" });
        Object.assign(document.documentElement.style, { scrollBehavior: "smooth", scrollPaddingTop: "120px" });
        const painted: number[] = [];
        let reading = true;
        const read = () => {
          painted.push(window.scrollY);
          if (reading) requestAnimationFrame(read);
        };
        requestAnimationFrame(read);
        const opener = document.querySelector<HTMLElement>('[data-ouro-control="select"][data-ouro-part="trigger"]')!;
        // The list opens over the trigger with an option under the pointer, and the release lands there.
        if (input === "pointer") await pressAndLetGo('[data-ouro-control="select"][data-ouro-part="trigger"]');
        else {
          opener.focus({ preventScroll: true });
          await userEvent.keyboard("{ArrowDown}");
        }
        await expect.poll(() => {
          const open = popup();
          return Boolean(open?.hasAttribute("data-open") && !open.hasAttribute("data-starting-style") && open.getAnimations().length === 0);
        }).toBe(true);
        await frame();
        await frame();
        await userEvent.keyboard("{Escape}");
        await expect.poll(() => {
          const open = popup();
          return !open || (open.hasAttribute("data-closed") && open.getAnimations().length === 0);
        }).toBe(true);
        await frame();
        await frame();
        reading = false;
        expect(painted.length).toBeGreaterThan(2);
        expect(new Set(painted)).toEqual(new Set([2000]));
      });
    }
  }

  it("stays open and stops the page where it is, pressed as a smooth scroll begins", async () => {
    // A smooth scroll begins as the press goes down, ahead of the trigger's own handlers: the press
    // stops it where it is, holding the page from then on, not only once the popup opens, and the
    // popup opens and stays open.
    await render(
      <div style={{ height: 5000 }}>
        <header style={{ position: "sticky", top: 0, height: 100 }}>
          <Select label="Course" options={courses} />
        </header>
      </div>,
    );
    // The list opens over the trigger with an option under the pointer, and a release there 400ms
    // or more after it opens chooses that option and closes the list. WebKit can take seconds to
    // deliver the release, even in the press's own command, so the page's clock is held from the
    // press until the release has landed.
    const { behaviorAtPress } = await pressDuringScroll('[data-ouro-control="select"][data-ouro-part="trigger"]', { from: 2000, to: 4000, scroll: "begins" });
    await expect.poll(() => {
      const open = popup();
      return Boolean(open?.hasAttribute("data-open") && !open.hasAttribute("data-starting-style") && open.getAnimations().length === 0);
    }).toBe(true);
    await frame();
    await frame();
    expect(popup()!.hasAttribute("data-open")).toBe(true);
    expect(behaviorAtPress).toBe("auto");
    expect(window.scrollY).toBe(2000);
  });
});

describe("Select first frame", () => {
  const positioner = () => document.querySelector<HTMLElement>('[data-ouro="select-popup"]')?.parentElement ?? null;

  it("is in place from its first visible frame when its trigger opens it", async () => {
    placeFarBelow();
    const { trigger } = await render(<Select label="Course" name="course" options={courses} />);
    const recording = recordPopupFrames(positioner);
    await userEvent.click(trigger);
    await settledBox(drawn(positioner));
    expectFirstFramesInPlace(await recording.stop());
  });
});

describe("Select popup motion", () => {
  it("transitions only opacity when the person asked for reduced motion", async () => {
    await commands.emulateMedia({ reducedMotion: "reduce" });
    try {
      const { trigger } = await render(<Select label="Course" name="course" options={courses} />);
      await userEvent.click(trigger);
      const popup = () => document.querySelector<HTMLElement>('[data-ouro="select-popup"]');
      await expect.poll(popup).not.toBeNull();
      await expect.poll(() => popup()!.hasAttribute("data-starting-style")).toBe(false);
      expect(getComputedStyle(popup()!).transitionProperty).toBe("opacity");
    } finally {
      await commands.emulateMedia({ reducedMotion: "no-preference" });
    }
  });
});

it("draws the trigger's border opaque under a hover, so its squircle corner has no translucent seam", async () => {
  const { trigger } = await render(<Select label="Course" options={courses} />);
  const rest = getComputedStyle(trigger).borderTopColor;
  await userEvent.hover(trigger);
  await expect.poll(() => getComputedStyle(trigger).borderTopColor).not.toBe(rest);
  await expect.poll(() => getComputedStyle(trigger).borderTopColor).not.toMatch(/\//);
});
