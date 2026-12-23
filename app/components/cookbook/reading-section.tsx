import type { ReactNode } from "react";
import { Heading } from "~/components/ouro/text/heading";

/** A section of a page people read, such as a policy: on a wide screen its title sits beside its words. Leave out the title for the page's opening words. */
export function ReadingSection({ id, title, children }: { id?: string; title?: string; children: ReactNode }) {
  return (
    <section id={id} className="mt-8 grid scroll-mt-24 gap-x-12 gap-y-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      {title ? <Heading level={2} size="xl">{title}</Heading> : null}
      <div className="max-w-2xl space-y-3 text-base/7 text-[var(--sj-ink-soft)] lg:col-start-2">{children}</div>
    </section>
  );
}
