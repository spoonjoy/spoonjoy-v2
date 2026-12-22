import { type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { FluidSurface, type FluidSurfaceProps } from "~/components/ouro/fluid-surface/fluid-surface";
import { patchFluid, type FluidProgram, type FluidRun, type Obj } from "~/lib/ouro/a2ui-core";
import { act } from "~/lib/ouro/testing/act";

// Runs in Chromium and WebKit. The program, the recipe and the patch are those of core's conformance cases
// cook-peek-resume.json and cook-live-rearrange.json (test/a2ui.test.ts replays them): a cook mode with a step, a timer
// and a peek at the ingredients, on synthetic data. The catalog is a recipe app's, cut down to what these tests use. The
// clock is the test's own, through the surface's `now`, so every timer reads the same on every run.

const field = (label: string, kind = "string", optional = false) => ({ label, kind, optional });
const catalog = {
  catalogId: "https://example.com/a2ui/catalog.json",
  components: Object.fromEntries(["Card", "Stack", "Heading", "Text", "Image", "Badge", "List", "DescriptionList", "Separator", "Alert", "TextField", "Checkbox", "Select", "ActionButton"].map((n) => [n, {}])),
  metadata: {
    extensions: {
      bot_ouroboros_hx: {
        actions: {
          get_recipe: { consent: "read", press: "run", label: "Open recipe", description: "Open the whole recipe.", input: { recipe: field("Recipe") } },
          add_recipe_to_shopping_list: { consent: "write", press: "run", label: "Add ingredients to list", description: "Add this recipe's ingredients to your shopping list.", input: { recipe: field("Recipe"), servings: field("Servings", "integer", true) } },
        },
      },
    },
  },
};

const program = {
  "fluid": 1,
  "start": "cook",
  "state": {
    "step": {
      "index": "/recipe/steps"
    },
    "timer": {
      "timer": null
    },
    "query": {
      "text": ""
    },
    "picked": {
      "text": null
    }
  },
  "views": {
    "cook": [
      {
        "heading": "{/recipe/title}",
        "level": 1
      },
      {
        "badge": "Step {@step.n} of {@step.count}",
        "id": "position"
      },
      {
        "text": "{/recipe/steps/@step/text}",
        "id": "instruction"
      },
      {
        "row": [
          {
            "button": "Start {/recipe/steps/@step/seconds|clock} timer",
            "on": "startTimer",
            "id": "start-timer",
            "when": {
              "all": [
                "/recipe/steps/@step/seconds",
                "!@timer.running"
              ]
            }
          },
          {
            "badge": "{@timer.left|clock} left",
            "tone": "info",
            "id": "timer",
            "when": "@timer.running"
          },
          {
            "badge": "Timer done",
            "tone": "success",
            "id": "timer-done",
            "when": "@timer.done"
          }
        ],
        "id": "timer-row"
      },
      {
        "row": [
          {
            "button": "Previous step",
            "on": "prev",
            "id": "prev",
            "when": "!@step.first"
          },
          {
            "button": "Next step",
            "on": "next",
            "primary": true,
            "id": "next",
            "when": "!@step.last"
          },
          {
            "button": "Ingredients",
            "on": "peekIngredients",
            "id": "peek-ingredients"
          }
        ],
        "id": "controls"
      }
    ],
    "ingredients": [
      {
        "heading": "Ingredients",
        "level": 1
      },
      {
        "field": "Find an ingredient",
        "bind": "@query",
        "id": "find"
      },
      {
        "for": "/recipe/ingredients",
        "where": {
          "has": [
            "./name",
            "@query"
          ]
        },
        "key": "./name",
        "id": "ingredient-list",
        "each": [
          {
            "button": "{./name}, {./amount}",
            "on": "pick",
            "with": "./name",
            "current": {
              "eq": [
                "./name",
                "@picked"
              ]
            },
            "id": "pick"
          }
        ],
        "empty": [
          {
            "text": "No ingredient matches.",
            "muted": true,
            "id": "no-match"
          }
        ]
      },
      {
        "button": "Back to step {@step.n}",
        "on": "back",
        "primary": true,
        "id": "back-to-step"
      }
    ],
    "ingredient": [
      {
        "for": "/recipe/ingredients",
        "where": {
          "eq": [
            "./name",
            "@picked"
          ]
        },
        "key": "./name",
        "id": "picked-ingredient",
        "each": [
          {
            "heading": "{./name}",
            "level": 1,
            "id": "picked-name"
          },
          {
            "terms": [
              [
                "Amount",
                "{./amount}"
              ]
            ],
            "id": "picked-amount"
          },
          {
            "list": "./uses",
            "item": "Used in step {.}",
            "id": "picked-uses"
          }
        ]
      },
      {
        "action": "add_recipe_to_shopping_list",
        "input": {
          "recipe": "/recipe/id",
          "servings": "/recipe/servings"
        },
        "id": "add-to-list"
      },
      {
        "button": "Back to ingredients",
        "on": "back",
        "id": "back-to-list"
      }
    ]
  },
  "on": {
    "next": [
      {
        "next": "step"
      },
      {
        "stop": "timer"
      }
    ],
    "prev": [
      {
        "prev": "step"
      },
      {
        "stop": "timer"
      }
    ],
    "startTimer": [
      {
        "start": "timer",
        "seconds": "/recipe/steps/@step/seconds"
      }
    ],
    "peekIngredients": [
      {
        "peek": "ingredients"
      }
    ],
    "pick": [
      {
        "set": "picked",
        "to": "$value"
      },
      {
        "peek": "ingredient"
      }
    ],
    "back": [
      {
        "back": true
      }
    ]
  }
} as unknown as FluidProgram;

const data: Obj = {
  "recipe": {
    "id": "rcp_lemon_orzo",
    "title": "Lemon orzo",
    "servings": 4,
    "ingredients": [
      {
        "name": "Orzo",
        "amount": "300 g",
        "uses": [
          3
        ]
      },
      {
        "name": "Butter",
        "amount": "30 g",
        "uses": [
          2
        ]
      },
      {
        "name": "Garlic",
        "amount": "2 cloves",
        "uses": [
          2
        ]
      },
      {
        "name": "Stock",
        "amount": "750 ml",
        "uses": [
          3
        ]
      },
      {
        "name": "Lemon",
        "amount": "2",
        "uses": [
          4
        ]
      },
      {
        "name": "Parmesan",
        "amount": "40 g",
        "uses": [
          5
        ]
      },
      {
        "name": "Lemon thyme",
        "amount": "4 sprigs",
        "uses": [
          5
        ]
      }
    ],
    "steps": [
      {
        "text": "Bring a pan of salted water to the boil.",
        "seconds": 0
      },
      {
        "text": "Melt the butter and soften the garlic.",
        "seconds": 120
      },
      {
        "text": "Toast the orzo, then add the stock a ladle at a time.",
        "seconds": 600
      },
      {
        "text": "Stir in the lemon juice and zest.",
        "seconds": 0
      },
      {
        "text": "Fold in the parmesan and thyme, then rest.",
        "seconds": 180
      }
    ]
  }
};

const rearrange = {
  "state": {
    "onlyThisStep": {
      "flag": true
    }
  },
  "blocks": {
    "instruction": {
      "row": [
        {
          "card": [
            {
              "text": "{/recipe/steps/@step/text}",
              "id": "instruction-text"
            }
          ],
          "id": "step-card"
        },
        {
          "card": [
            {
              "check": "Only this step",
              "bind": "@onlyThisStep",
              "id": "only-this-step"
            },
            {
              "for": "/recipe/ingredients",
              "where": {
                "any": [
                  "!@onlyThisStep",
                  {
                    "has": [
                      "./uses",
                      "@step.n"
                    ]
                  }
                ]
              },
              "key": "./name",
              "id": "beside",
              "each": [
                {
                  "text": "{./amount} {./name}",
                  "id": "beside-item"
                }
              ]
            }
          ],
          "id": "ingredients-card"
        }
      ]
    }
  }
};

const rearranged = (() => {
  const p = patchFluid(program, rearrange);
  if (!("program" in p)) throw new Error("the rearranging patch doesn't apply");
  return p.program;
})();

let clock = 1000;
const now = () => clock;

const roots: Root[] = [];
let mounted: Element[] = [];

async function render(node: ReactNode): Promise<{ host: HTMLElement; root: Root }> {
  const host = document.createElement("div");
  document.body.append(host);
  mounted.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return { host, root };
}

function props(overrides: Partial<FluidSurfaceProps> = {}): FluidSurfaceProps {
  return { catalog, program, data, onPress: vi.fn(), onHandoff: vi.fn(), now, ...overrides };
}

const surface = (host: HTMLElement) => host.querySelector<HTMLElement>('[data-ouro="fluid-surface"]')!;
const control = (host: HTMLElement, id: string) => host.querySelector<HTMLButtonElement>(`[data-fluid-id="${id}"]`);
const press = async (host: HTMLElement, id: string) => userEvent.click(control(host, id)!);
const texts = (host: HTMLElement, selector: string) => [...host.querySelectorAll(selector)].map((n) => n.textContent);

/** Cook mode on step 3 with its timer started at 4000. */
async function toStep3(host: HTMLElement) {
  clock = 2000;
  await press(host, "next");
  await press(host, "next");
  clock = 4000;
  await press(host, "start-timer");
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  clock = 1000;
  await page.viewport(1280, 800);
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.useRealTimers();
  await act(async () => roots.splice(0).forEach((r) => r.unmount()));
  mounted.forEach((m) => m.remove());
  mounted = [];
  warn.mockRestore();
});

describe("FluidSurface", () => {
  it("peeks at the ingredients and goes back to the same step with the timer still running, focus on the control that opened the peek", async () => {
    const onRunChange = vi.fn<(run: FluidRun) => void>();
    const onProblems = vi.fn();
    const onReads = vi.fn();
    const { host } = await render(<FluidSurface {...props({ onRunChange, onProblems, onReads, className: "max-w-md" })} />);
    expect(surface(host).className).toContain("max-w-md");
    // The surface takes focus from code only, never a Tab stop of its own.
    expect(surface(host).tabIndex).toBe(-1);
    expect(page.getByRole("heading", { level: 1, name: "Lemon orzo" }).element()).toBeTruthy();
    expect(texts(host, '[data-ouro="badge"]')).toEqual(["Step 1 of 5"]);
    await toStep3(host);
    expect(texts(host, '[data-ouro="badge"]')).toEqual(["Step 3 of 5", "10:00 left"]);
    // Starting the timer took its control away, so focus is on the surface, never lost to the page.
    expect(document.activeElement).toBe(surface(host));
    // A press that keeps the view leaves focus where the person pressed (by keyboard, as WebKit focuses no clicked button).
    control(host, "next")!.focus();
    await userEvent.keyboard("{Enter}");
    expect(texts(host, '[data-ouro="badge"]')).toEqual(["Step 4 of 5"]);
    expect(document.activeElement).toBe(control(host, "next"));
    await press(host, "prev");
    expect(texts(host, '[data-ouro="badge"]')).toEqual(["Step 3 of 5"]);
    clock = 4000;
    await press(host, "start-timer");
    // The main control is solid and the rest soft, so the two look apart.
    expect(control(host, "next")!.className).not.toBe(control(host, "peek-ingredients")!.className);
    expect(control(host, "next")!.getAttribute("aria-current")).toBeNull();
    clock = 5500;
    await press(host, "peek-ingredients");
    expect(page.getByRole("heading", { level: 1, name: "Ingredients" }).element()).toBeTruthy();
    // A view of its own: focus moves to the surface, so a screen reader reads on from the view's start.
    expect(document.activeElement).toBe(surface(host));
    await page.getByRole("textbox", { name: "Find an ingredient" }).fill("lem");
    await expect.poll(() => texts(host, "[data-fluid-id^='pick.']")).toEqual(["Lemon, 2", "Lemon thyme, 4 sprigs"]);
    // Typing redraws the list and leaves focus in the field.
    expect(document.activeElement).toBe(page.getByRole("textbox", { name: "Find an ingredient" }).element());
    await press(host, "pick.Lemon");
    expect(page.getByRole("heading", { level: 1, name: "Lemon" }).element()).toBeTruthy();
    await press(host, "back-to-list");
    // Back on the list: what the person typed, the item they picked marked current and focused.
    expect((page.getByRole("textbox", { name: "Find an ingredient" }).element() as HTMLInputElement).value).toBe("lem");
    expect(control(host, "pick.Lemon")!.getAttribute("aria-current")).toBe("true");
    expect(document.activeElement).toBe(control(host, "pick.Lemon"));
    // What the surface shows now looks apart from the rest.
    expect(control(host, "pick.Lemon")!.className).not.toBe(control(host, "pick.Lemon thyme")!.className);
    clock = 64000;
    await press(host, "back-to-step");
    expect(texts(host, '[data-ouro="badge"]')).toEqual(["Step 3 of 5", "9:00 left"]);
    expect(document.activeElement).toBe(control(host, "peek-ingredients"));
    expect(onRunChange.mock.calls.at(-1)![0]).toEqual({ values: { step: 2, timer: { endsAt: 604000 }, query: "lem", picked: "Lemon" }, stack: [{ view: "cook", focus: "peek-ingredients" }] });
    // A program that runs and reads nothing tells the app of no problem and no read, and warns of nothing.
    expect(onProblems).not.toHaveBeenCalled();
    expect(onReads).not.toHaveBeenCalled();
    expect(warn.mock.calls.flat().join(" ")).not.toContain("FluidSurface");
  });

  it("leaves a peek with Escape, as the platform's own back", async () => {
    const { host } = await render(<FluidSurface {...props()} />);
    await press(host, "peek-ingredients");
    await userEvent.keyboard("{Shift}");
    expect(page.getByRole("heading", { level: 1, name: "Ingredients" }).element()).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    expect(page.getByRole("heading", { level: 1, name: "Lemon orzo" }).element()).toBeTruthy();
    expect(document.activeElement).toBe(control(host, "peek-ingredients"));
    // At the view the surface started on, Escape changes nothing, focus included.
    await userEvent.keyboard("{Escape}");
    expect(page.getByRole("heading", { level: 1, name: "Lemon orzo" }).element()).toBeTruthy();
    expect(document.activeElement).toBe(control(host, "peek-ingredients"));
  });

  it("counts a running timer down each second, and stops it on the next step", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { host } = await render(<FluidSurface {...props()} />);
    await toStep3(host);
    // The clock is read again at the next second, not before: a jump in between shows only then.
    clock = 9000;
    await act(async () => vi.advanceTimersByTime(500));
    expect(texts(host, '[data-ouro="badge"]')).toEqual(["Step 3 of 5", "10:00 left"]);
    await act(async () => vi.advanceTimersByTime(500));
    expect(texts(host, '[data-ouro="badge"]')).toEqual(["Step 3 of 5", "9:55 left"]);
    await press(host, "next");
    expect(texts(host, '[data-ouro="badge"]')).toEqual(["Step 4 of 5"]);
  });

  it("presses an action button with the catalog's label and the prepared input, and a view button never reaches the app", async () => {
    const onPress = vi.fn();
    const onHandoff = vi.fn();
    const { host } = await render(<FluidSurface {...props({ onPress, onHandoff })} />);
    await press(host, "peek-ingredients");
    await press(host, "pick.Stock");
    expect(onPress).not.toHaveBeenCalled();
    expect(onHandoff).not.toHaveBeenCalled();
    const add = host.querySelector<HTMLButtonElement>('button[data-action="add_recipe_to_shopping_list"]')!;
    expect(add.textContent).toBe("Add ingredients to list");
    await userEvent.click(add);
    expect(onPress.mock.calls[0]![0]).toEqual({ action: "add_recipe_to_shopping_list", input: { recipe: "rcp_lemon_orzo", servings: 4 }, consent: "write", label: "Add ingredients to list", by: "person", origin: "pointer" });
  });

  it("takes a new program at once and keeps the step, the search and the running timer", async () => {
    const element = (p: unknown) => <FluidSurface {...props({ program: p })} />;
    const { host, root } = await render(element(program));
    await toStep3(host);
    await act(async () => root.render(element(rearranged)));
    expect(texts(host, '[data-ouro="badge"]')).toEqual(["Step 3 of 5", "10:00 left"]);
    expect(page.getByRole("checkbox", { name: "Only this step" }).element()).toBeTruthy();
    expect(host.textContent).toContain("300 g Orzo");
    expect(host.textContent).not.toContain("40 g Parmesan");
    await userEvent.click(page.getByRole("checkbox", { name: "Only this step" }));
    await expect.poll(() => host.textContent).toContain("40 g Parmesan");
  });

  it("resumes where a kept run left the person, and keeps their answers in the app's data", async () => {
    const answers: FluidProgram = { fluid: 1, start: "v", views: { v: [{ field: "Servings", bind: "/recipe/servings", number: true }, { text: "For {/recipe/servings}", id: "for" }] } };
    const { host } = await render(<FluidSurface {...props({ program: answers, now: undefined })} />);
    await userEvent.fill(page.getByRole("textbox", { name: "Servings" }), "6");
    await expect.poll(() => host.textContent).toContain("For 6");
    const kept: FluidRun = { values: { step: 2, timer: { endsAt: 604000 }, query: "", picked: null }, stack: [{ view: "cook" }] };
    // Held timers: the surface reads the clock when it mounts, not only when its timer wakes it.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    clock = 64000;
    const element = (now: () => number) => <FluidSurface {...props({ run: kept, now })} />;
    const { host: resumed, root } = await render(element(() => clock));
    expect(texts(resumed, '[data-ouro="badge"]')).toEqual(["Step 3 of 5", "9:00 left"]);
    // A new clock is read at once.
    await act(async () => root.render(element(() => 124000)));
    expect(texts(resumed, '[data-ouro="badge"]')).toEqual(["Step 3 of 5", "8:00 left"]);
  });

  it("shows a short alert for a program it can't run, and keeps the last one that ran when a new one can't", async () => {
    const onProblems = vi.fn();
    const element = (p: unknown) => <FluidSurface {...props({ program: p, onProblems })} />;
    const { host, root } = await render(element({ fluid: 1, start: "v", views: { v: [{ chart: "/recipe" }] } }));
    expect(host.textContent).toContain("This view can't be shown");
    expect(onProblems.mock.calls[0]![0].map((p: { path: string }) => p.path)).toEqual(["/views/v/0"]);
    // Escape does nothing while nothing runs.
    surface(host).focus();
    const heard = onProblems.mock.calls.length;
    await userEvent.keyboard("{Escape}");
    expect(onProblems.mock.calls.length).toBe(heard);
    await act(async () => root.render(element(program)));
    await act(async () => root.render(element({ ...program, start: "nowhere" })));
    expect(page.getByRole("heading", { level: 1, name: "Lemon orzo" }).element()).toBeTruthy();
    expect(onProblems.mock.calls.at(-1)![0][0]).toMatchObject({ path: "/start" });
    // A catalog that isn't one is a problem too, without onProblems to hear it.
    const { host: bad } = await render(<FluidSurface {...props({ catalog: {} })} />);
    expect(bad.textContent).toContain("This view can't be shown");
    const onBadCatalog = vi.fn();
    const onNoReads = vi.fn();
    await render(<FluidSurface {...props({ catalog: {}, onProblems: onBadCatalog, onReads: onNoReads })} />);
    expect(onBadCatalog.mock.calls[0]![0]).toEqual([{ path: "/catalog", message: expect.stringContaining("not an A2UI catalog") }]);
    expect(onNoReads).not.toHaveBeenCalled();
    // So is a view too long to draw.
    const many = { recipe: { ingredients: Array.from({ length: 2001 }, (_, i) => ({ name: `Item ${i}` })) } };
    const onLong = vi.fn();
    const { host: long } = await render(<FluidSurface {...props({ data: many, onProblems: onLong, program: { fluid: 1, start: "v", views: { v: [{ for: "/recipe/ingredients", each: [{ text: "{./name}" }] }] } } })} />);
    expect(long.textContent).toContain("This view can't be shown");
    expect(onLong.mock.calls[0]![0]).toEqual([{ path: "/views/v/0/each/0", message: expect.stringContaining("more than 2000 nodes") }]);
  });

  it("draws the app's own part with its renderer, a part without one as a problem, and asks the app for the reads it needs", async () => {
    const own = structuredClone(catalog) as unknown as { components: Record<string, unknown>; metadata: { extensions: { bot_ouroboros_hx: Record<string, unknown> } } };
    own.components.AppNote = {};
    own.metadata.extensions.bot_ouroboros_hx.components = { AppNote: { description: "A note the app draws.", props: { text: { description: "Its words.", required: true, type: { kind: "string" } } } } };
    const withPart: FluidProgram = { fluid: 1, start: "v", reads: { "/recipe": { action: "get_recipe", input: { recipe: "rcp_lemon_orzo" } } }, views: { v: [{ part: "AppNote", props: { text: "About {/recipe/title}" } }] } };
    const onReads = vi.fn();
    const { host } = await render(<FluidSurface {...props({ catalog: own, program: withPart, onReads, components: { AppNote: (node) => <p data-note>{String(node.props.text)}</p> } })} />);
    expect(host.querySelector("[data-note]")!.textContent).toBe("About Lemon orzo");
    expect(onReads).toHaveBeenCalledWith([{ path: "/recipe", action: "get_recipe", input: { recipe: "rcp_lemon_orzo" } }]);
    const onProblems = vi.fn();
    const { host: gap } = await render(<FluidSurface {...props({ catalog: own, program: withPart, onProblems })} />);
    expect(gap.textContent).toContain("This view can't be shown");
    expect(onProblems.mock.calls[0]![0]).toEqual([{ path: "/components", message: "AppNote is your app's own component, and components has no renderer for it." }]);
    // A read whose input the data gives in the wrong kind is a problem the app hears, never a read it runs.
    const onBadRead = vi.fn();
    const onBadReads = vi.fn();
    const askId: FluidProgram = { ...withPart, reads: { "/recipe": { action: "get_recipe", input: { recipe: "/id" } } } };
    await render(<FluidSurface {...props({ catalog: own, program: askId, data: { ...data, id: 7 }, onReads: onBadReads, onProblems: onBadRead, components: { AppNote: () => null } })} />);
    expect(onBadRead.mock.calls[0]![0][0]).toMatchObject({ path: "/reads/~1recipe/input/recipe" });
    expect(onBadReads).not.toHaveBeenCalled();
    // A read whose input a state gives is asked for again when the state changes.
    const onAsk = vi.fn();
    const asks: FluidProgram = { fluid: 1, start: "v", state: { pick: { text: "a" } }, reads: { "/recipe": { action: "get_recipe", input: { recipe: "@pick" } } }, views: { v: [{ button: "Pick b", on: "pick", with: "b", id: "pick-b" }] }, on: { pick: [{ set: "pick", to: "$value" }] } };
    const { host: asking } = await render(<FluidSurface {...props({ program: asks, onReads: onAsk })} />);
    await press(asking, "pick-b");
    expect(onAsk.mock.calls.map((c) => c[0][0].input.recipe)).toEqual(["a", "b"]);
  });

  it("names a view button with its label, and says when one marks what the surface shows now", async () => {
    const named: FluidProgram = { fluid: 1, start: "v", state: { on: { flag: true }, who: { text: "Sam" } }, views: { v: [{ button: "Next", on: "go", label: "Next step", current: "@on" }, { button: "Nobody", on: "clear", id: "clear" }, { text: "Picked {@who}.", id: "who" }] }, on: { go: [{ toggle: "on" }], clear: [{ set: "who", to: "$value" }] } };
    const { host } = await render(<FluidSurface {...props({ program: named, data: undefined })} />);
    const next = host.querySelector("button")!;
    expect(next.getAttribute("aria-label")).toBe("Next step");
    expect(next.getAttribute("aria-current")).toBe("true");
    // What the surface shows now is soft in the primary tone; the rest are soft in the secondary one.
    expect([next.dataset.tone, next.dataset.variant]).toEqual(["primary", "soft"]);
    await userEvent.click(next);
    expect(next.getAttribute("aria-current")).toBeNull();
    expect([next.dataset.tone, next.dataset.variant]).toEqual(["secondary", "soft"]);
    // A control without a value sends none: the state it sets is empty, never the text "undefined".
    await press(host, "clear");
    expect(host.textContent).toContain("Picked .");
  });

  it("warns in development when given state, which is run", async () => {
    // @ts-expect-error state is not a prop.
    await render(<FluidSurface {...props({ state: {} })} />);
    expect(warn.mock.calls.flat().join(" ")).toContain("[ouro-ui] FluidSurface: state is not a prop; the person's place is run");
    expect(warn.mock.calls.flat().join(" ")).toContain("<FluidSurface run={kept} onRunChange={keep} />");
  });
});
