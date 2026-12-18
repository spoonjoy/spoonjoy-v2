import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Button } from "~/components/ouro/button/button";
import { PaneHeader } from "~/components/ouro/pane-header/pane-header";
import { Heading } from "~/components/ouro/text/heading";

// Layout here uses inline styles and the theme's CSS variables (shadcn's names).

const meta = {
  title: "Layout/PaneHeader",
  component: PaneHeader,
  parameters: { layout: "padded" },
  args: {
    title: (
      <Heading level={2} size="lg">
        Calendar
      </Heading>
    ),
    controls: <Button variant="plain" tone="secondary">Today</Button>,
    actions: <Button>New event</Button>,
  },
} satisfies Meta<typeof PaneHeader>;
export default meta;

type Story = StoryObj<typeof meta>;

/** Try every slot. */
export const Playground: Story = {};

/** A pane with its title and nothing else. */
export const TitleOnly: Story = { args: { controls: undefined, actions: undefined } };

/** The header over a pane's content, with the actions pinned to the end of a narrow pane. */
export const InContext: Story = {
  render: (args) => (
    <div style={{ display: "grid", gap: 16, maxWidth: 420, color: "var(--foreground)" }}>
      <PaneHeader {...args} />
      <div style={{ color: "var(--muted-foreground)" }}>The pane's content follows here.</div>
    </div>
  ),
};

/**
 * A pane whose content scrolls under its flush header: the header sits on the pane until the list moves, then turns to
 * glass. Its frame is square, as a pane in a split view is, so its square rows never sit in a rounded corner.
 */
function FlushPane(args: Parameters<typeof PaneHeader>[0]) {
  const [scrolled, setScrolled] = useState(false);
  return (
    <div
      onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 0)}
      style={{ height: 320, maxWidth: 420, overflowY: "auto", color: "var(--foreground)", background: "var(--background)", border: "1px solid var(--border)" }}
    >
      <PaneHeader {...args} flush scrolled={scrolled} className="sticky top-0 z-1" />
      {Array.from({ length: 16 }, (_, index) => (
        <div key={index} style={{ padding: "12px 16px", borderBottom: "1px solid var(--border)" }}>
          Event {index + 1}
        </div>
      ))}
    </div>
  );
}

/** `flush`: one row on the pane's own surface, which turns to glass with a hairline under it once the list scrolls under it. */
export const Flush: Story = { render: (args) => <FlushPane {...args} /> };

/** `flush` with `scrolled`: the glass row, as it looks while the pane's content is under it. */
export const FlushScrolled: Story = {
  args: { flush: true, scrolled: true },
  render: (args) => (
    <div style={{ maxWidth: 420, color: "var(--foreground)", background: "var(--background)" }}>
      <PaneHeader {...args} />
      <div style={{ padding: 16, color: "var(--muted-foreground)" }}>The pane's content follows here.</div>
    </div>
  ),
};
