import type { Meta, StoryObj } from "@storybook/react-vite";
import { FluidSurface } from "~/components/ouro/fluid-surface/fluid-surface";

// The program and recipe of core's conformance case cook-peek-resume.json: a cook mode on a synthetic recipe, its
// program lowered by core and drawn with Ouro HX. Next step moves through the recipe, Ingredients peeks at them (search,
// pick one, and back), and back returns to the same step with focus on Ingredients. The catalog is a recipe app's, cut
// down to what the program uses.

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
};

const data = {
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

const meta = {
  title: "Display/FluidSurface",
  component: FluidSurface,
  parameters: { layout: "padded" },
  args: { catalog, program, data, onPress: () => {}, onHandoff: () => {}, onProblems: () => {} },
  render: (args) => (
    <div style={{ maxWidth: 420 }}>
      <FluidSurface {...args} />
    </div>
  ),
} satisfies Meta<typeof FluidSurface>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Cook mode: a step at a time, a timer where a step has one, and a peek at the ingredients that comes back to the same step. */
export const CookMode: Story = {};

/** A program core can't lower: the person sees a short alert, and `onProblems` gets the details. */
export const Invalid: Story = {
  args: { program: { fluid: 1, start: "v", views: { v: [{ chart: "/recipe" }] } } },
};
