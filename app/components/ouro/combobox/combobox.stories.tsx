import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Avatar } from "~/components/ouro/avatar/avatar";
import { Badge } from "~/components/ouro/badge/badge";
import { Combobox, type ComboboxItem } from "~/components/ouro/combobox/combobox";
import { pickerSheetQuery } from "~/lib/ouro/use-sheet-presentation";

// Layout here uses inline styles and the theme's CSS variables (shadcn's names).

/** A themed panel. It follows the page's scheme (the `.dark` class on the root). */
function Surface({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        background: "var(--background)",
        color: "var(--foreground)",
        border: "1px solid var(--border)",
        borderRadius: "calc(var(--radius) + 4px)",
        padding: 24,
        display: "grid",
        gap: 24,
        maxWidth: 420,
      }}
    >
      {children}
    </div>
  );
}

const herbs = ["Basil", "Chives", "Coriander", "Dill", "Mint", "Oregano", "Parsley", "Rosemary", "Sage", "Tarragon", "Thyme"];
const recipes = ["Lemon ricotta pasta", "Leek and potato soup", "Lentil dal", "Lime tart", "Pea risotto", "Pumpkin soup", "Tomato tart"];

const meta = {
  title: "Forms/Combobox",
  component: Combobox,
  parameters: { layout: "padded" },
  args: { label: "Herb", name: "herb", items: herbs, placeholder: "Pick a herb" },
  argTypes: {
    required: { control: "boolean" },
    disabled: { control: "boolean" },
    hideLabel: { control: "boolean" },
    loading: { control: "boolean" },
    error: { control: "text" },
    description: { control: "text" },
  },
} satisfies Meta<typeof Combobox>;
export default meta;

type Story = StoryObj<typeof meta>;

/** Try every prop. Type to filter; on a phone it opens as a sheet. */
export const Playground: Story = {};

/** One item, several items as chips, and free text with suggestions. */
export const Modes: Story = {
  parameters: { screenshot: { name: "combobox-modes" } },
  render: () => (
    <Surface>
      <Combobox label="Herb" name="herb" items={herbs} defaultValue="Dill" />
      <Combobox label="Herbs" name="herbs" multiple items={herbs} defaultValue={["Basil", "Mint"]} placeholder="Add a herb" />
      <Combobox label="Cuisine" name="cuisine" allowCustomValue items={["Indian", "Italian", "Mexican", "Thai"]} placeholder="Any cuisine" />
    </Surface>
  ),
};

/** A token input for tags: pick a suggestion, or type a new tag and press Enter or a comma. */
export const Tags: Story = {
  render: () => (
    <Surface>
      <Combobox label="Tags" name="tags" multiple allowCustomValue items={["Weeknight", "Vegan", "Quick lunch"]} defaultValue={["Weeknight"]} placeholder="Add a tag" />
    </Surface>
  ),
};

/** A search with selected chips: clearing the search leaves the picks in place. */
export const SearchWithChips: Story = {
  render: function Render() {
    const [text, setText] = useState("di");
    return (
      <Surface>
        <Combobox label="Herbs" multiple items={herbs.filter((herb) => herb.toLowerCase().includes(text.toLowerCase()))} defaultValue={["Basil", "Mint"]} inputValue={text} onInputChange={setText} />
      </Surface>
    );
  },
};

/** A phone's selected values can be expanded even when they are not in the results. */
export const SelectedDetails: Story = {
  render: () => <Combobox label="Tags" multiple allowCustomValue items={["Mint"]} defaultValue={["Lemon thyme from the garden ".repeat(20).trim()]} />,
  play: async ({ canvasElement }) => {
    if (!window.matchMedia(pickerSheetQuery).matches) return;
    (await frameUntil(() => canvasElement.querySelector<HTMLElement>("[data-ouro-combobox-trigger]"))).click();
    (await frameUntil(() => canvasElement.ownerDocument.querySelector<HTMLElement>('[data-ouro-part="selected"]'))).click();
    await frameUntil(() => canvasElement.ownerDocument.querySelector<HTMLElement>('[data-ouro-part="selected-details"][tabindex="0"]'));
  },
};

/**
 * On a phone's touch screen: each tag is a chip with a Remove button, the chips wrap onto more
 * lines and the field grows, and a tap anywhere else on the field opens the sheet.
 */
export const PhoneTags: Story = {
  globals: { viewport: { value: "mobile2", isRotated: false } },
  render: () => (
    <Surface>
      <Combobox
        label="Tags"
        name="tags"
        multiple
        allowCustomValue
        items={["Weeknight", "Quick lunch", "Vegan", "One pot", "Make ahead"]}
        defaultValue={["Weeknight", "Quick lunch", "Vegan", "One pot"]}
        placeholder="Add a tag"
      />
    </Surface>
  ),
};

/**
 * On a phone's touch screen, in a theme whose controls are continuous capsules: one chip, and
 * chips that wrap onto a second row, each starting past the capsule's curved end.
 */
export const PhoneCapsules: Story = {
  globals: { viewport: { value: "mobile2", isRotated: false } },
  render: () => (
    <div data-ouro-capsules="" style={{ "--ouro-control-radius": "9999px", "--ouro-control-corner-shape": "superellipse(1.05)" } as CSSProperties}>
      <Surface>
        <Combobox label="Category" name="category" multiple items={["Supper", "Lunch", "Breakfast"]} defaultValue={["Supper"]} placeholder="Add a category" />
        <Combobox
          label="Tags"
          name="tags"
          multiple
          allowCustomValue
          items={["Weeknight", "Quick lunch", "Vegan", "One pot", "Make ahead"]}
          defaultValue={["Weeknight", "Quick lunch", "Vegan", "One pot"]}
          placeholder="Add a tag"
        />
      </Surface>
    </div>
  ),
};

/** Items that come from a search: the app filters in onInputChange and sets loading. */
export const Search: Story = {
  render: function Render() {
    const [text, setText] = useState("");
    const [items, setItems] = useState<string[]>(recipes);
    const [loading, setLoading] = useState(false);
    useEffect(() => {
      setLoading(true);
      const timer = setTimeout(() => {
        setItems(recipes.filter((recipe) => recipe.toLowerCase().includes(text.toLowerCase())));
        setLoading(false);
      }, 400);
      return () => clearTimeout(timer);
    }, [text]);
    return (
      <Surface>
        <Combobox label="Recipe" name="recipe" items={items} loading={loading} onInputChange={setText} placeholder="Search recipes" />
      </Surface>
    );
  },
};

/** Described, required, invalid and disabled. */
export const States: Story = {
  parameters: { screenshot: { name: "combobox-states" } },
  render: () => (
    <Surface>
      <Combobox label="Herb" name="herb" items={herbs} required description="For the green sauce." placeholder="Pick a herb" />
      <Combobox label="Garnish" name="garnish" items={herbs} error="Pick a garnish." />
      <Combobox label="Herbs" name="herbs" multiple items={herbs} defaultValue={["Parsley"]} disabled description="Locked for this recipe." />
    </Surface>
  ),
};

const people = [
  { id: "rowan", name: "Rowan Vale", title: "Principal Engineer, Platform Services and Developer Experience", direct: true },
  { id: "iris", name: "Iris Okafor", title: "Product Designer" },
  { id: "mara", name: "Mara Quill", title: "Engineering Manager, Payments" },
  { id: "theo", name: "Theo Brandt", title: "Support Lead" },
  { id: "priya", name: "Priya Okafor", title: "Data Scientist" },
];

const personItem = (person: (typeof people)[number]): ComboboxItem => ({
  value: person.id,
  label: person.name,
  description: person.title,
  media: <Avatar name={person.name} alt="" size="xs" />,
  meta: person.direct ? <Badge>1:1</Badge> : null,
});

/**
 * A people picker: each person with their picture, job title and a "1:1" mark, and their picture
 * on the chip. Type and press Enter before the search answers: `resultsFor` keeps the
 * pick with that query. The second field is read-only.
 */
export const People: Story = {
  parameters: { screenshot: { name: "combobox-people", open: true } },
  render: function Render() {
    const [text, setText] = useState("");
    const [picked, setPicked] = useState<string[]>(["iris"]);
    const [answer, setAnswer] = useState({ query: "", people });
    useEffect(() => {
      const timer = setTimeout(() => {
        setAnswer({ query: text, people: people.filter((person) => person.name.toLowerCase().includes(text.toLowerCase())) });
      }, 450);
      return () => clearTimeout(timer);
    }, [text]);
    return (
      <Surface>
        <Combobox
          label="To"
          multiple
          autoHighlight
          items={answer.people.map(personItem)}
          resultsFor={answer.query}
          loading={answer.query !== text}
          loadingLabel="Finding people…"
          emptyLabel="No one by that name"
          inputValue={text}
          onInputChange={setText}
          value={picked}
          onValueChange={(next) => {
            setPicked(next);
            setText("");
          }}
          placeholder="Enter a name"
        />
        <Combobox label="Sent to" multiple readOnly items={people.map(personItem)} defaultValue={["rowan", "mara"]} description="Read-only while the message sends." />
      </Surface>
    );
  },
};

/** Resolves with what `find` returns once it returns something, checking once a frame (a play function's wait). */
async function frameUntil<T>(find: () => T | null | undefined): Promise<T> {
  for (let frame = 0; frame < 600; frame++) {
    const found = find();
    if (found) return found;
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
  throw new Error("the story never reached the state it shows");
}

/**
 * The option Enter would pick, held by keyboard: an outline on top of its fill, not the fill
 * alone, so the row is unmistakable against `--accent`'s low contrast in light mode (#3821).
 */
export const Highlighted: Story = {
  parameters: { screenshot: { name: "combobox-highlighted" } },
  render: () => <Combobox label="Herb" name="herb" items={herbs} />,
  play: async ({ canvasElement }) => {
    // A touch phone's Combobox opens its list in a sheet a tap brings up, not with the arrow keys: the story stays closed there.
    if (window.matchMedia(pickerSheetQuery).matches) return;
    const input = await frameUntil(() => canvasElement.querySelector("input"));
    input.focus();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await frameUntil(() => canvasElement.ownerDocument.querySelector('[role="option"][data-highlighted]'));
  },
};

/**
 * The highlighted option restyled with `--ouro-option-highlighted-bg` and `--ouro-option-highlighted-outline`,
 * which Command's options read too. The list opens in a portal, so the tokens sit on the page's root, not on the field.
 */
export const HighlightedTokens: Story = {
  render: () => {
    function Scoped() {
      useEffect(() => {
        const root = document.documentElement.style;
        root.setProperty("--ouro-option-highlighted-bg", "var(--ouro-row-selected)");
        root.setProperty("--ouro-option-highlighted-outline", "1px solid var(--ring)");
        return () => {
          root.removeProperty("--ouro-option-highlighted-bg");
          root.removeProperty("--ouro-option-highlighted-outline");
        };
      }, []);
      return <Combobox label="Herb" name="herb" items={herbs} />;
    }
    return <Scoped />;
  },
};
