import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState, type ReactNode } from "react";
import { Badge } from "~/components/ouro/badge/badge";
import { Button } from "~/components/ouro/button/button";
import { Item } from "~/components/ouro/item/item";
import { ItemGroup } from "~/components/ouro/item/item-group";
import { Text } from "~/components/ouro/text/text";

// Layout here uses inline styles and the theme's CSS variables (shadcn's names).

/** A recipe photo as an inline SVG, so the story makes no request. */
function photo(from: string, to: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><defs><linearGradient id="g" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs><rect width="1" height="1" fill="url(#g)"/><circle cx=".5" cy=".5" r=".3" fill="#fff" fill-opacity=".85"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function Page({ children }: { children: ReactNode }) {
  return <div style={{ background: "var(--background)", color: "var(--foreground)", padding: 24, display: "grid", gap: 16 }}>{children}</div>;
}

function BellIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  );
}

const meta = {
  title: "Lists/Item",
  component: Item,
  parameters: { layout: "padded" },
  args: { title: "Braised short ribs", description: "Four hours, mostly hands-off" },
  argTypes: {
    variant: { control: "inline-radio", options: ["plain", "outline"] },
    size: { control: "inline-radio", options: ["md", "sm"] },
    mediaSize: { control: "inline-radio", options: ["icon", "sm", "md", "lg"] },
  },
} satisfies Meta<typeof Item>;
export default meta;

type Story = StoryObj<typeof meta>;

/** Try every prop. */
export const Playground: Story = {};

/** A recipe row that is a link with a save action, a settings row whose action drops under it on a phone, and an icon row. */
export const InContext: Story = {
  parameters: { mode: "link", screenshot: { name: "item" } },
  render: () => (
    <Page>
      <Item
        variant="outline"
        href="#short-ribs"
        media={<img src={photo("#f59e0b", "#7c2d12")} alt="" />}
        mediaSize="lg"
        title="Braised short ribs"
        description={
          <Text as="span" size="sm" tone="muted" lines={2}>
            Seared hard, then braised low in red wine and stock until they fall apart. Rest overnight for the best flavor.
          </Text>
        }
        actions={
          <Button variant="outline" size="sm">
            Save
          </Button>
        }
      />
      <Item
        variant="outline"
        title="Sync token"
        description="sj_4f2a… · recipes:read, cookbooks:read · Created May 2"
        actions={
          <Button tone="destructive" variant="soft" size="sm">
            Revoke
          </Button>
        }
        stackBelow="sm"
      />
      <Item variant="outline" media={<BellIcon />} mediaSize="icon" title="Notifications" description="When a cook saves your recipe" size="sm" />
    </Page>
  ),
};

/** A recipe list: rows with the photo beside the text, and on a phone the photo full width above it. */
export const RecipeList: Story = {
  parameters: { mode: "link" },
  render: () => (
    <Page>
      <ItemGroup label="Recipes">
        {[
          { title: "Braised short ribs", time: "Four hours", colors: ["#f59e0b", "#7c2d12"] },
          { title: "Lemon olive oil cake", time: "One hour", colors: ["#fde047", "#a16207"] },
        ].map((recipe) => (
          <Item
            key={recipe.title}
            href={`#${recipe.title.toLowerCase().replace(/ /g, "-")}`}
            media={<img src={photo(recipe.colors[0]!, recipe.colors[1]!)} alt="" />}
            mediaSize="lg"
            mediaAbove="sm"
            title={recipe.title}
            description={recipe.time}
          />
        ))}
      </ItemGroup>
    </Page>
  ),
};

/** Each row's Edit and Delete wait until the pointer rests on it or focus is in it; on a touch screen they always show. */
export const ActionsOnHover: Story = {
  parameters: { mode: "link" },
  render: () => (
    <Page>
      <ItemGroup label="Recipes">
        {["Braised short ribs", "Lemon olive oil cake"].map((title) => (
          <Item
            key={title}
            href={`#${title.toLowerCase().replace(/ /g, "-")}`}
            title={title}
            description="Saved this week"
            actions={
              <>
                <Button variant="plain" size="sm">
                  Edit
                </Button>
                <Button variant="plain" size="sm" tone="destructive">
                  Delete
                </Button>
              </>
            }
            revealActions
          />
        ))}
      </ItemGroup>
    </Page>
  ),
};

function TimerIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="13" r="8" />
      <path d="M12 9v4l2 2M10 2h4" />
    </svg>
  );
}

function ShareIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="18" cy="5" r="3" />
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="19" r="3" />
      <path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4" />
    </svg>
  );
}

/** Three things to know, the last with more under its line: each icon stays level with its title, however long the text under it runs. */
export const Steps: Story = {
  parameters: { screenshot: { name: "item-steps" } },
  render: () => (
    <Page>
      <ItemGroup label="Three things to know">
        <Item media={<BellIcon />} mediaSize="icon" title="Get a nudge" description="A cook saving your recipe shows up here." />
        <Item
          media={<TimerIcon />}
          mediaSize="icon"
          title="Timers keep going"
          description="Start a timer on one recipe and it keeps counting while you read another, even with the page closed."
        />
        <Item
          media={<ShareIcon />}
          mediaSize="icon"
          title="Share a recipe"
          description={
            <span style={{ display: "grid", gap: 8 }}>
              <span>Send the link to anyone. They can read it without an account.</span>
              <span style={{ border: "1px solid var(--border)", borderRadius: "var(--radius)", padding: "8px 12px", fontFamily: "var(--font-mono, monospace)" }}>
                cookbook.example/r/short-ribs
              </span>
            </span>
          }
        />
      </ItemGroup>
    </Page>
  ),
};

const inbox = [
  { id: "ribs", title: "Braised short ribs", description: "Four hours braising" },
  { id: "cake", title: "Lemon olive oil cake", description: "One hour" },
  { id: "soup", title: "Lentil soup", description: "Forty minutes" },
];

function ListBesideDetail() {
  const [openId, setOpenId] = useState("ribs");
  const open = inbox.find((recipe) => recipe.id === openId)!;
  return (
    <Page>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 16rem), 1fr))", gap: 24, alignItems: "start" }}>
        <ItemGroup label="Recipes" variant="plain">
          {inbox.map((recipe) => (
            <Item key={recipe.id} title={recipe.title} description={recipe.description} size="sm" selected={recipe.id === openId} onSelect={() => setOpenId(recipe.id)} />
          ))}
        </ItemGroup>
        <section aria-label="Recipe" data-detail="">
          <Text>{open.title}</Text>
          <Text tone="muted">{open.description}</Text>
        </section>
      </div>
    </Page>
  );
}

/** A list beside its detail: pressing a row shows it, and the row shown is marked current, in the selected colour. */
export const BesideDetail: Story = {
  parameters: { mode: "select" },
  render: () => <ListBesideDetail />,
};

/** A settings list: each row opens its own page, so a trailing chevron reads as tappable. */
export const WithChevron: Story = {
  parameters: { mode: "link" },
  render: () => (
    <Page>
      <ItemGroup label="Settings">
        <Item variant="outline" href="#profile" title="Profile" description="Name, photo and bio" chevron />
        <Item variant="outline" href="#notifications" title="Notifications" description="Email and push" chevron />
        <Item
          variant="outline"
          href="#account"
          title="Account"
          description="Password and sign-in"
          actions={<Button variant="plain" size="sm">2FA on</Button>}
          chevron
        />
      </ItemGroup>
    </Page>
  ),
};

/** More under the words: the row opens the person, the badges are part of it, and React stays level with the name. */
export const WithContent: Story = {
  parameters: { mode: "select", screenshot: { name: "item-content" } },
  render: () => (
    <Page>
      <ItemGroup label="Sightings">
        <Item
          title="Maya"
          description="6 minutes ago"
          media="🙂"
          mediaSize="icon"
          onSelect={() => {}}
          content={
            <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--ouro-gap-min, 0.5rem)" }}>
              <Badge>Lakeside</Badge>
              <Badge tone="success">First visit</Badge>
            </div>
          }
          actions={<Button variant="soft" size="sm">React</Button>}
        />
        <Item
          title="Leo"
          description="2 hours ago"
          media={<img src={photo("#0f766e", "#99f6e4")} alt="" />}
          mediaSize="lg"
          onSelect={() => {}}
          content={<Text>The water was still, and the heron let us get close.</Text>}
          actions={<Button variant="soft" size="sm">Reply</Button>}
        />
      </ItemGroup>
    </Page>
  ),
};
