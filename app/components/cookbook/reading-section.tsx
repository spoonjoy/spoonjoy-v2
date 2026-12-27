import type { ReactNode } from "react";
import { Heading } from "~/components/ouro/text/heading";

/** A section of a page people read, such as a policy: on a wide screen its title sits beside its words. Leave out the title for the page's opening words. */
export function ReadingSection({ id, title, children }: { id?: string; title?: string; children: ReactNode }) {
  return (
    <section id={id} className="mt-8 grid scroll-mt-24 gap-x-12 gap-y-3 lg:grid-cols-2">
      {title ? <Heading level={2} size="xl">{title}</Heading> : null}
      {/* Browsers stop balancing a long list item's lines, so here items wrap as body copy does. */}
      <div className="space-y-3 text-base/7 text-[var(--sj-ink-soft)] lg:col-start-2 [&_li]:text-pretty">{children}</div>
    </section>
  );
}
