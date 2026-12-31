import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState, type CSSProperties, type ReactNode } from "react";
import { Button } from "~/components/ouro/button/button";
import { TextArea, type TextAreaHighlight } from "~/components/ouro/text-field/text-area";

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

const meta = {
  title: "Forms/TextArea",
  component: TextArea,
  parameters: { layout: "padded" },
  args: { label: "Notes", name: "notes", description: "Only you see these.", placeholder: "Anything to remember" },
  argTypes: {
    rows: { control: "number" },
    maxRows: { control: "number" },
    autoGrow: { control: "boolean" },
    required: { control: "boolean" },
    disabled: { control: "boolean" },
    hideLabel: { control: "boolean" },
    error: { control: "text" },
  },
} satisfies Meta<typeof TextArea>;
export default meta;

type Story = StoryObj<typeof meta>;

/** Try every prop. */
export const Playground: Story = {};

/** Grows with the text from two lines up to six, then scrolls. */
export const AutoGrow: Story = {
  render: () => (
    <Surface>
      <TextArea label="Message" name="message" autoGrow rows={2} maxRows={6} placeholder="Write to the cook" />
    </Surface>
  ),
};

/** Plain, described and required, invalid, and disabled. */
export const States: Story = {
  parameters: { screenshot: { name: "text-area-states" } },
  render: () => (
    <Surface>
      <TextArea label="Method" name="method" defaultValue={"Boil the pasta.\nStir in the ricotta and lemon."} />
      <TextArea label="Notes" name="notes" required description="Only you see these." placeholder="Anything to remember" />
      <TextArea label="Review" name="review" error="Keep it under 500 characters." defaultValue="Lovely, but needed more salt." />
      <TextArea label="Shared notes" name="shared" disabled description="Only the owner can edit these." defaultValue="Use fresh lemons." />
    </Surface>
  ),
};

/**
 * A chat composer: the box is the app's, and the textarea inside it has no frame
 * (`variant="plain"`), so the send button sits in the same box.
 */
export const Composer: Story = {
  render: () => (
    <Surface>
      <form
        style={{ display: "flex", alignItems: "center", gap: "var(--ouro-gap-min)", border: "1px solid var(--input)", borderRadius: "calc(var(--radius) + var(--ouro-gap-min) + 1px)", cornerShape: "var(--ouro-corner-shape)", padding: "var(--ouro-gap-min) var(--ouro-gap-min) var(--ouro-gap-min) 12px" } as CSSProperties}
        onSubmit={(event) => event.preventDefault()}
      >
        <TextArea label="Message" hideLabel name="message" placeholder="Ask about this recipe" variant="plain" autoGrow rows={1} maxRows={6} className="flex-1" />
        <Button type="submit">Send</Button>
      </form>
    </Surface>
  ),
};

const notes = "Shape the loaf tightly and proof it overnight in the fridge. Bake it at 250°C for twenty minuts, then lower the heat.";
const noteMarks: TextAreaHighlight[] = [
  { start: 0, end: 60, label: "Suggested by your assistant" },
  { start: 89, end: 95, label: "Possible spelling mistake", tone: "destructive" },
  { start: 102, end: 116, label: "Unclear amount", tone: "warning" },
];

function Marked() {
  const [text, setText] = useState(notes);
  const [highlights, setHighlights] = useState(noteMarks);
  return (
    <TextArea
      label="Method"
      description="Your assistant's words are underlined with dots; possible mistakes with a wave."
      autoGrow
      rows={3}
      value={text}
      onValueChange={setText}
      highlights={highlights}
      onHighlightsChange={setHighlights}
    />
  );
}

/**
 * Marks in the text: words an assistant suggested (a dotted underline on a tint), a possible
 * spelling mistake (`destructive`) and a note (`warning`), each with a wavy underline. The
 * marks follow their words as you edit, and screen readers hear them in the field's description.
 */
export const Highlights: Story = {
  render: () => (
    <Surface>
      <Marked />
    </Surface>
  ),
};
