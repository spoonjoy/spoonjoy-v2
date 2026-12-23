// The parts the developer docs and the API playground share. Their words break anywhere: a setting's name can be wider than a phone.
import clsx from "clsx";
import type { ReactNode } from "react";
import { CodeBlock } from "~/components/ouro/code-block/code-block";
import { Heading } from "~/components/ouro/text/heading";

export function Bullets({ items, className }: { items: readonly string[]; className?: string }) {
  return (
    <ul className={clsx("list-disc space-y-1 pl-5 text-sm/6 wrap-anywhere text-[var(--sj-ink-soft)]", className)}>
      {items.map((item) => <li key={item}>{item}</li>)}
    </ul>
  );
}

/** One entry of a guide: what it is on the left, and how to do it, with a sample to copy, on the right. */
export function GuideEntry({ eyebrow, title, sample, children }: { eyebrow: string; title: string; sample: string; children: ReactNode }) {
  return (
    <article className="grid gap-4 border-b border-[var(--sj-border)] py-4 wrap-anywhere last:border-b-0 lg:grid-cols-[minmax(13rem,18rem)_minmax(0,1fr)]">
      <div className="grid content-start gap-2">
        <p className="sj-eyebrow">{eyebrow}</p>
        <Heading level={3} size="lg">{title}</Heading>
      </div>
      <div className="grid content-start gap-3 text-sm/6 text-[var(--sj-ink-soft)]">
        {children}
        <CodeBlock aria-label={`${title} sample`} copyLabel={`Copy ${title} sample`} code={sample} wrap />
      </div>
    </article>
  );
}

/** Which REST scopes each OAuth scope grants. */
export function OAuthScopeMap({ scopes }: { scopes: Record<string, readonly string[]> }) {
  return Object.entries(scopes).map(([oauthScope, restScopes]) => (
    <div key={oauthScope} className="border-b border-[var(--sj-border)] pb-3">
      <p className="font-mono text-sm font-bold text-[var(--sj-ink)]">{oauthScope}</p>
      <p className="mt-1 font-mono text-xs/5 text-[var(--sj-ink-soft)]">{restScopes.join(" + ")}</p>
    </div>
  ));
}
