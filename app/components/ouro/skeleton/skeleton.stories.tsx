import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import type { JSX, ReactNode } from "react";
import { Skeleton } from "~/components/ouro/skeleton/skeleton";
import { useLoadingVisible } from "~/lib/ouro/use-loading-visible";

// Layout here uses inline styles and the theme's CSS variables (shadcn's names).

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
        gap: 16,
        maxWidth: 420,
      }}
    >
      {children}
    </div>
  );
}

const meta = {
  title: "Feedback/Skeleton",
  component: Skeleton,
  parameters: { layout: "padded" },
  argTypes: { shape: { control: "inline-radio", options: ["rect", "text", "circle", "row", "card"] } },
} satisfies Meta<typeof Skeleton>;
export default meta;

type Story = StoryObj<typeof meta>;

/** Try every prop. The placeholder sits in a region that says what is loading, as an app's does. */
export const Playground: Story = {
  render: (args) => (
    <div role="group" aria-busy="true" aria-label="Loading recipe">
      <Skeleton {...args} />
    </div>
  ),
};

/** A recipe card while it loads: an avatar, two lines of text and a photo. */
export const RecipeCard: Story = {
  parameters: { screenshot: { name: "skeleton-recipe-card" } },
  render: () => (
    <Surface>
      <div aria-busy="true" aria-label="Loading recipe" role="group" style={{ display: "grid", gap: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <Skeleton shape="circle" />
          <div style={{ display: "grid", gap: 8, flex: 1 }}>
            <Skeleton shape="text" className="w-1/2" />
            <Skeleton shape="text" className="w-1/3" />
          </div>
        </div>
        <Skeleton className="h-40" />
        <Skeleton shape="text" />
        <Skeleton shape="text" className="w-4/5" />
      </div>
    </Surface>
  ),
};

/** A paragraph while it loads: three lines of small text, each one line box tall, the last shorter. */
export const Paragraph: Story = {
  render: () => (
    <Surface>
      <div aria-busy="true" aria-label="Loading the note" role="group">
        <Skeleton shape="text" size="sm" lines={3} />
      </div>
    </Surface>
  ),
};

/** Avatars at each of Avatar's sizes. */
export const Avatars: Story = {
  render: () => (
    <Surface>
      <div aria-busy="true" aria-label="Loading people" role="group" style={{ display: "flex", alignItems: "end", gap: 12 }}>
        {(["xs", "sm", "md", "lg", "xl", "2xl"] as const).map((size) => (
          <Skeleton key={size} shape="circle" size={size} />
        ))}
      </div>
    </Surface>
  ),
};

/** A list while it loads: six rows the height of Items with a picture, a title and a description. */
export const ListRows: Story = {
  parameters: { screenshot: { name: "skeleton-list-rows" } },
  render: () => (
    <Surface>
      <div aria-busy="true" aria-label="Loading conversations" role="group">
        <Skeleton shape="row" count={6} />
      </div>
    </Surface>
  ),
};

/**
 * Skeletons on a page: what is already known (the page's title, each person's name) stays as words beside the bones, and
 * nothing is written over them. The skeleton says the list is loading, so no status line does.
 */
export const OnAPage: Story = {
  render: () => (
    <Surface>
      <div style={{ display: "grid", gap: 4 }}>
        <h2 style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 600 }}>Shared recipes</h2>
        <p style={{ margin: 0, color: "var(--muted-foreground)" }}>From the people you cook with</p>
      </div>
      <div aria-busy="true" aria-label="Loading shared recipes" role="group" style={{ display: "grid", gap: 16 }}>
        {["Ada Lovelace", "Grace Hopper", "Katherine Johnson"].map((name) => (
          <div key={name} style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <Skeleton shape="circle" />
            <div style={{ display: "grid", gap: 6, flex: 1 }}>
              <span style={{ fontWeight: 500 }}>{name}</span>
              <Skeleton shape="text" className="w-2/3" />
            </div>
          </div>
        ))}
      </div>
    </Surface>
  ),
};

/** Cards while they load, each its own element, so they sit in the grid the cards will fill. */
export const Cards: Story = {
  parameters: { screenshot: { name: "skeleton-cards" } },
  render: () => (
    <div aria-busy="true" aria-label="Loading recipes" role="group" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 16, maxWidth: 720 }}>
      <Skeleton shape="card" count={3} />
    </div>
  ),
};

function LongScrollerList({ shimmer }: { shimmer: boolean }): JSX.Element {
  return (
    <div aria-label="Long scroller" role="region" style={{ height: 800, width: "100%", maxWidth: 1000, overflowY: "auto", padding: 4, border: "1px solid var(--border)" }}>
      <button data-test-harness="" type="button">Top</button>
      {Array.from({ length: 200 }, (_, row) => (
        <div key={row} data-row="" style={{ padding: 8, display: "grid", gap: 6 }}>
          <div aria-hidden="true" style={{ height: 16 }} />
          {row % 3 !== 2 || row < 200 - 131 ? <Skeleton aria-hidden="true" className="h-40 w-full" shimmer={shimmer} /> : null}
        </div>
      ))}
    </div>
  );
}

/** A long scroller with a loading picture in most rows: 131 breathing placeholders at once. */
export const LongScroller: Story = { render: () => <LongScrollerList shimmer /> };

/** The same scroller with `shimmer={false}`: 131 still placeholders. */
export const LongScrollerStill: Story = { render: () => <LongScrollerList shimmer={false} /> };

function TimedLoad(): JSX.Element {
  const [loading, setLoading] = useState(false);
  const visible = useLoadingVisible(loading);
  return (
    <Surface>
      <button type="button" data-test-harness="" onClick={() => setLoading(true)}>
        Start a load
      </button>
      <button type="button" data-test-harness="" onClick={() => setLoading(false)}>
        Finish the load
      </button>
      <div aria-busy={loading} aria-label="Messages" role="group">
        {visible ? <Skeleton shape="row" count={2} /> : null}
      </div>
    </Surface>
  );
}

/** `useLoadingVisible` holds the placeholder back for 200ms and keeps it for 500ms once shown: start a load and finish it at once to see none. */
export const TimedLoading: Story = { render: () => <TimedLoad /> };
