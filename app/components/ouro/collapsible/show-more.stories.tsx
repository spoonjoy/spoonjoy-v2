import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState, type CSSProperties, type ReactNode } from "react";
import { ShowMore } from "~/components/ouro/collapsible/show-more";
import { Link } from "~/components/ouro/link/link";
import { Text } from "~/components/ouro/text/text";

// Layout here uses inline styles and the theme's CSS variables (shadcn's names).

/** A themed panel. It follows the page's scheme (the `.dark` class on the root). */
function Surface({ children }: { children: ReactNode }) {
  return (
    <div
      data-ouro-allow="narrow-text"
      data-ouro-allow-why="The panel is a 420px card on purpose: it shows a clamp that needs a narrow box."
      style={{
        background: "var(--background)",
        color: "var(--foreground)",
        border: "1px solid var(--border)",
        borderRadius: "calc(var(--radius) + 4px)",
        padding: 24,
        display: "grid",
        gap: 16,
        maxWidth: 420,
      }}
    >
      {children}
    </div>
  );
}

const titles = [
  "Braised short ribs",
  "Lemon ricotta pancakes",
  "Charred broccoli with tahini",
  "Weeknight dal",
  "Tomato and white bean soup",
  "Sheet-pan gnocchi",
  "Miso butter salmon",
  "Pear and ginger crumble",
  "Green shakshuka",
];

const rows = (list: string[]) =>
  list.map((title) => (
    <Link key={title} href={`#${title.toLowerCase().replaceAll(" ", "-")}`} tone="secondary" className="block py-2">
      {title}
    </Link>
  ));

const description =
  "Brown the short ribs in batches, then soften onions, carrots and celery in the fat. Stir in tomato paste, " +
  "deglaze with red wine, return the ribs, cover with stock and braise for three hours, until the meat falls " +
  "from the bone. Rest overnight, lift off the fat, and reheat gently before serving over polenta.";

const meta = {
  title: "Lists/ShowMore",
  component: ShowMore,
  parameters: { layout: "padded" },
  args: { items: rows(titles), initialCount: 4 },
} satisfies Meta<typeof ShowMore>;
export default meta;

type Story = StoryObj<typeof meta>;

/** Try every prop. */
export const Playground: Story = {};

/** A list cut to its first four, and a description cut to three lines. */
export const InContext: Story = {
  parameters: { mode: "lines", screenshot: { name: "show-more" } },
  render: (args) => (
    <Surface>
      <ShowMore lines={3}>
        <Text>{description}</Text>
      </ShowMore>
      <ShowMore {...args} />
    </Surface>
  ),
};

/** Pages from the server: Show more loads three more and moves focus to the first new one. */
export const LoadMore: Story = {
  parameters: { mode: "load" },
  render: function Render() {
    const [count, setCount] = useState(3);
    const [loading, setLoading] = useState(false);
    return (
      <Surface>
        <ShowMore
          items={rows(titles.slice(0, count))}
          hasMore={count < titles.length}
          loading={loading}
          href={`?after=${count}`}
          loadedLabel={(shown) => `Showing ${shown} recipes`}
          onShowMore={() => {
            setLoading(true);
            setTimeout(() => {
              setCount((value) => value + 3);
              setLoading(false);
            }, 600);
          }}
        />
      </Surface>
    );
  },
};

/** A long post folded to 180px on a hard edge: Show more unfolds it, and focus that lands below the fold unfolds it too. */
export const LongPost: Story = {
  parameters: { mode: "height" },
  render: () => (
    <Surface>
      <ShowMore maxHeight={180}>
        <div style={{ display: "grid", gap: 8 }}>
          <Text><strong>Menu for the harvest supper</strong></Text>
          <Text>
            We will start with charred broccoli with tahini and a tomato and white bean soup, then braised short ribs over
            polenta for the main course. There is a green shakshuka for anyone who skips meat.
          </Text>
          <Text>
            Bring a dish if you like: we are short on salads and bread. Pear and ginger crumble closes the night, with
            whipped cream on the side.
          </Text>
          <Text>
            Arrive from six. The kitchen opens at four for anyone who wants to help with prep, and we will need two people
            to set the long table.
          </Text>
          <Link href="#sign-up">Sign up for a dish</Link>
        </div>
      </ShowMore>
    </Surface>
  ),
};

const note =
  "Thanks for coming to the harvest supper. Almost nobody went home with leftovers, which tells us the braised short " +
  "ribs were the right call. Next year we will start the polenta earlier, because the last pot was still loose when the " +
  "ribs came out, and we will ask for another salad, since the green one ran out before the bread did. The crumble " +
  "recipe is on the shared board for anyone who asked, and the long table goes back to the hall on Monday morning if " +
  "you can help carry it.";

/** A plain-text note folded on a line: the paragraph the fold cuts ends on an ellipsis, not a line cut in half. */
export const FoldedText: Story = {
  parameters: { mode: "height" },
  render: () => (
    <Surface>
      <ShowMore maxHeight={120} minHidden={48}>
        <Text data-ouro-fold-clamp="" style={{ "--ouro-fold-lines": 5 } as CSSProperties}>
          {note}
        </Text>
      </ShowMore>
    </Surface>
  ),
};
